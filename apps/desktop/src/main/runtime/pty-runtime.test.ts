import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PtyRuntime } from './pty-runtime';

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
  await runtime.ensureWorkspace({ id: 'a', cwd: root, env: { CADORA_TEST_WORKSPACE: 'alpha' } });
  await runtime.ensureWorkspace({ id: 'b', cwd: root, env: { CADORA_TEST_WORKSPACE: 'beta' } });
  const a = await runtime.openTerminal('a');
  const b = await runtime.openTerminal('b');
  let outputA = ''; let outputB = '';
  runtime.onData('a', a.handle, (data) => { outputA += data; });
  runtime.onData('b', b.handle, (data) => { outputB += data; });
  expect(() => runtime.write('b', a.handle, 'bad')).toThrow('Process not found');
  expect(() => runtime.write('a', a.handle, null as unknown as string)).toThrow('Invalid terminal input');
  expect(() => runtime.resize('a', a.handle, 0, 24)).toThrow('Invalid terminal size');
  runtime.resize('a', a.handle, 100, 30);
  runtime.write('a', a.handle, 'printf "A=%s SECRET=%s\\n" "$CADORA_TEST_WORKSPACE" "$CADORA_TEST_PARENT_SECRET"\n');
  runtime.write('b', b.handle, 'printf "B=%s\\n" "$CADORA_TEST_WORKSPACE"\n');
  await vi.waitFor(() => { expect(outputA).toContain('A=alpha SECRET='); expect(outputB).toContain('B=beta'); });
  expect(outputA).not.toContain('must-not-leak');
  await runtime.stop('a', a.handle);
  expect(() => runtime.write('a', a.handle, 'bad')).toThrow('Process not found');
  runtime.write('b', b.handle, 'printf "STILL_%s\\n" ALIVE\n');
  await vi.waitFor(() => expect(outputB).toContain('STILL_ALIVE'));
});

it('rejects an agent working directory outside its workspace before starting a process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-runtime-')); roots.push(root);
  const outside = await mkdtemp(join(tmpdir(), 'cadora-outside-')); roots.push(outside);
  const runtime = new PtyRuntime(); runtimes.push(runtime);
  await runtime.ensureWorkspace({ id: 'a', cwd: root, env: {} });
  await expect(runtime.openTerminal('a', '' as 'cmd')).rejects.toThrow('Invalid shell');
  await expect(runtime.startAgent({ wsId: 'a', runId: 'run', tool: 'codex', cwd: outside, env: {} })).rejects.toThrow('outside workspace');
});
