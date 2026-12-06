import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const race = vi.hoisted(() => ({ enabled: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    link: async (source: string, destination: string) => {
      if (race.enabled && destination.endsWith('settings.local.json')) {
        race.enabled = false;
        await fs.writeFile(destination, '{"external":true}');
      }
      return fs.link(source, destination);
    },
  };
});

import { installHooks, recoverHookInstall } from './hook-installer';

it('preserves a settings file created after the final check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cadora-install-race-'));
  try {
    execFileSync('git', ['init', root], { stdio: 'ignore' });
    race.enabled = true;
    await expect(installHooks(root, '/opt/Cadora/hook-relay.cjs')).rejects.toThrow();
    expect(await readFile(join(root, '.claude', 'settings.local.json'), 'utf8')).toBe('{"external":true}');
    await expect(recoverHookInstall(root)).rejects.toThrow('conflicts');
  } finally {
    race.enabled = false;
    await rm(root, { recursive: true, force: true });
  }
});
