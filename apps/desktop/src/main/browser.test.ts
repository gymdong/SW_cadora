import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// browser.ts가 electron을 불러온다. 이 시험은 Electron 없이 폴더 정리만 본다.
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: class {},
  WebContentsView: class {},
  session: { fromPartition: () => ({}) },
  shell: {},
}));

const { BROWSER_CLEANUP_FILE, removeLeftoverBrowserData } = await import('./browser');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('지운 워크스페이스의 브라우저 폴더 정리', () => {
  it('지울 때 기록한 ID의 세션·프로필 폴더만 지우고, 같은 ID의 워크스페이스나 다른 폴더는 두고, 이상한 값은 무시한다', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'cadora-browser-'));
    dirs.push(userData);
    const profiles = join(userData, 'browser-profiles');
    const dead = 'ws_aaaaaaaaaaaa';
    const live = 'ws_bbbbbbbbbbbb';
    for (const d of [join(userData, 'Partitions', dead, 'Network'), join(profiles, dead), join(userData, 'Partitions', live), join(userData, 'Partitions', 'other'), join(userData, 'evil')]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'f'), 'x');
    }
    writeFileSync(join(userData, BROWSER_CLEANUP_FILE), JSON.stringify([dead, live, '../evil', 'ws_cccccccccccc', 42]));
    await removeLeftoverBrowserData(userData, profiles, (id) => id === live);
    expect(existsSync(join(userData, 'Partitions', dead))).toBe(false);
    expect(existsSync(join(profiles, dead))).toBe(false);
    expect(existsSync(join(userData, 'Partitions', live, 'f'))).toBe(true);
    expect(existsSync(join(userData, 'Partitions', 'other', 'f'))).toBe(true);
    expect(existsSync(join(userData, 'evil', 'f'))).toBe(true);
    expect(JSON.parse(readFileSync(join(userData, BROWSER_CLEANUP_FILE), 'utf8'))).toEqual([]);
  });

  it('기록 파일이 없거나 깨져 있으면 아무것도 지우지 않는다', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'cadora-browser-'));
    dirs.push(userData);
    mkdirSync(join(userData, 'Partitions', 'ws_aaaaaaaaaaaa'), { recursive: true });
    await removeLeftoverBrowserData(userData, join(userData, 'browser-profiles'), () => false);
    writeFileSync(join(userData, BROWSER_CLEANUP_FILE), '{not json');
    await removeLeftoverBrowserData(userData, join(userData, 'browser-profiles'), () => false);
    expect(existsSync(join(userData, 'Partitions', 'ws_aaaaaaaaaaaa'))).toBe(true);
  });
});
