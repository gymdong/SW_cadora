import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PtyRuntime } from './pty-runtime';
import { TerminalController } from './terminal-controller';
import { openPtyTerminal } from './pty-terminal-stream';

const roots: string[] = [];
const runtimes: PtyRuntime[] = [];
afterEach(async () => {
  await Promise.allSettled(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
  delete process.env.CADORA_TEST_PARENT_SECRET;
});

it.skipIf(process.platform === 'win32')('isolates terminals, environment and workspace ownership with real PTYs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora 작업 폴더 ')); roots.push(root);
  const runtime = new PtyRuntime(); runtimes.push(runtime);
  process.env.CADORA_TEST_PARENT_SECRET = 'must-not-leak';
  await runtime.ensureWorkspace({ id: 'a', cwd: root, env: { TEST_WORKSPACE: 'alpha' } });
  await runtime.ensureWorkspace({ id: 'b', cwd: root, env: { TEST_WORKSPACE: 'beta' } });
  const a = await runtime.openTerminal('a');
  const b = await runtime.openTerminal('b');
  let outputA = ''; let outputB = '';
  runtime.onData('a', a.handle, (data) => { outputA += data; });
  runtime.onData('b', b.handle, (data) => { outputB += data; });
  expect(() => runtime.write('b', a.handle, 'bad')).toThrow('Process not found');
  expect(() => runtime.write('a', a.handle, null as unknown as string)).toThrow('Invalid terminal input');
  expect(() => runtime.resize('a', a.handle, 0, 24)).toThrow('Invalid terminal size');
  runtime.resize('a', a.handle, 100, 30);
  runtime.write('a', a.handle, 'printf "A=%s SECRET=%s\\n" "$TEST_WORKSPACE" "$CADORA_TEST_PARENT_SECRET"\n');
  runtime.write('b', b.handle, 'printf "B=%s\\n" "$TEST_WORKSPACE"\n');
  await vi.waitFor(() => { expect(outputA).toContain('A=alpha SECRET='); expect(outputB).toContain('B=beta'); });
  expect(outputA).not.toContain('must-not-leak');
  await runtime.stop('a', a.handle);
  expect(() => runtime.write('a', a.handle, 'bad')).toThrow('Process not found');
  runtime.write('b', b.handle, 'printf "STILL_%s\\n" ALIVE\n');
  await vi.waitFor(() => expect(outputB).toContain('STILL_ALIVE'));
});

it('rejects reserved workspace environment names regardless of case', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-runtime-')); roots.push(root);
  const runtime = new PtyRuntime(); runtimes.push(runtime);
  for (const key of ['Path', 'cadora_hook_token', 'CADORA_RUN_ID', 'NoDefaultCurrentDirectoryInExePath']) {
    await expect(runtime.ensureWorkspace({ id: 'a', cwd: root, env: { [key]: 'override' } })).rejects.toThrow('Invalid workspace');
  }
  await expect(runtime.ensureWorkspace({ id: 'a', cwd: root, env: { PROJECT_VALUE: 'ok' } })).resolves.toBeUndefined();
});

it('rejects an agent working directory outside its workspace before starting a process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-runtime-')); roots.push(root);
  const outside = await mkdtemp(join(tmpdir(), 'cadora-outside-')); roots.push(outside);
  const runtime = new PtyRuntime(); runtimes.push(runtime);
  await runtime.ensureWorkspace({ id: 'a', cwd: root, env: {} });
  await expect(runtime.openTerminal('a', '' as 'cmd')).rejects.toThrow('Invalid shell');
  await expect(runtime.startAgent({ wsId: 'a', runId: 'run', tool: 'codex', cwd: outside, env: {} })).rejects.toThrow('outside workspace');
});

it.skipIf(process.platform === 'win32')('routes a real shell through the terminal controller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-terminal-')); roots.push(root);
  const runtime = new PtyRuntime(); runtimes.push(runtime);
  await runtime.ensureWorkspace({ id: 'ws', cwd: root, env: {} });
  let output = '';
  const controller = new TerminalController(async (_owner, target) => {
    if (!('wsId' in target)) throw new Error('Unsupported target');
    return openPtyTerminal(runtime, target.wsId, target.shell);
  }, (_owner, event) => { if (event.type === 'terminal:data') output += event.data; });
  const { termId } = await controller.open('window', { wsId: 'ws' });
  controller.resize('window', termId, 100, 30);
  controller.write('window', termId, 'printf "CONTROLLER_%s\\n" READY\n');
  await vi.waitFor(() => expect(output).toContain('CONTROLLER_READY'));
  await controller.close('window', termId);
});
