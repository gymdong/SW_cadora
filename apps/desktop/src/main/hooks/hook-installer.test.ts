import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { installHooks, recoverHookInstall, removeHooks } from './hook-installer';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function repo() {
  const root = await mkdtemp(join(tmpdir(), 'cadora-install-')); roots.push(root);
  execFileSync('git', ['init', root], { stdio: 'ignore' });
  return root;
}
const relay = '/opt/Cadora/hook-relay.cjs';

it('installs and removes only owned entries while retaining user edits and Git exclusion', async () => {
  const root = await repo();
  const dir = join(root, '.claude'); await mkdir(dir);
  const target = join(dir, 'settings.local.json');
  await writeFile(target, JSON.stringify({ permissions: { allow: ['Read'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'user-hook' }] }] } }));
  const receipt = await installHooks(root, relay);
  expect(receipt.added).toHaveLength(6);
  expect(execFileSync('git', ['check-ignore', '-q', '--', '.claude/settings.local.json'], { cwd: root }).length).toBe(0);
  const current = JSON.parse(await readFile(target, 'utf8'));
  current.permissions.allow.push('Write');
  current.hooks.Stop.push({ hooks: [{ type: 'command', command: 'new-user-hook' }] });
  await writeFile(target, JSON.stringify(current));
  await expect(installHooks(root, relay)).rejects.toThrow('recovery required');
  await removeHooks(receipt);
  const result = JSON.parse(await readFile(target, 'utf8'));
  expect(result.permissions.allow).toEqual(['Read', 'Write']);
  expect(result.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'user-hook' }] }, { hooks: [{ type: 'command', command: 'new-user-hook' }] }]);
  expect(execFileSync('git', ['check-ignore', '-q', '--', '.claude/settings.local.json'], { cwd: root }).length).toBe(0);
});

it('refuses tracked or malformed settings without replacing user content', async () => {
  const root = await repo(); const dir = join(root, '.claude'); await mkdir(dir);
  const target = join(dir, 'settings.local.json');
  await writeFile(target, '{ invalid');
  await expect(installHooks(root, relay)).rejects.toThrow();
  expect(await readFile(target, 'utf8')).toBe('{ invalid');
  await writeFile(target, '{}');
  execFileSync('git', ['add', '-f', '.claude/settings.local.json'], { cwd: root });
  await expect(installHooks(root, relay)).rejects.toThrow('tracked');
  expect(await readFile(target, 'utf8')).toBe('{}');
});

it.skipIf(process.platform === 'win32')('refuses a symlinked settings directory', async () => {
  const root = await repo(); const outside = await mkdtemp(join(tmpdir(), 'cadora-outside-')); roots.push(outside);
  await symlink(outside, join(root, '.claude'));
  await expect(installHooks(root, relay)).rejects.toThrow('Unsafe settings directory');
});

it('refuses ambiguous removal without damaging settings and can retry after repair', async () => {
  const root = await repo();
  const receipt = await installHooks(root, relay);
  const target = join(root, '.claude', 'settings.local.json');
  const settings = JSON.parse(await readFile(target, 'utf8'));
  settings.hooks.Stop.push(settings.hooks.Stop[0]);
  const ambiguous = JSON.stringify(settings);
  await writeFile(target, ambiguous);
  await expect(removeHooks(receipt)).rejects.toThrow('Ambiguous');
  expect(await readFile(target, 'utf8')).toBe(ambiguous);
  settings.hooks.Stop.pop();
  await writeFile(target, JSON.stringify(settings));
  await removeHooks(receipt);
  expect(JSON.parse(await readFile(target, 'utf8')).hooks.Stop).toEqual([]);
});

it('does not write settings when Git exclusion is overridden and can retry', async () => {
  const root = await repo(); const dir = join(root, '.claude'); await mkdir(dir);
  const target = join(dir, 'settings.local.json');
  await writeFile(target, '{"user":true}');
  await writeFile(join(root, '.gitignore'), '!.claude/settings.local.json\n');
  await expect(installHooks(root, relay)).rejects.toThrow('not ignored');
  expect(await readFile(target, 'utf8')).toBe('{"user":true}');
  await writeFile(join(root, '.gitignore'), '');
  const receipt = await installHooks(root, relay);
  expect(receipt.added).toHaveLength(6);
  await removeHooks(receipt);
});

it('recovers a completed install receipt and preserves conflicting external edits', async () => {
  const root = await repo();
  const receipt = await installHooks(root, relay);
  expect(await recoverHookInstall(root)).toEqual(receipt);
  const target = join(root, '.claude', 'settings.local.json');
  const changed = JSON.parse(await readFile(target, 'utf8'));
  changed.user = 'new setting';
  await writeFile(target, JSON.stringify(changed));
  await expect(recoverHookInstall(root)).rejects.toThrow('conflicts');
  expect(JSON.parse(await readFile(target, 'utf8')).user).toBe('new setting');
  await removeHooks(receipt);
  expect(await recoverHookInstall(root)).toBeNull();
});

it('discards an interrupted journal if the original settings are untouched', async () => {
  const root = await repo();
  const dir = join(root, '.claude'); await mkdir(dir);
  const target = join(dir, 'settings.local.json');
  await writeFile(target, '{"user":true}');
  await installHooks(root, relay);
  await writeFile(target, '{"user":true}');
  expect(await recoverHookInstall(root)).toBeNull();
  const receipt = await installHooks(root, relay);
  await removeHooks(receipt);
});

it('refuses an existing lock without modifying the lock or settings', async () => {
  const root = await repo();
  const dir = join(root, '.claude'); await mkdir(dir);
  const lock = join(dir, '.cadora-hooks.lock');
  await writeFile(lock, 'held');
  await expect(installHooks(root, relay)).rejects.toThrow();
  expect(await readFile(lock, 'utf8')).toBe('held');
  await rm(lock);
  const receipt = await installHooks(root, relay);
  await removeHooks(receipt);
});

it('recovers either side of an interrupted removal without changing user settings', async () => {
  const root = await repo();
  const receipt = await installHooks(root, relay);
  const dir = join(root, '.claude');
  const target = join(dir, 'settings.local.json');
  const journalPath = join(dir, '.cadora-hooks.json');
  const before = await readFile(target);
  const journal = JSON.parse(await readFile(journalPath, 'utf8'));
  await removeHooks(receipt);
  const after = await readFile(target);
  const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  journal.removal = { before: hash(before), after: hash(after) };
  await writeFile(journalPath, JSON.stringify(journal));
  expect(await recoverHookInstall(root)).toBeNull();
  expect(await readFile(target)).toEqual(after);
  await writeFile(journalPath, JSON.stringify(journal));
  await writeFile(target, before);
  expect(await recoverHookInstall(root)).toEqual(receipt);
  await removeHooks(receipt);
  expect(await readFile(target)).toEqual(after);
});

it('preserves incomplete recovery records and settings instead of guessing', async () => {
  const root = await repo();
  const dir = join(root, '.claude'); await mkdir(dir);
  const target = join(dir, 'settings.local.json');
  const journal = join(dir, '.cadora-hooks.json');
  await writeFile(target, '{"user":true}');
  await writeFile(journal, '{');
  await expect(recoverHookInstall(root)).rejects.toThrow();
  expect(await readFile(target, 'utf8')).toBe('{"user":true}');
  expect(await readFile(journal, 'utf8')).toBe('{');
});

it.skipIf(process.platform === 'win32')('keeps an orphaned lock after the owner is killed and refuses recovery', async () => {
  const root = await repo();
  const dir = join(root, '.claude'); await mkdir(dir);
  const target = join(dir, 'settings.local.json');
  const lock = join(dir, '.cadora-hooks.lock');
  await writeFile(target, '{"user":true}');
  const child = spawn(process.execPath, ['-e', "require('node:fs').openSync(process.argv[1], 'wx'); process.stdout.write('ready'); setInterval(() => {}, 1000)", lock], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(child.stdout, 'data');
    child.kill('SIGKILL');
    const [, signal] = await once(child, 'exit');
    expect(signal).toBe('SIGKILL');
    await expect(recoverHookInstall(root)).rejects.toThrow();
    expect(await readFile(lock, 'utf8')).toBe('');
    expect(await readFile(target, 'utf8')).toBe('{"user":true}');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});
