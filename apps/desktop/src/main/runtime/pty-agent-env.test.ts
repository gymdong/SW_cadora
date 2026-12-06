import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const pty = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node-pty', () => pty);
import { PtyRuntime } from './pty-runtime';

it('prevents agent environment from replacing system variables and passes hook credentials only to that run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-agent-env-'));
  const originalSecret = process.env.CADORA_TEST_PARENT_SECRET;
  const runtime = new PtyRuntime();
  const child = { onExit: vi.fn(), kill: vi.fn(), pid: 123 };
  pty.spawn.mockReturnValue(child);
  try {
    process.env.CADORA_TEST_PARENT_SECRET = 'parent-secret';
    await runtime.ensureWorkspace({ id: 'ws', cwd: root, env: { PROJECT_VALUE: 'project' } });
    for (const key of ['PATH', 'Path', 'SystemRoot', 'NoDefaultCurrentDirectoryInExePath']) {
      await expect(runtime.startAgent({ wsId: 'ws', runId: 'run', tool: 'claude-code', cwd: root, env: { [key]: 'bad' } })).rejects.toThrow('Invalid agent');
    }
    expect(pty.spawn).not.toHaveBeenCalled();
    await runtime.startAgent({ wsId: 'ws', runId: 'run', tool: 'claude-code', cwd: root, env: { CADORA_HOOK_TOKEN: 'run-token' } });
    const env = pty.spawn.mock.calls[0][2].env as Record<string, string>;
    expect(env.CADORA_HOOK_TOKEN).toBe('run-token');
    expect(env.PROJECT_VALUE).toBe('project');
    expect(env.CADORA_TEST_PARENT_SECRET).toBeUndefined();
    await runtime.startAgent({ wsId: 'ws', runId: 'other', tool: 'codex', cwd: root, env: {} });
    expect(pty.spawn.mock.calls[1][2].env.CADORA_HOOK_TOKEN).toBeUndefined();
  } finally {
    await runtime.dispose().catch(() => {});
    if (originalSecret === undefined) delete process.env.CADORA_TEST_PARENT_SECRET;
    else process.env.CADORA_TEST_PARENT_SECRET = originalSecret;
    pty.spawn.mockReset();
    await rm(root, { recursive: true, force: true });
  }
});
