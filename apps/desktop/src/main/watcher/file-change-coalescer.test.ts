import { afterEach, expect, it, vi } from 'vitest';
import { FileChangeCoalescer } from './file-change-coalescer';

afterEach(() => vi.useRealTimers());

it('prefers Hook in either arrival order, scoped by relative path and time', () => {
  vi.useFakeTimers();
  const emit = vi.fn();
  const coalescer = new FileChangeCoalescer(emit);
  const watcher = { relativePath: 'package.json', category: 'dependency' as const, changeType: 'added' as const, branch: 'main', source: 'watcher' as const };
  const hook = { type: 'file_change' as const, runId: 'run-1', relativePath: 'package.json', category: 'dependency', changeType: 'modified' as const, source: 'hook:PostToolUse' as const };
  coalescer.accept(watcher);
  vi.advanceTimersByTime(500);
  coalescer.accept(hook);
  vi.advanceTimersByTime(500);
  coalescer.accept(watcher);
  vi.advanceTimersByTime(501);
  expect(emit.mock.calls.map(([event]) => event)).toEqual([hook]);
  coalescer.accept(watcher);
  vi.advanceTimersByTime(1000);
  expect(emit.mock.calls.map(([event]) => event)).toEqual([hook, watcher]);
  coalescer.close();
});

it('queues only allowlisted metadata, rejects sensitive paths, and clears pending work on close', () => {
  vi.useFakeTimers();
  const emit = vi.fn();
  const coalescer = new FileChangeCoalescer(emit);
  const event = { relativePath: 'package.json', category: 'dependency' as const, changeType: 'modified' as const, branch: 'main', source: 'watcher' as const, content: 'private source', prompt: 'private prompt' };
  coalescer.accept(event);
  coalescer.accept({ ...event, relativePath: '.env' });
  vi.advanceTimersByTime(1000);
  expect(emit).toHaveBeenCalledOnce();
  expect(emit.mock.calls[0][0]).toEqual({ relativePath: 'package.json', category: 'dependency', changeType: 'modified', branch: 'main', source: 'watcher' });
  coalescer.accept(event);
  coalescer.close();
  vi.advanceTimersByTime(1000);
  expect(emit).toHaveBeenCalledOnce();
});

it.each(['watcher first', 'hook first'])('preserves deletion near an edit Hook: %s', (order) => {
  vi.useFakeTimers();
  const emit = vi.fn();
  const coalescer = new FileChangeCoalescer(emit);
  const deletion = { relativePath: 'package.json', category: 'dependency' as const, changeType: 'deleted' as const, branch: 'main', source: 'watcher' as const };
  const hook = { type: 'file_change' as const, runId: 'run-1', relativePath: 'package.json', category: 'dependency', changeType: 'modified' as const, source: 'hook:PostToolUse' as const };
  if (order === 'watcher first') { coalescer.accept(deletion); coalescer.accept(hook); }
  else { coalescer.accept(hook); coalescer.accept(deletion); }
  vi.advanceTimersByTime(1000);
  expect(emit.mock.calls.map(([event]) => event)).toEqual([hook, deletion]);
  coalescer.close();
});
