import { describe, expect, it } from 'vitest';
import type { LiveAlert } from '../shared/bridge';
import { agentNotice, plain } from './team-notify';
import { changeTypeOf } from './watcher';

const alert = (over: Partial<LiveAlert>): LiveAlert => ({
  id: 'a1',
  type: 'db',
  severity: 'high',
  title: 'DB 스키마 충돌 가능',
  rule: 'r',
  fromUserId: 'u2',
  file: 'prisma/schema.prisma',
  branch: 'feature/a',
  myRunId: null,
  otherRunId: null,
  actions: ['notify'],
  status: 'new',
  createdAt: '2026-12-07T10:00:00Z',
  feedback: null,
  ...over,
});

describe('에이전트 입력창 알림 문장', () => {
  it('정해진 틀에 이름 · 브랜치 · 경로만 넣고 줄바꿈(Enter)은 넣지 않는다', () => {
    const s = agentNotice(alert({}), '민수');
    expect(s).toContain('민수 님이 feature/a 브랜치에서 DB 스키마(prisma/schema.prisma)');
    expect(s).not.toMatch(/[\r\n]/);
  });
  it('숨은 글자 · 줄바꿈을 지우고 길이를 줄인다', () => {
    const s = agentNotice(alert({ branch: 'x\ny' }), `a${String.fromCodePoint(0x202e)}b${String.fromCodePoint(0x200b)}c${'가'.repeat(80)}`);
    expect(s).not.toMatch(/[\r\n]/);
    expect(s.includes(String.fromCodePoint(0x202e))).toBe(false);
    expect(plain('a' + String.fromCodePoint(0x200b) + 'b', 10)).toBe('a b');
    expect(Array.from(plain('가'.repeat(50), 30)).length).toBe(30);
  });
});

describe('감시 이벤트 → 변경 종류', () => {
  it('생김+바뀜=생김, 생김+지움=보내지 않음, 지움=지워짐, 그 밖=바뀜', () => {
    expect(changeTypeOf({ created: true, last: 'update' })).toBe('added');
    expect(changeTypeOf({ created: true, last: 'delete' })).toBeNull();
    expect(changeTypeOf({ created: false, last: 'delete' })).toBe('deleted');
    expect(changeTypeOf({ created: false, last: 'update' })).toBe('modified');
    expect(changeTypeOf(undefined)).toBe('modified');
  });
});
