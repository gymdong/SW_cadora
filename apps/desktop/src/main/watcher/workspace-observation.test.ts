import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { WorkspaceObservation } from './workspace-observation';

it('combines authenticated Hook and watcher observations and revokes them on close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-observation-'));
  execFileSync('git', ['init', '-b', 'main', root], { stdio: 'ignore' });
  const emit = vi.fn();
  const observation = new WorkspaceObservation(root, emit);
  try {
    await observation.start();
    const env = observation.registerRun('run-1');
    await writeFile(join(root, 'package.json'), 'private source');
    const post = () => fetch(env.CADORA_HOOK_URL, { method: 'POST', headers: { 'X-Cadora-Run': env.CADORA_RUN_ID, 'X-Cadora-Token': env.CADORA_HOOK_TOKEN }, body: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: join(root, 'package.json'), content: 'private source' }, prompt: 'private prompt' }) });
    expect((await post()).status).toBe(204);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0]).toMatchObject({ source: 'hook:PostToolUse', relativePath: 'package.json', category: 'dependency' });
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(/private|cadora-observation/);
    observation.unregisterRun('run-1');
    expect((await post()).status).toBe(401);
    await observation.close();
    await expect(post()).rejects.toThrow();
    expect(() => observation.registerRun('run-2')).toThrow('unavailable');
  } finally {
    await observation.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('closes resources even when startup and shutdown overlap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-observation-'));
  const observation = new WorkspaceObservation(root, () => {});
  try {
    const starting = observation.start();
    const closing = observation.close();
    await expect(starting).rejects.toThrow('Unable to start observation');
    await closing;
    expect(() => observation.registerRun('run')).toThrow('unavailable');
  } finally {
    await observation.close();
    await rm(root, { recursive: true, force: true });
  }
});
