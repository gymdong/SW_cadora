import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// browser.ts가 electron을 불러온다. 이 시험은 Electron 없이 폴더 정리만 본다.
const mock = vi.hoisted(() => ({
  sessionData: '',
  fromPartition: vi.fn<(partition: string) => Record<string, unknown>>(() => ({})),
}));
vi.mock('electron', () => ({
  app: { getPath: () => mock.sessionData },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: class {},
  WebContentsView: class {},
  session: { fromPartition: mock.fromPartition },
  shell: {},
}));

const { BROWSER_CLEANUP_FILE, BrowserManager, removeLeftoverBrowserData } = await import('./browser');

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

describe('워크스페이스를 지울 때 브라우저 세션', () => {
  function setup() {
    const userData = mkdtempSync(join(tmpdir(), 'cadora-browser-'));
    dirs.push(userData);
    mock.sessionData = userData;
    const wsId = 'ws_dddddddddddd';
    const partition = `persist:${wsId}`;
    const sessionDir = join(userData, 'Partitions', wsId);
    mkdirSync(join(sessionDir, 'Network'), { recursive: true });
    writeFileSync(join(sessionDir, 'Network', 'Cookies'), 'x');
    const workspaces = { get: () => ({ partition, tabs: [], activeTabId: null, downloadDir: join(userData, 'dl') }), has: () => true };
    const cleanupFile = join(userData, BROWSER_CLEANUP_FILE);
    const browser = new BrowserManager({} as never, workspaces as never, cleanupFile);
    return { userData, wsId, partition, sessionDir, browser, cleanupFile };
  }

  it('이번 실행에서 연 적 없는 세션은 새로 만들지 않고 세션 폴더를 바로 지운다(다음 시작 정리 목록에 남기지 않는다)', async () => {
    const { wsId, partition, sessionDir, browser, cleanupFile } = setup();
    mock.fromPartition.mockClear();
    await browser.dispose(wsId, partition);
    expect(mock.fromPartition).not.toHaveBeenCalled();
    expect(existsSync(sessionDir)).toBe(false);
    expect(existsSync(cleanupFile)).toBe(false);
  });

  it('연 세션은 저장소·캐시를 지우고 세션 폴더도 지운다', async () => {
    const { wsId, partition, sessionDir, browser } = setup();
    const ses = {
      storagePath: sessionDir,
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      on: vi.fn(),
      clearStorageData: vi.fn(async () => {}),
      clearCache: vi.fn(async () => {}),
    };
    mock.fromPartition.mockClear();
    mock.fromPartition.mockImplementation(() => ses);
    await browser.clearSession(wsId); // 세션을 연다(로그아웃 버튼과 같은 길)
    ses.clearStorageData.mockClear();
    await browser.dispose(wsId, partition);
    expect(mock.fromPartition).toHaveBeenCalledWith(partition);
    expect(ses.clearStorageData).toHaveBeenCalledTimes(1);
    expect(existsSync(sessionDir)).toBe(false);
    mock.fromPartition.mockImplementation(() => ({}));
  });

  it('파티션 이름이 워크스페이스 ID와 다르면(손상된 저장 파일 등) 다른 폴더를 지우지 않는다', async () => {
    const { userData, wsId, browser } = setup();
    const other = join(userData, 'Partitions', 'ws_eeeeeeeeeeee');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'f'), 'x');
    await browser.dispose(wsId, 'persist:ws_eeeeeeeeeeee');
    expect(existsSync(join(other, 'f'))).toBe(true);
  });
});
