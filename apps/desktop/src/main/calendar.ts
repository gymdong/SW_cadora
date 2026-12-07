/**
 * 캘린더(FR-20): 워크스페이스별 일정·마감과 마감별 할 일 체크리스트. 이 PC에만 저장한다(calendar.json).
 * 팀 서버에는 아직 일정 API가 없어서 팀 마감도 이 PC에만 있다. 팀 서버로 보내지 않는다.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { CalendarInput, CalendarItem, CalendarPatch } from '../shared/bridge';
import { readJsonFile, writeJsonAtomic } from './store';

export const CAL_MAX = 2000;
export const CHECK_MAX = 30;
export const TITLE_MAX = 100;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const WS_ID = /^ws_[0-9a-f]{12}$/;

/** 달력에 있는 날짜인지(2026-02-30 같은 날은 거절). */
export const isDate = (s: string): boolean => DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const newId = (p: string) => `${p}_${randomBytes(6).toString('hex')}`;
function cleanText(raw: unknown, max: number, what: string): string {
  // eslint-disable-next-line no-control-regex
  const s = typeof raw === 'string' ? raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim() : '';
  if (!s) throw new Error(`${what}을 입력해 주세요.`);
  if (Array.from(s).length > max) throw new Error(`${what}은 ${max}자 이하로 써 주세요.`);
  return s;
}

const Stored = z.object({
  id: z.string().regex(/^c_[0-9a-f]{12}$/),
  wsId: z.string().regex(WS_ID).nullable(),
  title: z.string().min(1).max(400),
  date: z.string().refine(isDate),
  time: z.string().regex(TIME).nullable(),
  kind: z.enum(['deadline', 'event']),
  done: z.boolean(),
  checklist: z.array(z.object({ id: z.string().regex(/^k_[0-9a-f]{12}$/), text: z.string().min(1).max(400), done: z.boolean() })).max(CHECK_MAX),
  createdAt: z.string().max(64),
});

const copy = (c: CalendarItem): CalendarItem => ({ ...c, checklist: c.checklist.map((k) => ({ ...k })) });
const order = (a: CalendarItem, b: CalendarItem) => (a.date + (a.time ?? '99:99')).localeCompare(b.date + (b.time ?? '99:99'));

export class CalendarStore {
  private items: CalendarItem[];

  /** hasWorkspace: 이 PC에 있는 워크스페이스인지(없는 워크스페이스 id로는 만들지 않는다). */
  constructor(
    private readonly file: string,
    private readonly hasWorkspace: (id: string) => boolean,
  ) {
    const { value } = readJsonFile<{ items?: unknown } | null>(file, { items: [] });
    const raw = value && Array.isArray(value.items) ? value.items : [];
    this.items = raw.flatMap((x) => {
      const p = Stored.safeParse(x);
      return p.success ? [p.data] : [];
    });
  }

  private save(): void {
    writeJsonAtomic(this.file, { version: 1, items: this.items });
  }

  private get(id: string): CalendarItem {
    const c = this.items.find((x) => x.id === id);
    if (!c) throw new Error('일정을 찾을 수 없어요.');
    return c;
  }

  private checkWs(wsId: string | null): string | null {
    if (wsId === null) return null;
    if (!WS_ID.test(wsId) || !this.hasWorkspace(wsId)) throw new Error('워크스페이스를 찾을 수 없어요.');
    return wsId;
  }

  list(): CalendarItem[] {
    return this.items.map(copy).sort(order);
  }

  add(input: CalendarInput): CalendarItem {
    if (this.items.length >= CAL_MAX) throw new Error(`일정은 ${CAL_MAX}개까지 저장할 수 있어요.`);
    if (!isDate(input.date)) throw new Error('날짜가 올바르지 않아요.');
    if (input.time !== null && !TIME.test(input.time)) throw new Error('시간이 올바르지 않아요.');
    if (input.kind !== 'deadline' && input.kind !== 'event') throw new Error('일정 종류가 올바르지 않아요.');
    const c: CalendarItem = {
      id: newId('c'),
      wsId: this.checkWs(input.wsId),
      title: cleanText(input.title, TITLE_MAX, '제목'),
      date: input.date,
      time: input.time,
      kind: input.kind,
      done: false,
      checklist: [],
      createdAt: new Date().toISOString(),
    };
    this.items.push(c);
    this.save();
    return copy(c);
  }

  update(id: string, patch: CalendarPatch): CalendarItem {
    const c = this.get(id);
    const next = copy(c);
    if (patch.title !== undefined) next.title = cleanText(patch.title, TITLE_MAX, '제목');
    if (patch.date !== undefined) {
      if (!isDate(patch.date)) throw new Error('날짜가 올바르지 않아요.');
      next.date = patch.date;
    }
    if (patch.time !== undefined) {
      if (patch.time !== null && !TIME.test(patch.time)) throw new Error('시간이 올바르지 않아요.');
      next.time = patch.time;
    }
    if (patch.kind !== undefined) {
      if (patch.kind !== 'deadline' && patch.kind !== 'event') throw new Error('일정 종류가 올바르지 않아요.');
      next.kind = patch.kind;
    }
    if (patch.done !== undefined) next.done = patch.done === true;
    if (patch.wsId !== undefined) next.wsId = this.checkWs(patch.wsId);
    const k = patch.checklist;
    if (k) {
      if ('add' in k) {
        if (next.checklist.length >= CHECK_MAX) throw new Error(`할 일은 ${CHECK_MAX}개까지 넣을 수 있어요.`);
        next.checklist.push({ id: newId('k'), text: cleanText(k.add, TITLE_MAX, '할 일'), done: false });
      } else {
        const item = next.checklist.find((x) => x.id === k.id);
        if (!item) throw new Error('할 일을 찾을 수 없어요.');
        if ('remove' in k) next.checklist = next.checklist.filter((x) => x.id !== k.id);
        else item.done = k.done === true;
      }
    }
    Object.assign(c, next);
    this.save();
    return copy(c);
  }

  remove(id: string): void {
    this.get(id);
    this.items = this.items.filter((x) => x.id !== id);
    this.save();
  }

  /** 워크스페이스를 지우면 그 일정은 지우지 않고 "내 일정"으로 남긴다. */
  detachWorkspace(wsId: string): void {
    let changed = false;
    for (const c of this.items) {
      if (c.wsId === wsId) {
        c.wsId = null;
        changed = true;
      }
    }
    if (changed) this.save();
  }
}
