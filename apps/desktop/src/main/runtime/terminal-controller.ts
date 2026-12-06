import { randomUUID } from 'node:crypto';
import { terminalData, terminalId, terminalSize, terminalTarget, type TerminalTarget } from './terminal-input';

type Disposable = { dispose(): void };
export interface TerminalStream {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  onData(listener: (data: string) => void): Disposable;
  onExit(listener: () => void): Disposable;
  close(): Promise<void>;
}
type TerminalEvent =
  | { type: 'terminal:data'; termId: string; data: string }
  | { type: 'terminal:error'; termId: string; operation: 'write' | 'resize'; code: string; message: string };
type Entry = { owner: string; stream: TerminalStream; subscriptions: Disposable[]; closing?: Promise<void> };

/** Main-process boundary. The caller authenticates owners and resolves workspace/run access. */
export class TerminalController {
  private readonly entries = new Map<string, Entry>();
  private readonly closedOwners = new Set<string>();
  constructor(
    private readonly openStream: (owner: string, target: TerminalTarget) => Promise<TerminalStream>,
    private readonly emit: (owner: string, event: TerminalEvent) => void,
  ) {}

  async open(owner: string, input: unknown): Promise<{ termId: string }> {
    if (!owner || this.closedOwners.has(owner)) throw new Error('Invalid terminal owner');
    const target = terminalTarget(input);
    const stream = await this.openStream(owner, target);
    if (this.closedOwners.has(owner)) {
      await stream.close();
      throw new Error('Terminal owner closed');
    }
    const termId = randomUUID();
    const entry: Entry = { owner, stream, subscriptions: [] };
    this.entries.set(termId, entry);
    try {
      entry.subscriptions.push(stream.onData((data) => {
        if (this.entries.get(termId) === entry && !entry.closing) this.emit(owner, { type: 'terminal:data', termId, data });
      }));
      const exitSubscription = stream.onExit(() => this.forget(termId, entry));
      if (this.entries.get(termId) === entry) entry.subscriptions.push(exitSubscription);
      else {
        exitSubscription.dispose();
        throw new Error('Terminal unavailable');
      }
    } catch {
      this.forget(termId, entry);
      try { await stream.close(); } catch { /* Preserve the original failure. */ }
      throw new Error('Unable to open terminal');
    }
    return { termId };
  }

  private forget(termId: string, entry: Entry): void {
    if (this.entries.get(termId) !== entry) return;
    this.entries.delete(termId);
    for (const subscription of entry.subscriptions) subscription.dispose();
  }

  private get(owner: string, id: unknown): { termId: string; entry: Entry } {
    const termId = terminalId(id);
    const entry = this.entries.get(termId);
    if (!entry || entry.owner !== owner || entry.closing) throw new Error('Terminal not found');
    return { termId, entry };
  }

  write(owner: string, id: string, data: unknown): void {
    this.perform(owner, id, 'write', () => {
      const value = terminalData(data);
      return (entry) => entry.stream.write(value);
    });
  }

  resize(owner: string, id: string, cols: unknown, rows: unknown): void {
    this.perform(owner, id, 'resize', () => {
      const size = terminalSize(cols, rows);
      return (entry) => entry.stream.resize(size.cols, size.rows);
    });
  }

  private perform(owner: string, id: string, operation: 'write' | 'resize', prepare: () => (entry: Entry) => void): void {
    let entry: Entry;
    try { entry = this.get(owner, id).entry; } catch {
      this.emit(owner, { type: 'terminal:error', termId: typeof id === 'string' ? id : '', operation, code: 'not_found', message: 'Terminal not found' });
      return;
    }
    let action: (entry: Entry) => void;
    try { action = prepare(); } catch {
      this.emit(owner, { type: 'terminal:error', termId: id, operation, code: 'invalid_request', message: 'Terminal operation failed' });
      return;
    }
    try { action(entry); } catch {
      this.emit(owner, { type: 'terminal:error', termId: id, operation, code: 'internal_error', message: 'Terminal operation failed' });
    }
  }

  async close(owner: string, id: unknown): Promise<void> {
    const { termId, entry } = this.get(owner, id);
    try { entry.closing = entry.stream.close(); await entry.closing; this.forget(termId, entry); }
    catch { entry.closing = undefined; throw new Error('Unable to close terminal'); }
  }

  async closeOwner(owner: string): Promise<void> {
    this.closedOwners.add(owner);
    const closes = [...this.entries.entries()].filter(([, entry]) => entry.owner === owner)
      .map(([id, entry]) => entry.closing ?? this.close(owner, id));
    const results = await Promise.allSettled(closes);
    if (results.some((result) => result.status === 'rejected')) throw new Error('Unable to close all terminals');
  }
}
