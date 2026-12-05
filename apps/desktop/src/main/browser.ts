/**
 * BrowserManager(#26, FR-02·05): 워크스페이스별 내장 브라우저.
 * - 워크스페이스마다 세션 파티션(persist:ws_<id>)이 따로라 쿠키·로그인이 섞이지 않는다.
 * - 웹 뷰에는 preload를 넣지 않는다 → 웹 페이지는 window.cadora에 접근할 수 없다.
 * - 다운로드는 그 워크스페이스의 다운로드 폴더로 보낸다(같은 이름이면 번호를 붙인다).
 * - 권한 요청(카메라·위치·알림 등)은 기본 거부한다.
 * - 페이지를 열지 못하면(없는 주소·꺼진 서버·인증서 오류) 웹 뷰를 숨기고, 그 자리에 화면이 안내를 그린다(TabInfo.error).
 *   웹 뷰는 HTML 위에 그려지므로 숨겨야 안내가 보인다. 다른 페이지가 열리면 안내를 지운다.
 * - 팝업 창은 앱 창 가운데에 두고, 열린 팝업 수만큼 비켜 띄운다(전에는 같은 자리에 정확히 겹쳐 떴다).
 */
import { BrowserWindow, WebContentsView, app, screen, session, shell, type Session, type WebContents } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { DownloadDone, Rect, TabInfo } from '../shared/bridge';
import { launchEnv } from './apps';
import { loadErrorMessage, popupBounds } from './browser-ui';
import { browserShortcut, nextZoom, type ZoomDir } from './browser-keys';
import { DownloadPaths, sanitizeFileName } from './download-path';
import { emit } from './events';
import { readJson, writeJsonAtomic } from './store';
import { isExternalHttpUrl, normalizeUrlInput } from './security';
import { newId, type StoredTab, type WorkspaceManager } from './workspaces';

interface Tab {
  id: string;
  url: string;
  title: string;
  view: WebContentsView | null;
  /** 이 탭이 열지 못한 페이지(Chromium 오류 번호·이름·주소). 다른 페이지가 열리면 null. */
  error: { code: number; name: string; url: string } | null;
}

interface WsBrowser {
  tabs: Tab[];
  activeTabId: string | null;
}

/** 웹 페이지에 허용하는 권한. 나머지(카메라·마이크·위치·알림·MIDI 등)는 거부한다. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);
/** 워크스페이스마다 동시에 열 수 있는 팝업 창(로그인 창 등). 넘으면 더 열지 않는다(창이 끝없이 뜨는 페이지 대비). */
export const MAX_POPUPS_PER_WORKSPACE = 5;

const WS_ID = /^ws_[a-f0-9]{12}$/;

/** 탭 제목용 호스트 이름(열지 못한 페이지). 주소가 이상하면 빈 문자열. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}
/** 지우지 못한(앱이 켜져 있는 동안 잠겨 있던) 세션·프로필 폴더의 워크스페이스 ID 목록. 다음 앱 시작 때 지운다. */
export const BROWSER_CLEANUP_FILE = 'browser-cleanup.json';

/**
 * 앱 시작 때: 지난번에 워크스페이스를 지우면서 다 지우지 못한 세션 폴더(Partitions/<ID>)와 Edge 프로필 폴더를 지운다.
 * 지울 때 기록해 둔 ID만 지우고, 같은 ID의 워크스페이스가 있으면 건드리지 않는다. 그 세션을 아직 아무도 열지 않았을 때 부른다.
 */
export async function removeLeftoverBrowserData(userData: string, profileRoot: string, isLive: (wsId: string) => boolean): Promise<void> {
  const file = join(userData, BROWSER_CLEANUP_FILE);
  const ids = readJson<unknown>(file, []);
  if (!Array.isArray(ids) || !ids.length) return;
  const left: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !WS_ID.test(id) || isLive(id)) continue;
    for (const dir of [join(userData, 'Partitions', id), join(profileRoot, id)]) await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
    if (existsSync(join(userData, 'Partitions', id)) || existsSync(join(profileRoot, id))) left.push(id);
  }
  try {
    writeJsonAtomic(file, left);
  } catch {
    /* 다음 시작 때 다시 시도한다 */
  }
}


export class BrowserManager {
  private readonly ws = new Map<string, WsBrowser>();
  private readonly configured = new WeakSet<Session>();
  /** 이번 실행에서 연 세션(파티션 이름). 연 적 없는 세션은 지울 때 새로 만들지 않는다(dispose). */
  private readonly openedPartitions = new Set<string>();
  private readonly downloads = new Map<string, DownloadDone[]>();
  private readonly downloadPaths = new DownloadPaths();
  private shown: { wsId: string; bounds: Rect } | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  /** 워크스페이스별로 열려 있는 팝업 창(팝업이 또 연 창 포함). */
  private readonly popups = new Map<string, Set<BrowserWindow>>();

  constructor(
    private readonly win: BrowserWindow,
    private readonly workspaces: WorkspaceManager,
    /** 지우지 못한 폴더를 기록할 파일(removeLeftoverBrowserData). 없으면 기록하지 않는다. */
    private readonly cleanupFile: string | null = null,
  ) {}

  private state(wsId: string): WsBrowser {
    let s = this.ws.get(wsId);
    if (!s) {
      const w = this.workspaces.get(wsId);
      s = { tabs: w.tabs.map((t) => ({ ...t, view: null, error: null })), activeTabId: w.activeTabId };
      if (s.activeTabId && !s.tabs.some((t) => t.id === s!.activeTabId)) s.activeTabId = s.tabs[0]?.id ?? null;
      this.ws.set(wsId, s);
    }
    return s;
  }

  private sessionFor(wsId: string): Session {
    const w = this.workspaces.get(wsId);
    this.openedPartitions.add(w.partition);
    const ses = session.fromPartition(w.partition);
    if (this.configured.has(ses)) return ses;
    this.configured.add(ses);
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    ses.on('will-download', (_event, item) => {
      const cur = this.workspaces.has(wsId) ? this.workspaces.get(wsId) : null;
      if (!cur) return item.cancel();
      mkdirSync(cur.downloadDir, { recursive: true });
      const target = this.downloadPaths.reserve(cur.downloadDir, sanitizeFileName(item.getFilename()));
      item.setSavePath(target);
      item.once('done', (_e, state) => {
        this.downloadPaths.release(target); // 성공·취소·실패 모두 이름 잡아 둔 것을 푼다
        if (state !== 'completed') return;
        const d: DownloadDone = { wsId, fileName: basename(target), savedTo: target, at: new Date().toISOString() };
        const list = this.downloads.get(wsId) ?? [];
        list.push(d);
        this.downloads.set(wsId, list.slice(-20));
        emit('download:done', d);
      });
    });
    return ses;
  }

  private info(t: Tab): TabInfo {
    const wc = t.view?.webContents;
    const live = wc && !wc.isDestroyed();
    // 오류 화면의 내부 주소(chrome-error://) 대신 열려던 주소를 보여 주고 저장한다(앱을 다시 켜면 그 주소를 다시 연다).
    const current = live ? wc.getURL() : '';
    const url = t.error?.url || (current.startsWith('chrome-error:') ? '' : current) || t.url;
    return {
      id: t.id,
      title: (t.error ? hostOf(t.error.url) : '') || (live ? wc.getTitle() : '') || t.title || t.url,
      url,
      loading: live ? wc.isLoading() : false,
      canGoBack: live ? wc.navigationHistory.canGoBack() : false,
      canGoForward: live ? wc.navigationHistory.canGoForward() : false,
      zoom: live ? Math.round(wc.getZoomFactor() * 100) / 100 : 1,
      error: t.error ? { code: t.error.code, name: t.error.name, message: loadErrorMessage(t.error.code) } : null,
    };
  }

  private publish(wsId: string): void {
    const s = this.ws.get(wsId);
    if (!s) return; // 지운 워크스페이스의 웹 뷰가 늦게 보낸 이벤트
    const tabs = s.tabs.map((t) => {
      const i = this.info(t);
      // 마지막으로 본 주소·제목을 기억해 둔다(앱을 닫을 때 웹 뷰가 먼저 사라져도 탭 주소를 잃지 않게).
      t.url = i.url;
      t.title = i.title;
      return i;
    });
    emit('browser:tabs', { wsId, tabs, activeTabId: s.activeTabId });
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => this.persistAll(), 500);
  }

  /** 모든 워크스페이스의 탭을 파일에 한 번에 저장한다. 쓰지 못해도(권한·디스크) 앱은 계속 쓴다. */
  private persistAll(): void {
    this.persistTimer = null;
    try {
      const entries = [...this.ws].map(([id, s]) => ({
        id,
        tabs: s.tabs.map((t): StoredTab => {
          const i = this.info(t);
          return { id: t.id, url: i.url, title: i.title };
        }),
        activeTabId: s.activeTabId,
      }));
      this.workspaces.setTabs(entries);
    } catch {
      /* 다음 탭 변화 때 다시 저장한다 */
    }
  }

  /** 팝업 창 옵션: 앱 창에 딸린 창으로 열어(앱을 닫으면 같이 닫힘) 같은 워크스페이스 세션을 쓴다. 너무 많으면 막는다. */
  private popupHandler(wsId: string, partition: string): (d: { url: string }) => Electron.WindowOpenHandlerResponse {
    return ({ url }) => {
      if (!(isExternalHttpUrl(url) || url === 'about:blank')) return { action: 'deny' };
      const open = this.popups.get(wsId)?.size ?? 0;
      if (open >= MAX_POPUPS_PER_WORKSPACE || this.win.isDestroyed()) return { action: 'deny' };
      const parent = this.win.getBounds();
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: this.win,
          ...popupBounds(parent, screen.getDisplayMatching(parent).workArea, open),
          autoHideMenuBar: true,
          webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    };
  }

  /** 로그인 팝업에도 같은 제한을 건다: 웹 주소로만 이동하고, 팝업이 또 여는 창도 같은 규칙을 따른다. */
  private guardPopup(wsId: string, partition: string, child: BrowserWindow): void {
    let set = this.popups.get(wsId);
    if (!set) this.popups.set(wsId, (set = new Set()));
    set.add(child);
    child.once('closed', () => {
      set.delete(child);
      if (!set.size && this.popups.get(wsId) === set) this.popups.delete(wsId);
    });
    const cwc = child.webContents;
    cwc.on('will-navigate', (event) => {
      if (!isExternalHttpUrl(event.url)) event.preventDefault();
    });
    cwc.on('will-attach-webview', (event) => event.preventDefault());
    cwc.setWindowOpenHandler(this.popupHandler(wsId, partition));
    cwc.on('did-create-window', (c) => this.guardPopup(wsId, partition, c));
  }

  private closePopups(wsId?: string): void {
    const sets = wsId ? [this.popups.get(wsId)] : [...this.popups.values()];
    for (const set of sets) for (const w of [...(set ?? [])]) if (!w.isDestroyed()) w.destroy();
    if (wsId) this.popups.delete(wsId);
    else this.popups.clear();
  }

  private createView(wsId: string, tab: Tab): WebContentsView {
    const w = this.workspaces.get(wsId);
    this.sessionFor(wsId);
    const view = new WebContentsView({
      webPreferences: {
        partition: w.partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        // preload 없음: 웹 페이지에 window.cadora를 열지 않는다.
      },
    });
    const wc = view.webContents;
    // 로그인 팝업은 opener 관계가 필요해서, 같은 세션의 팝업 창으로 연다(웹 프로토콜만).
    wc.setWindowOpenHandler(this.popupHandler(wsId, w.partition));
    wc.on('will-navigate', (event) => {
      if (!isExternalHttpUrl(event.url)) event.preventDefault();
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
    wc.on('did-create-window', (child) => this.guardPopup(wsId, w.partition, child));
    // 웹페이지 안에 키보드 초점이 있어도 Cadora 단축키(F11 웹페이지만 보기, Ctrl +/−/0 확대, F5 새로고침)가 듣게 한다.
    // Cadora가 쓰는 키만 가로채고 나머지(Esc 등)는 웹페이지로 보낸다.
    wc.on('before-input-event', (event, input) => {
      const action = browserShortcut(input, 'page');
      if (!action) return;
      event.preventDefault();
      if (action === 'toggle-focus') emit('browser:shortcut', { action });
      else if (action === 'reload') wc.reload();
      else this.applyZoom(wsId, wc, action === 'zoom-in' ? 'in' : action === 'zoom-out' ? 'out' : 'reset');
    });
    // Ctrl + 마우스 휠: Electron은 요청만 알려 주므로 직접 확대한다.
    wc.on('zoom-changed', (_event, dir) => this.applyZoom(wsId, wc, dir === 'in' ? 'in' : 'out'));
    const update = () => this.publish(wsId);
    // 페이지를 열지 못함: 웹 뷰를 숨기고 안내를 보여 준다. -3(ERR_ABORTED)은 다른 주소로 바뀌었거나
    // 다운로드로 넘어간 것이라 오류가 아니다. 프레임 안(광고 등)의 실패는 무시한다.
    wc.on('did-fail-load', (_event, code, name, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      tab.error = { code, name: name || `오류 ${code}`, url: url || tab.url };
      this.layout();
      this.publish(wsId);
    });
    // 다른 페이지(또는 다시 시도한 페이지)가 열리면 안내를 지우고 웹 뷰를 다시 보인다. 오류 화면은 did-navigate가 오지 않는다.
    wc.on('did-navigate', () => {
      if (tab.error) {
        tab.error = null;
        this.layout();
      }
      update();
    });
    wc.on('page-title-updated', update);
    wc.on('did-navigate-in-page', update);
    wc.on('did-start-loading', update);
    wc.on('did-stop-loading', update);
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    void wc.loadURL(tab.url).catch(() => undefined);
    return view;
  }

  private destroyView(tab: Tab): void {
    if (!tab.view) return;
    const info = this.info(tab);
    tab.url = info.url;
    tab.title = info.title;
    tab.error = null; // 다시 열 때(깨우기) 새로 연다
    try {
      this.win.contentView.removeChildView(tab.view);
    } catch {
      /* 창이 이미 닫혔다 */
    }
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    tab.view = null;
  }

  list(wsId: string): { tabs: TabInfo[]; activeTabId: string | null } {
    const s = this.state(wsId);
    return { tabs: s.tabs.map((t) => this.info(t)), activeTabId: s.activeTabId };
  }

  openTab(wsId: string, rawUrl: string): TabInfo {
    const url = normalizeUrlInput(rawUrl);
    if (!isExternalHttpUrl(url)) throw new Error('http·https 주소만 열 수 있어요.');
    const s = this.state(wsId);
    if (s.tabs.length >= 30) throw new Error('탭은 워크스페이스마다 30개까지 열 수 있어요.');
    const tab: Tab = { id: newId('tab'), url, title: url, view: null, error: null };
    s.tabs.push(tab);
    s.activeTabId = tab.id;
    if (this.workspaces.get(wsId).state !== 'sleep') tab.view = this.createView(wsId, tab);
    this.layout();
    this.publish(wsId);
    return this.info(tab);
  }

  selectTab(wsId: string, tabId: string): void {
    const s = this.state(wsId);
    if (!s.tabs.some((t) => t.id === tabId)) throw new Error('탭을 찾을 수 없어요.');
    s.activeTabId = tabId;
    this.layout();
    this.publish(wsId);
  }

  closeTab(wsId: string, tabId: string): void {
    const s = this.state(wsId);
    const i = s.tabs.findIndex((t) => t.id === tabId);
    if (i < 0) return;
    const [tab] = s.tabs.splice(i, 1);
    if (tab) this.destroyView(tab);
    if (s.activeTabId === tabId) s.activeTabId = s.tabs[Math.max(0, i - 1)]?.id ?? null;
    this.layout();
    this.publish(wsId);
  }

  navigate(wsId: string, tabId: string, action: 'back' | 'forward' | 'reload' | { url: string }): void {
    const tab = this.state(wsId).tabs.find((t) => t.id === tabId);
    const wc = tab?.view?.webContents;
    if (!tab || !wc || wc.isDestroyed()) return;
    if (action === 'back') wc.navigationHistory.goBack();
    else if (action === 'forward') wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else {
      const url = normalizeUrlInput(action.url);
      if (!isExternalHttpUrl(url)) throw new Error('http·https 주소만 열 수 있어요.');
      void wc.loadURL(url).catch(() => undefined);
    }
  }

  /** 웹페이지 확대·축소(50%~300%). Chromium 규칙대로 같은 워크스페이스의 같은 사이트 탭에 함께 적용된다. */
  zoom(wsId: string, tabId: string, dir: ZoomDir): number {
    const wc = this.state(wsId).tabs.find((t) => t.id === tabId)?.view?.webContents;
    if (!wc || wc.isDestroyed()) throw new Error('탭을 찾을 수 없어요.');
    return this.applyZoom(wsId, wc, dir);
  }

  /** 앱 화면에 초점이 있을 때의 확대 단축키: 지금 보이는 탭을 확대한다. 보이는 탭이 없으면 false. */
  zoomShown(dir: ZoomDir): boolean {
    const target = this.shown;
    const s = target ? this.ws.get(target.wsId) : undefined;
    const wc = s?.tabs.find((t) => t.id === s.activeTabId)?.view?.webContents;
    if (!target || !wc || wc.isDestroyed()) return false;
    this.applyZoom(target.wsId, wc, dir);
    return true;
  }

  private applyZoom(wsId: string, wc: WebContents, dir: ZoomDir): number {
    const next = nextZoom(wc.getZoomFactor(), dir);
    wc.setZoomFactor(next);
    this.publish(wsId);
    return next;
  }

  /** 화면이 알려 준 영역에 지금 워크스페이스의 활성 탭만 보인다. null이면 모두 숨긴다(모달·다른 화면). */
  show(wsId: string | null, bounds: Rect | null): void {
    this.shown = wsId && bounds ? { wsId, bounds } : null;
    this.layout();
  }

  private layout(): void {
    const target = this.shown;
    for (const [wsId, s] of this.ws) {
      for (const t of s.tabs) {
        const active = !!target && target.wsId === wsId && s.activeTabId === t.id;
        if (active && !t.view && this.workspaces.has(wsId) && this.workspaces.get(wsId).state !== 'sleep') {
          t.view = this.createView(wsId, t);
        }
        if (!t.view) continue;
        // 열지 못한 페이지는 웹 뷰를 숨긴다: 그 자리에 화면이 그린 안내가 보인다.
        const visible = active && !t.error;
        if (visible && target) {
          t.view.setBounds({
            x: Math.round(target.bounds.x),
            y: Math.round(target.bounds.y),
            width: Math.max(0, Math.round(target.bounds.width)),
            height: Math.max(0, Math.round(target.bounds.height)),
          });
        }
        t.view.setVisible(visible);
      }
    }
    if (target && !this.ws.has(target.wsId) && this.workspaces.has(target.wsId)) {
      this.state(target.wsId);
      this.layout();
    }
  }

  /** 잠자기(FR-04): 웹 뷰를 닫아 메모리를 돌려받는다. 탭 주소는 남겨 두고 깨우면 다시 연다. */
  sleep(wsId: string): void {
    const s = this.ws.get(wsId);
    if (!s) return;
    for (const t of s.tabs) this.destroyView(t);
    this.publish(wsId);
  }

  /** 이 워크스페이스의 쿠키·저장소·캐시만 지운다(로그아웃). 다른 워크스페이스는 그대로다. */
  async clearSession(wsId: string): Promise<void> {
    const ses = this.sessionFor(wsId);
    await ses.clearStorageData();
    await ses.clearCache();
    for (const t of this.state(wsId).tabs) t.view?.webContents.reload();
  }

  async openDownloadFolder(wsId: string): Promise<void> {
    const dir = this.workspaces.get(wsId).downloadDir;
    mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  }

  recentDownloads(wsId: string): DownloadDone[] {
    return this.downloads.get(wsId) ?? [];
  }

  /** S1 대안: 워크스페이스 전용 Edge 프로필로 연다(내장 브라우저 로그인이 막히는 서비스용). */
  openExternal(wsId: string, profileRoot: string, url: string): void {
    if (!isExternalHttpUrl(url)) throw new Error('http·https 주소만 열 수 있어요.');
    if (process.platform !== 'win32') {
      void shell.openExternal(url);
      return;
    }
    const candidates = [
      join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    const edge = candidates.find((p) => existsSync(p));
    if (!edge) throw new Error('Microsoft Edge를 찾지 못했어요.');
    const profile = join(profileRoot, wsId);
    mkdirSync(profile, { recursive: true });
    const child = spawn(edge, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', url], {
      detached: true,
      stdio: 'ignore',
      env: launchEnv(),
    });
    child.unref();
  }

  /**
   * 워크스페이스 삭제: 웹 뷰·팝업을 닫고 이 세션의 저장소·캐시를 지운 뒤, 디스크의 세션 폴더와 Edge 프로필 폴더도 지운다.
   * 폴더는 잠겨 있으면(Edge가 아직 켜져 있는 등) 남을 수 있다. 워크스페이스 ID는 다시 쓰지 않으므로 남아도 섞이지 않는다.
   * 지우기는 다시 시도하지 않는다. Electron은 세션을 앱이 끝날 때까지 열어 두어서 세션 폴더의 쿠키·저장소 파일은 늘 잠겨 있고,
   * Windows에서 rm(maxRetries)은 잠긴 파일 하나에도 약 4초를 기다린 뒤 실패했다(0.4.3까지 워크스페이스 삭제가 약 5초 걸린 원인).
   * 남은 폴더는 기록해 두었다가 다음 앱 시작 때 지운다(removeLeftoverBrowserData).
   * 이번 실행에서 연 적 없는 세션은 새로 만들지 않고 폴더만 지운다. 지우려고 만들기만 해도 Electron이 세션을 놓지 않아
   * 워크스페이스마다 메모리가 약 1MB 남고(main·네트워크 프로세스) 세션 폴더도 잠겨 다음 시작 때까지 남았다.
   * 열지 않은 세션의 폴더는 잠겨 있지 않아 쿠키·저장소 파일까지 폴더째 바로 지워진다.
   */
  async dispose(wsId: string, partition: string, profileRoot?: string): Promise<void> {
    const s = this.ws.get(wsId);
    if (s) for (const t of s.tabs) this.destroyView(t);
    this.ws.delete(wsId);
    this.downloads.delete(wsId);
    this.closePopups(wsId);
    if (this.shown?.wsId === wsId) this.shown = null;
    let sessionDir: string | null = null;
    if (this.openedPartitions.has(partition)) {
      const ses = session.fromPartition(partition);
      await ses.clearStorageData().catch(() => undefined);
      await ses.clearCache().catch(() => undefined);
      sessionDir = ses.storagePath;
      this.openedPartitions.delete(partition);
    } else if (partition === `persist:${wsId}`) {
      sessionDir = join(app.getPath('sessionData'), 'Partitions', wsId);
    }
    // 지우는 폴더는 모양을 확인한다: <데이터 폴더>/Partitions/<워크스페이스 ID>, <프로필 폴더>/<워크스페이스 ID>.
    // (저장 파일이 손상돼 파티션 이름이 이상해도 다른 폴더를 지우지 않게)
    const dirs: string[] = [];
    if (sessionDir && basename(dirname(sessionDir)).toLowerCase() === 'partitions' && basename(sessionDir).toLowerCase() === wsId.toLowerCase()) dirs.push(sessionDir);
    if (profileRoot && /^ws_[a-z0-9]+$/i.test(wsId)) dirs.push(join(profileRoot, wsId));
    for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 0 }).catch(() => undefined);
    // 세션이 열려 있는 동안에는 쿠키·저장소 파일이 잠겨 일부가 남는다. 다음 앱 시작 때 마저 지운다.
    if (this.cleanupFile && dirs.some((d) => existsSync(d)) && WS_ID.test(wsId)) {
      try {
        const ids = readJson<unknown>(this.cleanupFile, []);
        const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
        if (!list.includes(wsId)) writeJsonAtomic(this.cleanupFile, [...list, wsId]);
      } catch {
        /* 기록하지 못해도 삭제는 끝난 것으로 본다 */
      }
    }
  }

  /** 앱을 닫을 때: 저장을 마치고 팝업 창을 닫는다(앱 창이 닫혀도 팝업 때문에 앱이 남지 않게). */
  flush(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistAll();
    this.closePopups();
  }
}
