import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CalendarStore, isDate } from './calendar';

const dirs: string[] = [];
const file = () => {
  const d = mkdtempSync(join(tmpdir(), 'cadora-cal-'));
  dirs.push(d);
  return join(d, 'calendar.json');
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const WS = 'ws_0123456789ab';

describe('캘린더', () => {
  it('날짜 검사', () => {
    expect(isDate('2026-12-31')).toBe(true);
    for (const bad of ['2026-02-30', '2026-13-01', '26-1-1', '2026-12-31T00']) expect(isDate(bad)).toBe(false);
  });

  it('추가·체크리스트·완료·삭제가 파일에 남는다', () => {
    const f = file();
    const s = new CalendarStore(f, (id) => id === WS);
    const c = s.add({ wsId: WS, title: ' 중간 발표 ', date: '2026-12-15', time: '14:00', kind: 'deadline' });
    expect(c.title).toBe('중간 발표');
    const k = s.update(c.id, { checklist: { add: '슬라이드' } });
    const kid = k.checklist[0]!.id;
    s.update(c.id, { checklist: { id: kid, done: true } });
    s.update(c.id, { done: true });
    const again = new CalendarStore(f, () => true).list();
    expect(again[0]).toMatchObject({ title: '중간 발표', done: true, checklist: [{ text: '슬라이드', done: true }] });
    s.remove(c.id);
    expect(new CalendarStore(f, () => true).list()).toEqual([]);
  });

  it('없는 워크스페이스·이상한 값은 받지 않고, 워크스페이스를 지우면 내 일정으로 남긴다', () => {
    const s = new CalendarStore(file(), (id) => id === WS);
    expect(() => s.add({ wsId: 'ws_ffffffffffff', title: 'x', date: '2026-12-15', time: null, kind: 'event' })).toThrow('워크스페이스');
    expect(() => s.add({ wsId: null, title: '', date: '2026-12-15', time: null, kind: 'event' })).toThrow('제목');
    expect(() => s.add({ wsId: null, title: 'x', date: '2026-12-15', time: '25:00', kind: 'event' })).toThrow('시간');
    const c = s.add({ wsId: WS, title: 'x', date: '2026-12-15', time: null, kind: 'event' });
    s.detachWorkspace(WS);
    expect(s.list().find((x) => x.id === c.id)?.wsId).toBeNull();
  });

  it('깨진 항목은 버리고 나머지는 읽는다', () => {
    const f = file();
    const ok = { id: 'c_0123456789ab', wsId: null, title: 't', date: '2026-12-01', time: null, kind: 'event', done: false, checklist: [], createdAt: 'x' };
    writeFileSync(f, JSON.stringify({ version: 1, items: [ok, { ...ok, id: 'bad' }, { ...ok, id: 'c_0123456789ac', date: '2026-02-31' }] }));
    expect(new CalendarStore(f, () => true).list().map((c) => c.id)).toEqual(['c_0123456789ab']);
    expect(readFileSync(f, 'utf8')).toContain('bad'); // 읽기만 해서는 파일을 바꾸지 않는다
  });
});
