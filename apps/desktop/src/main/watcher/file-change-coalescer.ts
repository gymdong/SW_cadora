import { classify, privacyCheck } from '@cadora/core';
import type { HookEvent } from '../hooks/hook-receiver';
import type { ObservedFileChange } from './project-watcher';

type HookFileChange = Extract<HookEvent, { type: 'file_change' }>;
type FileChange = HookFileChange | ObservedFileChange;
const WINDOW_MS = 1000;

/** One instance per workspace; accepts sanitized observations, never raw Hook JSON. */
export class FileChangeCoalescer {
  private readonly pending = new Map<string, Set<{ timer: ReturnType<typeof setTimeout>; changeType: ObservedFileChange['changeType'] }>>();
  private readonly recentHooks = new Map<string, number>();
  private closed = false;

  constructor(private readonly emit: (event: FileChange) => void) {}

  accept(input: FileChange): void {
    if (this.closed) return;
    const classification = classify(input.relativePath);
    if ('excluded' in classification || classification.cat !== input.category) return;
    // Explicit projection prevents untrusted extra fields from entering the delay queue.
    const event: FileChange = input.source === 'hook:PostToolUse'
      ? { type: 'file_change', runId: input.runId, relativePath: input.relativePath, category: classification.cat, changeType: 'modified', source: input.source }
      : { relativePath: input.relativePath, category: classification.cat, changeType: input.changeType, branch: input.branch, source: input.source };
    if (!privacyCheck(event).every((result) => result.ok)) return;
    const key = process.platform === 'win32' ? event.relativePath.toLowerCase() : event.relativePath;
    const now = Date.now();
    for (const [path, at] of this.recentHooks) if (now - at > WINDOW_MS) this.recentHooks.delete(path);
    if (event.source === 'hook:PostToolUse') {
      const pending = this.pending.get(key);
      for (const item of pending ?? []) {
        if (item.changeType !== 'deleted') { clearTimeout(item.timer); pending!.delete(item); }
      }
      if (!pending?.size) this.pending.delete(key);
      this.recentHooks.set(key, now);
      this.emit(event);
    } else if (event.source === 'watcher') {
      const last = this.recentHooks.get(key);
      if (event.changeType !== 'deleted' && last !== undefined && now - last <= WINDOW_MS) return;
      this.schedule(key, event);
    } else {
      this.emit(event);
    }
  }

  private schedule(key: string, event: ObservedFileChange): void {
    const timers = this.pending.get(key) ?? new Set();
    const item = { changeType: event.changeType, timer: setTimeout(() => {
      timers.delete(item);
      if (!timers.size) this.pending.delete(key);
      if (!this.closed) this.emit(event);
    }, WINDOW_MS) };
    timers.add(item);
    this.pending.set(key, timers);
  }

  close(): void {
    this.closed = true;
    for (const timers of this.pending.values()) for (const item of timers) clearTimeout(item.timer);
    this.pending.clear();
    this.recentHooks.clear();
  }
}
