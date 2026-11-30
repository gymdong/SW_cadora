import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// agents.ts → workspaces.ts가 electron을 불러온다. 이 시험은 Electron 없이 돈다.
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));

const { AgentManager } = await import('./agents');
type HookListener = (e: { runId: string; wsId: string; signal: unknown }) => void;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(spawn: (spec: { onExit?: (code: number) => void }) => { termId: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'cadora-agent-'));
  dirs.push(dir);
  let listener: HookListener = () => {};
  const unregistered: string[] = [];
  const hooks = {
    url: 'http://127.0.0.1:1/hooks',
    onEvent: (cb: HookListener) => (listener = cb),
    register: () => 'token',
    unregister: (id: string) => unregistered.push(id),
  };
  const workspaces = { get: () => ({ localPath: dir }), envValues: async () => ({}) };
  const m = new AgentManager(workspaces as never, { spawn, stop: async () => {} } as never, hooks as never, join(dir, 'relay.cjs'), () => {});
  Object.assign(m, { claudePath: 'claude' }); // detect()(where.exe claude) 대신
  return { m, hook: (runId: string, signal: unknown) => listener({ runId, wsId: 'ws1', signal }), unregistered };
}

describe('에이전트 실행 상태', () => {
  it('/clear(SessionEnd → SessionStart) 뒤에도 실행 중으로 돌아온다 — 종료됨은 프로세스가 끝날 때만 굳는다', async () => {
    let onExit: ((code: number) => void) | undefined;
    const { m, hook, unregistered } = setup((spec) => {
      onExit = spec.onExit;
      return { termId: 'term1' };
    });
    const run = await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    const status = () => m.list('ws1')[0]?.status;
    hook(run.runId, { kind: 'status', status: 'working' });
    hook(run.runId, { kind: 'status', status: 'done' });
    hook(run.runId, { kind: 'status', status: 'exited' }); // SessionEnd(reason: clear)
    expect(status()).toBe('exited');
    hook(run.runId, { kind: 'status', status: 'working' }); // 이어지는 SessionStart
    expect(status()).toBe('working');

    onExit?.(0); // claude 프로세스가 실제로 끝남
    expect(status()).toBe('exited');
    expect(unregistered).toEqual([run.runId]);
    hook(run.runId, { kind: 'status', status: 'working' });
    hook(run.runId, { kind: 'activity' });
    expect(status()).toBe('exited');
  });

  it('터미널을 띄우지 못하면 시작 중 실행을 남기지 않고 hook 토큰도 거둔다', async () => {
    const { m, unregistered } = setup(() => {
      throw new Error('spawn failed');
    });
    await expect(m.start('ws1', { tool: 'claude', taskTitle: '작업' })).rejects.toThrow('spawn failed');
    expect(m.list('ws1')).toEqual([]);
    expect(unregistered).toHaveLength(1);
  });
});
