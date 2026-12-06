import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PtyRuntime } from './pty-runtime';
import { TerminalController } from './terminal-controller';
import { workspaceTerminalOpener } from './workspace-terminal';

it.skipIf(process.platform === 'win32')('authorizes each workspace and isolates two real shell sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-workspace-term-'));
  const runtime = new PtyRuntime();
  try {
    await runtime.ensureWorkspace({ id: 'a', cwd: root, env: {} });
    await runtime.ensureWorkspace({ id: 'b', cwd: root, env: {} });
    const events: { owner: string; data: string }[] = [];
    const controller = new TerminalController(workspaceTerminalOpener(async (owner, ws) => owner === ws, () => runtime), (owner, event) => {
      if (event.type === 'terminal:data') events.push({ owner, data: event.data });
    });
    await expect(controller.open('a', { wsId: 'b' })).rejects.toThrow('not found');
    const a = await controller.open('a', { wsId: 'a' });
    const b = await controller.open('b', { wsId: 'b' });
    await expect(controller.close('a', b.termId)).rejects.toThrow('not found');
    await controller.close('a', a.termId);
    controller.write('b', b.termId, 'printf "WORKSPACE_%s\\n" B\n');
    await vi.waitFor(() => expect(events.filter((event) => event.owner === 'b').map((event) => event.data).join('')).toContain('WORKSPACE_B'));
    await controller.close('b', b.termId);
  } finally {
    await runtime.dispose().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('closes the shell if authorization is revoked while opening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-workspace-term-'));
  const runtime = new PtyRuntime();
  try {
    await runtime.ensureWorkspace({ id: 'a', cwd: root, env: {} });
    const stop = vi.spyOn(runtime, 'stop');
    const authorize = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(workspaceTerminalOpener(authorize, () => runtime)('owner', { wsId: 'a' })).rejects.toThrow('not found');
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    await runtime.dispose().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
