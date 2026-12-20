import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { serverWsMessageSchema, snapshotSchema, type SyncSnapshot } from '@cadora/protocol';
import { z } from 'zod';

const persistedMessage = serverWsMessageSchema.refine(message =>
  ['event', 'state.changed', 'member.updated', 'config.updated', 'presence', 'alert'].includes(message.t));
const recordSchema = z.strictObject({
  version: z.literal(1), accountId: z.string().min(1), workspaceId: z.string().min(1),
  snapshot: snapshotSchema, cursor: z.string().regex(/^(0|[1-9][0-9]*)$/),
  messages: z.array(persistedMessage).max(5000),
});
type RecordValue = z.infer<typeof recordSchema>;

/** One owner per file. A caller must authorize the team and allocate a separate file per account and team. */
export class AtomicRecoveryStore {
  private committed: RecordValue | null = null;
  private staged: RecordValue | null = null;

  constructor(private readonly file: string, private readonly accountId: string, private readonly workspaceId: string) {
    if (!accountId || !workspaceId) throw new Error('invalid_owner');
    try {
      const record = recordSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      this.validate(record);
      this.committed = record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('invalid_recovery_store', { cause: error });
    }
  }

  private validate(record: RecordValue): void {
    if (record.accountId !== this.accountId || record.workspaceId !== this.workspaceId || record.snapshot.workspaceId !== this.workspaceId) throw new Error('invalid_owner');
    if (record.snapshot.alerts.some(alert => alert.workspaceId !== this.workspaceId || alert.recipientId !== this.accountId) ||
        record.snapshot.activeRuns.some(run => run.workspaceId !== this.workspaceId)) throw new Error('invalid_snapshot_owner');
    let cursor = record.snapshot.snapshotSeq;
    const seen = new Set<string>();
    for (const message of record.messages) {
      const workspace = message.t === 'event' ? message.event.workspaceId : message.t === 'alert' ? message.alert.workspaceId : 'workspaceId' in message ? message.workspaceId : undefined;
      if (workspace !== this.workspaceId) throw new Error('invalid_workspace');
      if (message.t === 'alert' && message.alert.recipientId !== this.accountId) throw new Error('invalid_recipient');
      if (message.t === 'event') {
        if (BigInt(message.seq) <= BigInt(cursor) || seen.has(message.event.id.toLowerCase())) throw new Error('invalid_event_order');
        cursor = message.seq; seen.add(message.event.id.toLowerCase());
      }
    }
    if (record.cursor !== cursor) throw new Error('invalid_cursor');
  }

  private save(value: RecordValue): void {
    this.validate(value);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, 'wx', 0o600);
      try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.file);
      this.committed = value;
    } finally { try { unlinkSync(temporary); } catch { /* Already renamed or never created. */ } }
  }

  read(): RecordValue | null { return this.committed ? structuredClone(this.committed) : null; }

  stageSnapshot(input: SyncSnapshot): void {
    const snapshot = snapshotSchema.parse(input);
    if (snapshot.workspaceId !== this.workspaceId) throw new Error('invalid_workspace');
    const staged: RecordValue = { version: 1, accountId: this.accountId, workspaceId: this.workspaceId, snapshot, cursor: snapshot.snapshotSeq, messages: [] };
    this.validate(staged);
    this.staged = staged;
  }

  private append(record: RecordValue, input: unknown): RecordValue {
    const message = persistedMessage.parse(input);
    if (record.messages.length >= 5000) throw new Error('recovery_store_full');
    const next = { ...record, messages: [...record.messages, message] };
    if (message.t === 'event') {
      const prior = record.messages.find(item => item.t === 'event' && item.event.id.toLowerCase() === message.event.id.toLowerCase());
      if (prior) {
        if (JSON.stringify(prior) !== JSON.stringify(message)) throw new Error('event_conflict');
        return record;
      }
      next.cursor = message.seq;
    }
    this.validate(next);
    return next;
  }

  stageMessage(input: unknown): void {
    if (!this.staged) throw new Error('no_staged_snapshot');
    this.staged = this.append(this.staged, input);
  }

  discardStaged(): void { this.staged = null; }

  commitSnapshot(snapshot: SyncSnapshot): void {
    if (!this.staged || JSON.stringify(this.staged.snapshot) !== JSON.stringify(snapshotSchema.parse(snapshot))) throw new Error('snapshot_mismatch');
    this.save(this.staged);
    this.staged = null;
  }

  applyMessage(input: unknown): void {
    if (this.staged) throw new Error('recovery_in_progress');
    if (!this.committed) throw new Error('no_committed_snapshot');
    const next = this.append(this.committed, input);
    if (next !== this.committed) this.save(next);
  }
}
