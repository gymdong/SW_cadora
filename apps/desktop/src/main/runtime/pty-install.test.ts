import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

it.skipIf(process.platform === 'win32')('repairs only a pinned regular spawn helper and rejects symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-pty-install-')); roots.push(root);
  const dir = join(root, 'prebuilds', 'darwin-arm64');
  await mkdir(dir, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'node-pty', version: '1.1.0' }));
  const helper = join(dir, 'spawn-helper');
  await writeFile(helper, 'fixture');
  await chmod(helper, 0o644);
  const script = pathToFileURL(resolve(process.cwd(), 'pty-postinstall.mjs')).href;
  const run = () => execFileSync(process.execPath, ['--input-type=module', '-e', `import { preparePtyHelper } from ${JSON.stringify(script)}; await preparePtyHelper(process.argv[1], 'darwin', 'arm64')`, root], { stdio: 'ignore' });
  run();
  expect((await stat(helper)).mode & 0o111).toBe(0o111);
  await rm(helper);
  await symlink(join(root, 'package.json'), helper);
  expect(run).toThrow();
});
