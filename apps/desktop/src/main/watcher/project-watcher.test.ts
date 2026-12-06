import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectWatcher, type ObservedFileChange } from './project-watcher';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function repository() {
  const root = await mkdtemp(join(tmpdir(), 'cadora-observe-')); roots.push(root);
  execFileSync('git', ['init', '-b', 'main', root], { stdio: 'ignore' });
  return root;
}

it('Git 변경을 분류하고 제외 및 링크 경계를 지키며 원문과 절대경로를 내보내지 않는다', async () => {
  const root = await repository();
  const outside = await mkdtemp(join(tmpdir(), 'cadora-outside-')); roots.push(outside);
  const events: ObservedFileChange[] = [];
  const watcher = new ProjectWatcher(root, (event) => events.push(event));
  await watcher.pollGit();
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await writeFile(join(root, 'schema.prisma'), 'private source');
  await writeFile(join(root, 'package.json'), '{}');
  await writeFile(join(root, 'docker-compose.yml'), 'private source');
  await writeFile(join(root, '.env'), 'SECRET=private');
  await writeFile(join(root, 'secret.key'), 'private');
  await writeFile(join(root, 'node_modules', 'hidden.js'), 'private');
  await symlink(outside, join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(outside, 'private.ts'), 'private');
  await watcher.pollGit();
  expect(events.map(({ relativePath, category }) => [relativePath, category]).sort()).toEqual([
    ['docker-compose.yml', 'infra'], ['package.json', 'dependency'], ['schema.prisma', 'db-schema'],
  ]);
  expect(JSON.stringify(events)).not.toContain(root);
  expect(JSON.stringify(events)).not.toContain('private');
  await watcher.pollGit();
  expect(events).toHaveLength(3);
  await watcher.close();
});

it('파일 감시 변경을 정제하고 종료 후 전달하지 않는다', async () => {
  const root = await repository();
  const events: ObservedFileChange[] = [];
  const watcher = new ProjectWatcher(root, (event) => events.push(event));
  await watcher.pollGit();
  await watcher.start();
  await writeFile(join(root, 'package.json'), 'private content');
  await writeFile(join(root, '.env'), 'private');
  await vi.waitFor(() => expect(events.some((event) => event.relativePath === 'package.json')).toBe(true), { timeout: 5000 });
  await watcher.pollGit();
  expect(events).toEqual([{ relativePath: 'package.json', category: 'dependency', changeType: 'added', branch: 'main', source: 'watcher' }]);
  await watcher.close();
});

it('scopes Git polling to a workspace nested inside a repository', async () => {
  const root = await repository();
  const workspace = join(root, 'nested workspace');
  await mkdir(workspace);
  const events: ObservedFileChange[] = [];
  const watcher = new ProjectWatcher(workspace, (event) => events.push(event));
  await watcher.pollGit();
  await writeFile(join(workspace, 'package.json'), '{}');
  await writeFile(join(root, 'outside.ts'), 'private');
  await watcher.pollGit();
  expect(events).toEqual([{ relativePath: 'package.json', category: 'dependency', changeType: 'added', branch: 'main', source: 'git' }]);
  await watcher.close();
});
