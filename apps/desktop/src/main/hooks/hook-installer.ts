import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { mergeHookSettings } from './hook-settings';

const git = promisify(execFile);
const settingsPath = '.claude/settings.local.json';
type Settings = Record<string, unknown>;
export type HookInstallReceipt = { root: string; relayPath: string; added: string[] };

async function regularFile(path: string): Promise<Buffer | null> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe file');
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try { return await file.readFile(); } finally { await file.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function parseSettings(data: Buffer | null): Settings {
  const value: unknown = data ? JSON.parse(data.toString('utf8')) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid settings');
  return value as Settings;
}

async function gitOutput(root: string, args: string[]): Promise<string> {
  const result = await git('git', args, { cwd: root, windowsHide: true, maxBuffer: 1024 * 1024 });
  return result.stdout.trim();
}

async function locked<T>(root: string, action: (dir: string) => Promise<T>): Promise<T> {
  if (!isAbsolute(root)) throw new Error('Invalid project root');
  const actualRoot = await realpath(root);
  if (await realpath(await gitOutput(actualRoot, ['rev-parse', '--show-toplevel'])) !== actualRoot) throw new Error('Project root must be Git root');
  const dir = join(actualRoot, '.claude');
  await mkdir(dir, { recursive: true });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(dir) !== dir) throw new Error('Unsafe settings directory');
  const lockPath = join(dir, '.cadora-hooks.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try { return await action(dir); } finally { await lock.close(); await rm(lockPath, { force: true }); }
}

async function atomicWrite(path: string, before: Buffer | null, content: string): Promise<void> {
  const temp = join(dirname(path), `.cadora-${randomUUID()}.tmp`);
  const file = await open(temp, 'wx', 0o600);
  try {
    if (before) await file.chmod((await lstat(path)).mode & 0o777);
    await file.writeFile(content, 'utf8');
    await file.sync();
    await file.close();
    const current = await regularFile(path);
    if (before === null ? current !== null : current === null || !before.equals(current)) throw new Error('Settings changed during update');
    await rename(temp, path);
  } finally {
    await file.close().catch(() => {});
    await rm(temp, { force: true });
  }
}

/** The receipt identifies entries added by this install; keep it for removal. */
export async function installHooks(root: string, relayPath: string): Promise<HookInstallReceipt> {
  return locked(root, async (dir) => {
    const actualRoot = dirname(dir);
    const target = join(dir, 'settings.local.json');
    const before = await regularFile(target);
    const settings = parseSettings(before);
    const merged = mergeHookSettings(settings, relayPath);
    const oldHooks = (settings.hooks ?? {}) as Record<string, unknown[]>;
    const newHooks = merged.hooks as Record<string, unknown[]>;
    const added = Object.keys(newHooks).filter((name) => (newHooks[name]?.length ?? 0) > (oldHooks[name]?.length ?? 0));
    if (await gitOutput(actualRoot, ['ls-files', '--', settingsPath])) throw new Error('Settings file is tracked');
    const exclude = resolve(actualRoot, await gitOutput(actualRoot, ['rev-parse', '--git-path', 'info/exclude']));
    const originalExclude = await regularFile(exclude);
    if (originalExclude === null) throw new Error('Git exclude unavailable');
    const entries = ['/.claude/settings.local.json', '/.claude/.cadora-*.tmp', '/.claude/.cadora-hooks.lock'];
    const existing = originalExclude.toString('utf8').split(/\r?\n/);
    const missing = entries.filter((entry) => !existing.includes(entry));
    if (missing.length) {
      const handle = await open(exclude, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0));
      try { await handle.writeFile(`${originalExclude.length && !originalExclude.toString('utf8').endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`); await handle.sync(); } finally { await handle.close(); }
    }
    for (const path of [settingsPath, '.claude/.cadora-test.tmp', '.claude/.cadora-hooks.lock']) {
      try { await gitOutput(actualRoot, ['check-ignore', '-q', '--', path]); } catch { throw new Error('Settings file is not ignored'); }
    }
    if (added.length) await atomicWrite(target, before, `${JSON.stringify(merged, null, 2)}\n`);
    return { root: actualRoot, relayPath, added };
  });
}

/** Remove only entries this receipt added; leave the Git ignore rule in place. */
export async function removeHooks(receipt: HookInstallReceipt): Promise<void> {
  if (!receipt.added.length) return;
  await locked(receipt.root, async (dir) => {
    const target = join(dir, 'settings.local.json');
    const before = await regularFile(target);
    if (!before) return;
    const settings = parseSettings(before);
    const template = mergeHookSettings({}, receipt.relayPath).hooks as Record<string, unknown[]>;
    const hooks = settings.hooks;
    if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) throw new Error('Invalid Hook settings');
    const result = { ...(hooks as Record<string, unknown>) };
    for (const name of receipt.added) {
      if (!Object.hasOwn(template, name) || !Array.isArray(result[name])) throw new Error('Invalid Hook receipt or settings');
      const expected = JSON.stringify(template[name][0]);
      const entries = result[name] as unknown[];
      const matches = entries.filter((entry) => JSON.stringify(entry) === expected);
      if (matches.length > 1) throw new Error('Ambiguous Hook entry');
      result[name] = entries.filter((entry) => JSON.stringify(entry) !== expected);
    }
    await atomicWrite(target, before, `${JSON.stringify({ ...settings, hooks: result }, null, 2)}\n`);
  });
}
