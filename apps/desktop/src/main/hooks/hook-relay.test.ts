import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { HookReceiver, type HookEvent } from './hook-receiver';

const relay = resolve('apps/desktop/resources/hook-relay.cjs');

function runRelay(env: Record<string, string>, input: string): Promise<number | null> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, [relay], { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('error', reject);
    child.once('exit', resolveExit);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

it('relays authenticated input and exits successfully when the receiver is unavailable', async () => {
  const root = await mkdtemp(resolve(tmpdir(), 'cadora-relay-'));
  const events: HookEvent[] = [];
  const receiver = new HookReceiver((event) => events.push(event));
  try {
    const token = receiver.register('relay-run', root);
    const url = await receiver.start();
    const env = { CADORA_HOOK_URL: url, CADORA_HOOK_TOKEN: token, CADORA_RUN_ID: 'relay-run' };
    expect(await runRelay(env, JSON.stringify({ hook_event_name: 'Stop', prompt: 'private prompt' }))).toBe(0);
    await vi.waitFor(() => expect(events).toEqual([{ type: 'agent_status', runId: 'relay-run', status: 'done', source: 'hook' }]));
    await receiver.close();
    expect(await runRelay(env, '{}')).toBe(0);
  } finally {
    await receiver.close();
    await rm(root, { recursive: true, force: true });
  }
});
