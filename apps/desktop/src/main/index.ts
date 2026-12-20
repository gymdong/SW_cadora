import { app, BrowserWindow, Menu, net, Notification, session, shell } from 'electron';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentManager, fileRunStore } from './agents';
import { AppLauncher } from './apps';
import { AuthService } from './auth';
import { AuthBackend } from './auth-backend';
import { authStore } from './auth-store';
import { TeamService } from './team';
import { BROWSER_CLEANUP_FILE, BrowserManager, removeLeftoverBrowserData } from './browser';
import { browserShortcut } from './browser-keys';
import { guardExeLookup } from './env';
import { emit, setEventTarget } from './events';
import { HerdrRuntime } from './herdr';
import { HookReceiver } from './hooks';
import { registerIpc } from './ipc';
import { isAllowedAppNavigation, isAppSenderUrl, isExternalHttpUrl } from './security';
import { fixPathFromLoginShell } from './shell-path';
import { TerminalManager } from './terminals';
import { ProjectWatcher } from './watcher';
import { WorkspaceManager } from './workspaces';
import { TeamLive, fileRunLedger } from './team-live';
import { readBranch } from './watcher';
import { RepoCloner } from './team-setup';
import { CalendarStore } from './calendar';

// Windows: 앱이 띄우는 프로그램(where.exe·taskkill 등)을 현재 폴더에서 먼저 찾지 않게 한다(실행 파일 바꿔치기 방지).
// 무엇이든 띄우기 전에 정한다. 에이전트 환경에는 agents.ts가 따로 넣는다.
guardExeLookup();

// 모든 renderer(앱 화면, 워크스페이스 브라우저 뷰 포함)를 샌드박스로 띄운다. app ready 전에 불러야 한다.
app.enableSandbox();

// 테스트·시연용: 데이터 폴더를 따로 지정하면 한 PC에서 "기기 두 대"처럼 따로 띄울 수 있다(절대경로만).
const userDataOverride = process.env['CADORA_USER_DATA_DIR'];
if (userDataOverride && isAbsolute(userDataOverride)) app.setPath('userData', userDataOverride);

// 같은 데이터 폴더로 두 번 켜지 않는다(워크스페이스 JSON·로그인 정보를 두 프로세스가 동시에 쓰지 않게). 두 번째 실행은 기존 창을 앞으로 가져온다.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

// 빌드 때 넣는 값(electron.vite.config.ts). 팀 서버 주소가 없으면 앱 안 임시 서버를 쓴다(auth-backend.ts).
declare const __CADORA_BUILD_SERVER_URL__: string;
declare const __CADORA_BUILD_GITHUB_CLIENT_ID__: string;

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const rendererFileUrl = pathToFileURL(join(__dirname, '../renderer/index.html')).href;

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'Cadora',
    backgroundColor: '#0d1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // 창이 가려져 있어도(브라우저에서 GitHub 승인 중) 로그인·에이전트 상태를 바로 반영한다.
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // 새 창은 만들지 않는다. http·https 링크만 기본 브라우저로 넘긴다.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // 앱 화면 창은 다른 페이지로 이동하지 않는다(개발 서버 새로고침만 허용).
  win.webContents.on('will-navigate', (event) => {
    if (isAllowedAppNavigation(event.url, devServerUrl)) return;
    event.preventDefault();
    if (isExternalHttpUrl(event.url)) void shell.openExternal(event.url);
  });

  return win;
}

/**
 * 함께 배포한 Herdr 폴더. 설치판은 resources/herdr, 개발 중에는 resources/herdr/<os>-<arch>(scripts/fetch-herdr.mjs).
 * 시험용으로 CADORA_HERDR_DIR(절대경로)로 바꿀 수 있다.
 */
function herdrBundleDir(): string | null {
  const override = process.env['CADORA_HERDR_DIR'];
  if (override) return isAbsolute(override) ? override : null;
  if (app.isPackaged) return join(process.resourcesPath, 'herdr');
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform;
  return join(app.getAppPath(), 'resources', 'herdr', `${os}-${process.arch}`);
}

/** IPC를 모두 등록한 뒤에 화면을 불러온다(먼저 불러오면 첫 호출이 "No handler registered"로 실패한다). */
function loadApp(win: BrowserWindow): void {
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

// 어떤 화면도 <webview>를 붙이지 못하게 한다.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

// 웹 페이지가 TLS 클라이언트 인증서를 요청해도 보내지 않는다. Electron은 막지 않으면 묻지 않고 인증서 저장소의 첫 인증서를 보낸다
// (학교·회사 PC의 사용자 인증서가 아무 사이트에나 가서 신원이 드러날 수 있다). 인증서가 필요한 서비스는 워크스페이스 Edge로 연다.
app.on('select-client-certificate', (event, _contents, _url, _list, callback) => {
  event.preventDefault();
  callback();
});

let cleanup: (() => Promise<void>) | null = null;
let quitting = false;

// Windows 알림(토스트)은 설치 프로그램이 만든 바로 가기와 같은 앱 ID여야 보인다(electron-builder appId).
if (process.platform === 'win32') app.setAppUserModelId('io.github.gymdong.cadora');

void app.whenReady().then(async () => {
  // macOS: Finder로 켠 앱은 최소 PATH만 받아 claude·node를 못 찾는다. 로그인 셸의 PATH만 읽어 보충한다(shell-path.ts).
  // 창은 기다리지 않고 띄운다. 에이전트(claude) 찾기만 PATH를 읽은 뒤에 하고, 런타임 정보·에이전트 실행은 그것을 기다린다.
  const pathReady = fixPathFromLoginShell().catch(() => false);
  // 앱 화면(기본 세션)은 카메라·위치·알림 같은 권한이 필요 없다. 터미널 복사용 클립보드 쓰기만 허용한다.
  const APP_PERMISSIONS = new Set(['clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(APP_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => APP_PERMISSIONS.has(permission));

  // 배포 빌드에는 기본 메뉴를 두지 않는다: 숨은 메뉴의 단축키로 개발자 도구(Ctrl+Shift+I)를 열거나
  // 앱 화면을 새로고침(Ctrl+R)·확대하지 못하게 한다. 개발 중(npm run dev)에는 기본 메뉴를 그대로 쓴다.
  // macOS는 메뉴가 없으면 Cmd+C·V·Z·A·Q도 동작하지 않는다. 앱·편집·창 메뉴만 둔다(새로고침·개발자 도구가 있는 보기 메뉴는 넣지 않는다).
  if (app.isPackaged) {
    Menu.setApplicationMenu(
      process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null,
    );
  }

  const win = createMainWindow();
  setEventTarget(win.webContents);

  const workspaces = new WorkspaceManager();
  const repoCloner = new RepoCloner();
  cloner = repoCloner;
  const profileRoot = join(app.getPath('userData'), 'browser-profiles');
  // 지난번에 지운 워크스페이스의 세션·프로필 폴더 중 잠겨서 남은 것을 지운다(그 세션은 아직 아무도 열지 않았다).
  void removeLeftoverBrowserData(app.getPath('userData'), profileRoot, (id) => workspaces.has(id));
  const browser = new BrowserManager(win, workspaces, join(app.getPath('userData'), BROWSER_CLEANUP_FILE));
  // 앱 창을 닫을 때 웹 뷰가 먼저 사라진다. 그때는 탭을 지우지 않고 저장한다(BrowserManager.viewGone).
  win.once('close', () => browser.appClosing());
  // 앱 화면에 초점이 있을 때: F11은 웹페이지만 보기, Ctrl +/−/0은 보이는 웹페이지 확대.
  // 앱 화면 자체는 확대하지 않는다(확대하면 화면 좌표와 웹 뷰 자리가 어긋난다).
  win.webContents.on('before-input-event', (event, input) => {
    const action = browserShortcut(input, 'app');
    if (!action || action === 'reload') return;
    event.preventDefault();
    if (action === 'toggle-focus') emit('browser:shortcut', { action });
    else browser.zoomShown(action === 'zoom-in' ? 'in' : action === 'zoom-out' ? 'out' : 'reset');
  });
  const terminals = new TerminalManager();
  const hooks = new HookReceiver();
  await hooks.start();
  const watcher = new ProjectWatcher();
  const relayPath = app.isPackaged ? join(process.resourcesPath, 'hook-relay.cjs') : join(app.getAppPath(), 'resources', 'hook-relay.cjs');
  // 에이전트 런타임: 함께 배포한 Herdr(herdr.ts). 없거나 CADORA_AGENT_RUNTIME=pty면 node-pty로 띄운다.
  const herdrData = join(app.getPath('userData'), 'herdr');
  // Windows: Herdr 서버는 node-pty로 실행한 짧은 launcher(내장 Node)가 띄운다. 오래 도는 서버가 Cadora의 소켓·파일 핸들을
  // 물려받지 않게(바로 띄우면 상속 가능한 핸들이 넘어가 Cadora를 닫아도 그 포트·파일이 풀리지 않는다).
  const launcherPath = app.isPackaged ? join(process.resourcesPath, 'herdr-launch.cjs') : join(app.getAppPath(), 'resources', 'herdr-launch.cjs');
  const herdr = new HerdrRuntime({
    bundledDir: herdrBundleDir(),
    dataDir: herdrData,
    launch:
      process.platform === 'win32'
        ? async (file, args, env, cwd) => {
            const code = await terminals.runHidden({ file: process.execPath, args: [launcherPath, file, ...args], cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } });
            if (code !== 0) throw new Error(`launcher 종료 코드 ${code}`);
          }
        : undefined,
  });
  if (process.env['CADORA_AGENT_RUNTIME'] === 'pty') herdr.error = 'CADORA_AGENT_RUNTIME=pty로 꺼 둠';
  else herdr.init();
  const agents = new AgentManager(
    workspaces,
    terminals,
    hooks,
    relayPath,
    (e) => {
      if (!workspaces.has(e.wsId)) return;
      watcher.fromHook(e.wsId, workspaces.get(e.wsId).localPath, e.runId, e.signal);
    },
    herdr,
    fileRunStore(join(herdrData, 'runs.json')),
  );
  // 지난번에 띄운 Herdr 에이전트를 이어서 보여 준다(Cadora를 닫아도 계속 돈다).
  const restored = agents.restore().catch(() => undefined);
  void pathReady.then(() => agents.detect());
  for (const w of workspaces.all()) void watcher.watch(w.id, w.localPath, w.downloadDir).catch(() => undefined);

  // Cadora 계정: 팀 서버(없으면 앱 안 임시 서버)의 GitHub Device Flow. refresh token은 safeStorage로 암호화해 둔다.
  const backend = new AuthBackend({
    userData: app.getPath('userData'),
    remoteUrl: process.env['CADORA_SERVER_URL'] ?? __CADORA_BUILD_SERVER_URL__,
    envClientId: process.env['CADORA_GITHUB_CLIENT_ID'] ?? '',
    buildClientId: __CADORA_BUILD_GITHUB_CLIENT_ID__,
    fakeGithub: process.env['CADORA_FAKE_GITHUB'],
  });
  await backend.start().catch(() => undefined);
  const store = authStore(join(app.getPath('userData'), 'auth.json'));
  let live: TeamLive | null = null;
  const auth = new AuthService({
    server: () => backend.server(),
    loadRefreshToken: () => store.load(),
    saveRefreshToken: (token) => store.save(token),
    openExternal: (url) => shell.openExternal(url),
    onStatus: (status, message) => {
      emit('team:authChanged', message ? { status, message } : { status });
      live?.authChanged();
    },
    // Chromium 네트워크: 시스템 프록시·Windows 인증서 저장소를 따른다(Node fetch는 둘 다 모른다).
    fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
  });
  void auth.init();

  // 팀 실시간(API.md §2): 팀원 접속 상태 · 실행 · 활동 · 충돌 알림. 팀 워크스페이스와 연결된 이 PC 워크스페이스의
  // 에이전트 실행 상태와 파일 변경 메타데이터만 보낸다(team-live 머리말 참고).
  const teamLive = new TeamLive({
    auth: {
      get session() {
        return auth.session;
      },
      get status() {
        return auth.status;
      },
      get userId() {
        return auth.userId;
      },
      socketToken: (stale) => auth.socketToken(stale),
      api: (method, path, body) => auth.api(method, path, body),
    },
    enabled: () => backend.server().state === 'remote',
    teams: async () => (await auth.me().catch(() => null))?.workspaces ?? [],
    teamOfWorkspace: (wsId) => (workspaces.has(wsId) ? (workspaces.get(wsId).team?.id ?? null) : null),
    localRuns: () => agents.all().map((r) => ({ runId: r.runId, wsId: r.wsId, taskTitle: r.taskTitle, status: r.status, observe: r.observe, termId: r.termId })),
    localReady: () => restored,
    branchOf: (wsId) => (workspaces.has(wsId) ? readBranch(workspaces.get(wsId).localPath) : '-'),
    version: app.getVersion(),
    os: process.platform,
    runLedger: fileRunLedger(join(app.getPath('userData'), 'team-live-runs.json')),
    onState: (snapshot) => emit('team:live', snapshot),
    onAlert: (alert, team, from) => {
      emit('team:alert', { teamId: team.id, teamName: team.name, from, alert });
      // 창을 보고 있지 않을 때만 OS 알림(누르면 활동 화면). 본문은 서버의 정해진 제목 · 팀원 이름 · 상대 경로뿐이다.
      if (win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
      const n = new Notification({ title: `Cadora · ${team.name}`, body: `${from} 님 — ${alert.title}${alert.file ? ` · ${alert.file}` : ''}` });
      n.on('click', () => {
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        emit('team:openActivity', { teamId: team.id });
      });
      n.show();
    },
    log: (msg) => console.warn(msg),
  });
  live = teamLive;
  agents.onChange((r) => teamLive.onLocalRun({ runId: r.runId, wsId: r.wsId, taskTitle: r.taskTitle, status: r.status, observe: r.observe, termId: r.termId }));
  watcher.onChange((c) => teamLive.onLocalFile({ wsId: c.wsId, relativePath: c.relativePath, changeType: c.changeType, source: c.source, branch: c.branch, ...(c.runId ? { runId: c.runId } : {}) }));
  win.on('focus', () => teamLive.setFocus(true));
  win.on('blur', () => teamLive.setFocus(false));
  teamLive.start();

  registerIpc({
    win,
    workspaces,
    browser,
    terminals,
    agents,
    herdr,
    watcher,
    auth,
    backend,
    team: new TeamService(auth, () => backend.server().state === 'remote'),
    cloner: repoCloner,
    calendar: new CalendarStore(join(app.getPath('userData'), 'calendar.json'), (id) => workspaces.has(id)),
    live: teamLive,
    apps: new AppLauncher(),
    profileRoot,
    isAppUrl: (url) => isAppSenderUrl(url, devServerUrl, rendererFileUrl),
  });
  loadApp(win);

  cleanup = async () => {
    // Herdr 서버·에이전트는 끄지 않는다(FR-04). 구독만 끊고 실행 목록을 저장한다. 시작 중인 실행은 (최대 3초) 기다렸다가
    // 저장하는데, 그동안 터미널 정리도 함께 진행한다(전체 제한 5초 안에).
    const agentsDone = agents.dispose().catch(() => undefined); // 기다리는 동안 실패해도 처리되지 않은 거부가 되지 않게
    teamLive.dispose();
    auth.dispose();
    await backend.stop();
    browser.flush();
    await terminals.disposeAll();
    await watcher.disposeAll();
    await hooks.stop();
    await agentsDone;
  };

  win.on('closed', () => {
    setEventTarget(null);
    // 웹페이지가 연 팝업 창이 남아 있으면 앱이 꺼지지 않는다(window-all-closed가 오지 않음). 같이 닫는다.
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy();
  });
});

// 끄기 전에 터미널·에이전트 프로세스 트리를 정리하고 감시·hook 수신을 멈춘다.
let cloner: RepoCloner | null = null;
app.on('before-quit', (event) => {
  cloner?.cancel(); // 받는 중인 저장소가 있으면 git을 끝낸다(남은 폴더는 RepoCloner가 지운다)
  if (quitting || !cleanup) return;
  event.preventDefault();
  quitting = true;
  const done = () => app.exit(0);
  const timer = setTimeout(done, 5000);
  void cleanup()
    .catch(() => undefined)
    .finally(() => {
      clearTimeout(timer);
      done();
    });
});

app.on('window-all-closed', () => {
  app.quit();
});
