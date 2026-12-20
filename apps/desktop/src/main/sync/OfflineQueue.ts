import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { privacyCheck } from '@cadora/core';
import { teamEventSchema, type TeamEvent } from '@cadora/protocol';

const WINDOW = 30 * 24 * 60 * 60 * 1000;
type Hold = 'clock_uncertain' | 'expired' | 'rejected' | 'permission';
type Entry = { event: TeamEvent; createdAt: number | null; hold: Hold | null };
type State = { version: 1; lastTrustedTime: number | null; entries: Entry[] };

/** One owner in the main process. trustedTime must come from a clock the caller has verified;
 * pass null if it cannot prove the time, including after an unverified restart. */
export class OfflineQueue {
  private state: State;
  constructor(private readonly file: string) {
    try {
      const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
      this.state = OfflineQueue.decode(raw);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Invalid or unreadable offline queue', { cause: error });
      this.state = { version: 1, lastTrustedTime: null, entries: [] };
    }
  }

  private static decode(raw: unknown): State {
    if (!raw || typeof raw !== 'object') throw new Error('invalid queue');
    const s = raw as State;
    if (s.version !== 1 || !Array.isArray(s.entries) || !(s.lastTrustedTime === null || Number.isSafeInteger(s.lastTrustedTime) && s.lastTrustedTime >= 0)) throw new Error('invalid queue');
    const ids = new Set<string>();
    for (const entry of s.entries) {
      if (!entry || !teamEventSchema.safeParse(entry.event).success || privacyCheck(entry.event).some(item => !item.ok) ||
        !(entry.createdAt === null || Number.isSafeInteger(entry.createdAt) && entry.createdAt >= 0) ||
        ![null, 'clock_uncertain', 'expired', 'rejected', 'permission'].includes(entry.hold) || ids.has(entry.event.id.toLowerCase())) throw new Error('invalid queue');
      ids.add(entry.event.id.toLowerCase());
    }
    return s;
  }

  private save(next: State): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, 'wx', 0o600);
      try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.file);
      this.state = next;
    } finally {
      try { unlinkSync(temporary); } catch { /* No temporary file remains after a successful rename. */ }
    }
  }

  private time(state: State, trustedTime: number | null): boolean {
    if (trustedTime === null || !Number.isSafeInteger(trustedTime) || trustedTime < 0 || (state.lastTrustedTime !== null && trustedTime < state.lastTrustedTime)) return false;
    state.lastTrustedTime = trustedTime;
    return true;
  }

  enqueue(input: unknown, trustedTime: number | null): void {
    if (privacyCheck(input).some(item => !item.ok)) throw new Error('privacy_violation');
    const event = teamEventSchema.parse(input);
    const existing = this.state.entries.find(entry => entry.event.id.toLowerCase() === event.id.toLowerCase());
    if (existing) throw new Error('duplicate_event_id');
    const next = structuredClone(this.state);
    const valid = this.time(next, trustedTime);
    next.entries.push({ event, createdAt: valid ? trustedTime : null, hold: valid ? null : 'clock_uncertain' });
    this.save(next);
  }

  /** Only the head of a team's queue may be sent. A held head blocks later events. */
  next(accountId: string, teamId: string, trustedTime: number | null): TeamEvent | null {
    const next = structuredClone(this.state);
    const entry = next.entries.find(item => item.event.userId === accountId && item.event.workspaceId === teamId);
    if (!entry) return null;
    const valid = this.time(next, trustedTime);
    if (!entry.hold) {
      if (!valid || entry.createdAt === null || trustedTime! < entry.createdAt) entry.hold = 'clock_uncertain';
      else if (trustedTime! - entry.createdAt > WINDOW) entry.hold = 'expired';
    }
    this.save(next);
    return entry.hold ? null : structuredClone(entry.event);
  }

  acknowledge(accountId: string, teamId: string, eventId: string): boolean {
    const index = this.state.entries.findIndex(item => item.event.userId === accountId && item.event.workspaceId === teamId);
    if (index < 0 || this.state.entries[index].event.id !== eventId) return false;
    const next = structuredClone(this.state);
    next.entries.splice(index, 1);
    this.save(next);
    return true;
  }

  reject(accountId: string, teamId: string, eventId: string): boolean {
    const next = structuredClone(this.state);
    const entry = next.entries.find(item => item.event.userId === accountId && item.event.workspaceId === teamId);
    if (!entry || entry.event.id !== eventId) return false;
    entry.hold = 'rejected';
    this.save(next);
    return true;
  }

  /** Preserve the head until the same account is authorized and subscribed again. */
  suspendPermission(accountId: string, teamId: string): void {
    const next = structuredClone(this.state);
    const entry = next.entries.find(item => item.event.userId === accountId && item.event.workspaceId === teamId);
    if (!entry || entry.hold) return;
    entry.hold = 'permission';
    this.save(next);
  }

  resumePermission(accountId: string, teamId: string): void {
    const next = structuredClone(this.state);
    const entry = next.entries.find(item => item.event.userId === accountId && item.event.workspaceId === teamId);
    if (!entry || entry.hold !== 'permission') return;
    entry.hold = null;
    this.save(next);
  }

  held(accountId: string, teamId: string): { id: string; reason: Hold }[] {
    return this.state.entries.filter(item => item.event.userId === accountId && item.event.workspaceId === teamId && item.hold !== null)
      .map(item => ({ id: item.event.id, reason: item.hold! }));
  }

  /** Call only after the user explicitly confirms deletion. */
  deleteHeld(accountId: string, teamId: string, eventId: string): boolean {
    const index = this.state.entries.findIndex(item => item.event.userId === accountId && item.event.workspaceId === teamId && item.event.id === eventId && item.hold !== null);
    if (index < 0) return false;
    const next = structuredClone(this.state);
    next.entries.splice(index, 1);
    this.save(next);
    return true;
  }
}
