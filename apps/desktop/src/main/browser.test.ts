import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// browser.ts가 electron을 불러온다. Electron 없이 가짜 웹 뷰·창·세션으로 본다.
const mock = vi.hoisted(() => {
  type Fn = (...a: unknown[]) => void;
  class Emitter {
    private readonly ls = new Map<string, Fn[]>();
    on(e: string, f: Fn): this {
      this.ls.set(e, [...(this.ls.get(e) ?? []), f]);
      return this;
    }
    once(e: string, f: Fn): this {
      const w: Fn = (...a) => {
        this.off(e, w);
        f(...a);
      };
      return this.on(e, w);
    }
    off(e: string, f: Fn): this {
      this.ls.set(e, (this.ls.get(e) ?? []).filter((x) => x !== f));
      return this;
    }
    emit(e: string, ...a: unknown[]): boolean {
      for (const f of [...(this.ls.get(e) ?? [])]) f(...a);
      return true;
    }
  }
  class FakeWebContents extends Emitter {
    destroyed = false;
    url = '';
    openHandler: ((d: { url: string }) => unknown) | null = null;
    readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    setWindowOpenHandler(h: (d: { url: string }) => unknown): void {
      this.openHandler = h;
    }
    loadURL(u: string): Promise<void> {
      this.url = u;
      return Promise.resolve();
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    close(): void {
      this.destroyed = true;
      this.emit('destroyed');
    }
    reload(): void {}
    getURL(): string {
      return this.url;
    }
    getTitle(): string {
      return this.url;
    }
    isLoading(): boolean {
      return false;
    }
    getZoomFactor(): number {
      return 1;
    }
  }
  const views: FakeView[] = [];
  const windows: FakeWindow[] = [];
  class FakeView {
    webContents: FakeWebContents | undefined = new FakeWebContents();
    constructor(readonly opts: Record<string, unknown>) {
      views.push(this);
    }
    setVisible(): void {}
    setBounds(): void {}
  }
  class FakeWindow extends Emitter {
    destroyed = false;
    readonly webContents: FakeWebContents;
    constructor(readonly opts: Record<string, unknown>) {
      super();
      this.webContents = opts['webContents'] as FakeWebContents;
      windows.push(this);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      this.destroyed = true;
      this.emit('closed');
    }
  }
  return {
    sessionData: '',
    fromPartition: vi.fn<(partition: string) => Record<string, unknown>>(() => ({})),
    emit: vi.fn(),
    spawn: vi.fn(),
    Emitter,
    FakeWebContents,
    FakeView,
    FakeWindow,
    views,
    windows,
  };
});
vi.mock('electron', () => ({
  app: { getPath: () => mock.sessionData },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: mock.FakeWindow,
  WebContentsView: mock.FakeView,
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  session: { fromPartition: mock.fromPartition },
  shell: { openExternal: vi.fn(async () => {}) },
}));
vi.mock('./events', () => ({ emit: mock.emit }));
vi.mock('node:child_process', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:child_process')>()), spawn: mock.spawn }));

const { BROWSER_CLEANUP_FILE, BrowserManager, MAX_POPUPS_PER_WORKSPACE, removeLeftoverBrowserData } = await import('./browser');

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

describe('웹 페이지가 앱을 막거나 정리를 깨뜨리지 못한다', () => {
  type Handler = (d: { url: string }) => {
    action: string;
    overrideBrowserWindowOptions?: { webPreferences?: Record<string, unknown> };
    createWindow?: (o: Record<string, unknown>) => unknown;
  };
  function live() {
    const userData = mkdtempSync(join(tmpdir(), 'cadora-browser-'));
    dirs.push(userData);
    mock.sessionData = userData;
    const wsId = 'ws_ffffffffffff';
    const partition = `persist:${wsId}`;
    const sessionDir = join(userData, 'Partitions', wsId);
    mkdirSync(sessionDir, { recursive: true });
    const ws = { partition, tabs: [], activeTabId: null, downloadDir: join(userData, 'dl'), state: 'active' };
    const flags = { alive: true };
    const workspaces = { get: () => ws, has: () => flags.alive, setTabs: vi.fn() };
    const win = {
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      isDestroyed: () => false,
      getBounds: () => ({ x: 100, y: 100, width: 1200, height: 800 }),
    };
    const ses = Object.assign(new mock.Emitter(), {
      storagePath: sessionDir,
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      clearStorageData: vi.fn(async () => {}),
      clearCache: vi.fn(async () => {}),
    });
    mock.fromPartition.mockImplementation(() => ses as never);
    mock.emit.mockClear();
    const browser = new BrowserManager(win as never, workspaces as never, join(userData, BROWSER_CLEANUP_FILE));
    return { userData, wsId, partition, sessionDir, ws, flags, workspaces, win, ses, browser };
  }
  /** 페이지가 window.close()를 불렀을 때: Electron은 웹 페이지를 없애고 view.webContents가 undefined가 된다. */
  function pageClosesItself(view: InstanceType<typeof mock.FakeView>): void {
    const wc = view.webContents!;
    view.webContents = undefined;
    wc.destroyed = true;
    wc.emit('destroyed');
  }
  afterEach(() => {
    mock.fromPartition.mockImplementation(() => ({}));
  });

  it('팝업: 페이지가 window.open 기능 문자열로 준 창 옵션(modal·closable·alwaysOnTop·frame 등)은 쓰지 않고 정한 옵션만 쓴다', () => {
    const { wsId, partition, win, browser } = live();
    browser.openTab(wsId, 'https://example.com/');
    const handler = mock.views.at(-1)!.webContents!.openHandler as Handler;
    const res = handler({ url: 'https://example.com/login' });
    expect(res.action).toBe('allow');
    expect(res.overrideBrowserWindowOptions?.webPreferences).toMatchObject({ partition, sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(res.overrideBrowserWindowOptions?.webPreferences?.['preload']).toBeUndefined();
    const guest = new mock.FakeWebContents();
    // Electron이 createWindow에 넘기는 옵션에는 페이지가 정한 창 옵션이 섞여 있다.
    const returned = res.createWindow!({
      webContents: guest,
      webPreferences: { partition, sandbox: true },
      modal: true,
      closable: false,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      transparent: true,
      opacity: 0.05,
      focusable: false,
      show: false,
      minWidth: 5000,
      minHeight: 5000,
    });
    expect(returned).toBe(guest);
    const w = mock.windows.at(-1)!;
    expect(Object.keys(w.opts).sort()).toEqual(['autoHideMenuBar', 'height', 'parent', 'show', 'webContents', 'webPreferences', 'width', 'x', 'y']);
    expect(w.opts).toMatchObject({ parent: win, show: true, autoHideMenuBar: true });
    // 팝업에도 같은 제한(웹 주소만, 팝업이 또 여는 창도 같은 규칙)이 걸린다.
    expect(guest.openHandler).toBeTypeOf('function');
  });

  it('팝업: 직접 만든 팝업도 개수 제한에 들어가 다섯 개를 넘으면 더 열지 않는다', () => {
    const { wsId, partition, browser } = live();
    browser.openTab(wsId, 'https://example.com/');
    const handler = mock.views.at(-1)!.webContents!.openHandler as Handler;
    for (let i = 0; i < MAX_POPUPS_PER_WORKSPACE; i++) {
      const res = handler({ url: 'https://example.com/p' });
      expect(res.action).toBe('allow');
      res.createWindow!({ webContents: new mock.FakeWebContents(), webPreferences: { partition } });
    }
    expect(handler({ url: 'https://example.com/p' }).action).toBe('deny');
    mock.windows.at(-1)!.destroy(); // 하나를 닫으면 다시 열 수 있다
    expect(handler({ url: 'https://example.com/p' }).action).toBe('allow');
  });

  it('탭의 페이지가 스스로 닫으면(window.close()) 그 탭을 닫고 웹 뷰를 앱 창에서 뗀다', () => {
    const { wsId, win, browser } = live();
    const t1 = browser.openTab(wsId, 'https://a.example/');
    const v1 = mock.views.at(-1)!;
    const t2 = browser.openTab(wsId, 'https://b.example/');
    pageClosesItself(v1);
    expect(browser.list(wsId).tabs.map((t) => t.id)).toEqual([t2.id]);
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(v1);
    expect(mock.emit).toHaveBeenLastCalledWith('browser:tabs', expect.objectContaining({ wsId, activeTabId: t2.id }));
    expect(t1.id).not.toBe(t2.id);
  });

  it('웹 페이지가 이미 없는 탭(window.close())도 닫기·잠자기·로그아웃·워크스페이스 삭제가 오류 없이 끝나고, 삭제는 끝까지 정리한다', async () => {
    const { wsId, partition, sessionDir, flags, browser } = live();
    const dead = browser.openTab(wsId, 'https://a.example/');
    const deadView = mock.views.at(-1)!;
    browser.openTab(wsId, 'https://b.example/');
    const liveView = mock.views.at(-1)!;
    // destroyed 알림 없이 웹 페이지만 없어진 경우(알림을 놓쳤거나 늦게 오는 경우)도 견딘다.
    deadView.webContents = undefined;
    await expect(browser.clearSession(wsId)).resolves.toBeUndefined();
    expect(() => browser.sleep(wsId)).not.toThrow();
    expect(browser.list(wsId).tabs).toHaveLength(2); // 잠자기는 탭을 남긴다
    expect(() => browser.closeTab(wsId, dead.id)).not.toThrow();
    // 다시 깨워 연 뒤 페이지가 사라진 탭이 앞에 있어도 삭제가 끝까지 간다.
    browser.show(wsId, { x: 0, y: 0, width: 800, height: 600 });
    const reopened = mock.views.at(-1)!;
    expect(reopened).not.toBe(liveView);
    browser.openTab(wsId, 'https://c.example/');
    const last = mock.views.at(-1)!;
    reopened.webContents = undefined;
    flags.alive = false; // ipc.ts는 워크스페이스 기록을 먼저 지운다
    await expect(browser.dispose(wsId, partition)).resolves.toBeUndefined();
    expect(last.webContents!.destroyed).toBe(true);
    expect(existsSync(sessionDir)).toBe(false);
  });

  it('앱 창이 닫히는 중에 웹 뷰가 사라지면 탭을 지우지 않고 그대로 저장한다(다시 켜면 탭이 돌아온다)', () => {
    const { wsId, workspaces, browser } = live();
    browser.openTab(wsId, 'https://a.example/');
    const v1 = mock.views.at(-1)!;
    browser.openTab(wsId, 'https://b.example/');
    const v2 = mock.views.at(-1)!;
    browser.appClosing();
    pageClosesItself(v1);
    pageClosesItself(v2);
    browser.flush();
    const saved = workspaces.setTabs.mock.calls.at(-1)![0] as Array<{ id: string; tabs: Array<{ url: string }> }>;
    expect(saved.find((e) => e.id === wsId)!.tabs.map((t) => t.url)).toEqual(['https://a.example/', 'https://b.example/']);
  });

  it('잠자기·탭 닫기로 우리가 닫은 웹 뷰는 탭을 지우지 않는다', () => {
    const { wsId, browser } = live();
    const a = browser.openTab(wsId, 'https://a.example/');
    browser.openTab(wsId, 'https://b.example/');
    browser.sleep(wsId);
    expect(mock.views.slice(-2).every((v) => v.webContents!.destroyed)).toBe(true);
    expect(browser.list(wsId).tabs).toHaveLength(2);
    browser.closeTab(wsId, a.id);
    expect(browser.list(wsId).tabs).toHaveLength(1);
  });

  it('다운로드: 워크스페이스 폴더를 만들 수 없으면 오류 없이 넘어가고(Electron 저장 창), 지운 워크스페이스의 다운로드는 취소하고 알리지 않는다', async () => {
    const { userData, wsId, partition, ws, flags, ses, browser } = live();
    browser.openTab(wsId, 'https://a.example/'); // 세션을 연다(will-download 처리기)
    const item = (name: string) =>
      Object.assign(new mock.Emitter(), { getFilename: () => name, setSavePath: vi.fn(), cancel: vi.fn() });
    writeFileSync(join(userData, 'file'), 'x');
    ws.downloadDir = join(userData, 'file', '자료'); // 파일 아래 폴더: 만들 수 없다
    const bad = item('a.txt');
    expect(() => ses.emit('will-download', {}, bad)).not.toThrow();
    expect(bad.setSavePath).not.toHaveBeenCalled();
    ws.downloadDir = join(userData, 'dl');
    const late = item('b.txt');
    ses.emit('will-download', {}, late);
    const running = item('c.txt');
    ses.emit('will-download', {}, running);
    expect(late.setSavePath).toHaveBeenCalledWith(join(userData, 'dl', 'b.txt'));
    flags.alive = false; // 워크스페이스 기록을 지웠다(ipc.ts) → 이제 끝난 다운로드는 알리지 않는다
    late.emit('done', {}, 'completed');
    await browser.dispose(wsId, partition);
    expect(running.cancel).toHaveBeenCalledTimes(1);
    expect(mock.emit).not.toHaveBeenCalledWith('download:done', expect.anything());
    expect(browser.recentDownloads(wsId)).toEqual([]);
  });

  it('Windows: Edge를 띄우지 못하면(보안 프로그램이 막는 등) 오류로 알리고, 띄우면 끝난다', async () => {
    const { userData, wsId, browser } = live();
    const pf = join(userData, 'pf');
    mkdirSync(join(pf, 'Microsoft', 'Edge', 'Application'), { recursive: true });
    writeFileSync(join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), '');
    const realPlatform = process.platform;
    const realPf = process.env['ProgramFiles(x86)'];
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env['ProgramFiles(x86)'] = pf;
    try {
      const child = (ev: string, arg?: unknown) => {
        const c = Object.assign(new mock.Emitter(), { unref: vi.fn() });
        setTimeout(() => c.emit(ev, arg), 0);
        return c;
      };
      mock.spawn.mockImplementationOnce(() => child('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' })));
      await expect(browser.openExternal(wsId, join(userData, 'profiles'), 'https://example.com/')).rejects.toThrow('Microsoft Edge를 열지 못했어요(EACCES).');
      mock.spawn.mockImplementationOnce(() => child('spawn'));
      await expect(browser.openExternal(wsId, join(userData, 'profiles'), 'https://example.com/')).resolves.toBeUndefined();
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform });
      if (realPf === undefined) delete process.env['ProgramFiles(x86)'];
      else process.env['ProgramFiles(x86)'] = realPf;
    }
  });
});
