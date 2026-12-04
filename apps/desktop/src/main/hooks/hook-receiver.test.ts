import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { HookReceiver, type HookEvent } from './hook-receiver';
import { FileChangeCoalescer } from '../watcher/file-change-coalescer';

const roots: string[] = [];
const receivers: HookReceiver[] = [];
afterEach(async () => {
  await Promise.all(receivers.splice(0).map((receiver) => receiver.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it('authenticates runs and emits sanitized metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-hook-')); roots.push(root);
  await writeFile(join(root, 'package.json'), '{}');
  const events: HookEvent[] = [];
  const receiver = new HookReceiver((event) => events.push(event)); receivers.push(receiver);
  const token = receiver.register('run-1', root);
  const url = await receiver.start();
  const post = (auth: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'X-Cadora-Run': 'run-1', 'X-Cadora-Token': auth }, body: JSON.stringify(body) });
  expect((await post('wrong', { hook_event_name: 'Stop' })).status).toBe(401);
  expect((await post(token, { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(root, 'package.json'), content: 'private code' } })).status).toBe(204);
  await vi.waitFor(() => expect(events).toHaveLength(1));
  expect(events[0]).toEqual({ type: 'file_change', runId: 'run-1', relativePath: 'package.json', category: 'dependency', changeType: 'modified', source: 'hook:PostToolUse' });
  await post(token, { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: join(root, '.env'), content: 'secret' } });
  await post(token, { hook_event_name: 'Stop', prompt: 'private prompt' });
  await vi.waitFor(() => expect(events).toHaveLength(2));
  expect(events[1]).toEqual({ type: 'agent_status', runId: 'run-1', status: 'done', source: 'hook' });
  receiver.unregister('run-1');
  expect((await post(token, { hook_event_name: 'Stop' })).status).toBe(401);
});

it('routes authenticated Hook metadata ahead of an earlier watcher observation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-hook-')); roots.push(root);
  await writeFile(join(root, 'package.json'), '{}');
  const emit = vi.fn();
  const log = vi.spyOn(console, 'log');
  const error = vi.spyOn(console, 'error');
  const coalescer = new FileChangeCoalescer(emit);
  const receiver = new HookReceiver((event) => { if (event.type === 'file_change') coalescer.accept(event); });
  receivers.push(receiver);
  try {
    const token = receiver.register('run-2', root);
    const url = await receiver.start();
    coalescer.accept({ relativePath: 'package.json', category: 'dependency', changeType: 'added', branch: 'main', source: 'watcher' });
    await fetch(url, { method: 'POST', headers: { 'X-Cadora-Run': 'run-2', 'X-Cadora-Token': token }, body: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: join(root, 'package.json'), content: 'private source' }, prompt: 'private prompt' }) });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0]).toMatchObject({ source: 'hook:PostToolUse', relativePath: 'package.json' });
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(/private|cadora-hook/);
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    coalescer.close();
    log.mockRestore();
    error.mockRestore();
  }
});
