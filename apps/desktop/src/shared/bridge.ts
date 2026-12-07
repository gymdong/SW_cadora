/**
 * preload가 renderer에 여는 `window.cadora`의 타입(API.md §3의 부분 집합).
 * renderer는 Node·파일 시스템에 직접 접근하지 않고 이 객체만 쓴다.
 *
 * 로컬 데모 브랜치(demo/local-prototype)용이다. 정식 계약은 packages/protocol의 IPC 계약(#46, 예전 #23)으로 옮긴다.
 * team은 로그인(§1.1)과 팀·멤버·초대(§1.3·§1.5)가 팀 서버에 붙는다. 서버 주소가 없으면 앱 안 임시 서버
 * (src/main/local-auth-server.ts)로 로그인만 되고 팀 기능은 꺼진다. 활동·경고·실시간(§1.7~, §2)은 아직 시뮬레이션이다.
 */

export type WorkspaceType = '과제' | '팀 프로젝트' | '개인 프로젝트' | '기타';
export type WorkspaceState = 'active' | 'background' | 'sleep';

/** 화면에 보내는 워크스페이스. 환경변수 값은 절대 담지 않고 이름과 가린 값만 보낸다. */
export interface LocalWorkspaceView {
  id: string;
  /** team: 팀 서버의 팀(팀 워크스페이스)에 연결한 워크스페이스. 연결 정보는 이 PC에만 있다. */
  kind: 'personal' | 'team';
  name: string;
  type: WorkspaceType;
  state: WorkspaceState;
  /** 이 PC의 폴더(로컬 전용 — 팀 이벤트로 보내지 않는다). */
  localPath: string;
  partition: string;
  downloadDir: string;
  env: Array<{ name: string; masked: string }>;
  team: LocalTeamLink | null;
  createdAt: string;
}

/** 이 PC의 워크스페이스가 연결된 팀(팀 서버의 팀 워크스페이스). 폴더 경로와 함께 이 PC에만 저장한다. */
export interface LocalTeamLink {
  /** 팀 서버의 팀 id */
  id: string;
  /** 이 PC에 적용한 팀 설정 버전(0이면 아직 없음) */
  appliedVersion: number;
  /** 필요한 서비스 체크(서비스 id → 끝냄) */
  services: Record<string, boolean>;
  /** 팀 저장소를 받아(git clone) 만든 폴더인지 */
  cloned: boolean;
}

export interface CreateWorkspaceInput {
  name: string;
  type: WorkspaceType;
  /** 비우면 문서\Cadora\<이름> 아래에 만든다. */
  localPath?: string;
  /** 팀 워크스페이스로 만들 때: 연결할 팀과 적용한 설정 버전 */
  team?: { id: string; appliedVersion: number; cloned?: boolean };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** 웹페이지 확대 비율(1 = 100%). */
  zoom: number;
  /** 페이지를 열지 못했을 때(없는 주소·꺼진 서버·인증서 오류 등): Chromium 오류 번호·이름과 안내 문구. 열리면 null. */
  error: { code: number; name: string; message: string } | null;
}

/** 바로 열 수 있는 외부 앱. 실행 파일 경로·인자는 main이 정하고 화면에는 보내지 않는다. */
export type ExternalApp = 'vscode' | 'discord';

/** stopped: 사용자가 중지해서 끝남, exited: 에이전트 프로세스가 스스로 끝남(API.md agent_run의 stopped·exited). */
export type AgentStatus = 'starting' | 'working' | 'waiting' | 'done' | 'idle' | 'stopped' | 'exited';

export interface AgentRunInfo {
  runId: string;
  wsId: string;
  tool: 'claude';
  taskTitle: string;
  termId: string;
  status: AgentStatus;
  /** 상태를 무엇으로 알았는지: herdr(Herdr 화면 감지) · hook(Claude Code hooks) · process(프로세스 생존만). */
  observe: 'herdr' | 'hooks' | 'process';
  startedAt: string;
  lastActivityAt: string;
}

export type FileCategory = 'db-schema' | 'dependency' | 'infra' | 'test' | 'api' | 'ui' | 'docs' | 'code';

/** 파일 변경 이벤트: 상대경로·분류만 담는다(내용·절대경로 없음, FR-18). */
export interface FileChange {
  wsId: string;
  relativePath: string;
  category: FileCategory;
  label: string;
  shared: boolean;
  branch: string;
  source: 'watcher' | 'hook:PostToolUse';
  /** 생김 · 바뀜 · 지워짐(감시기 이벤트로 판단, hook은 감시기가 먼저 본 것을 따른다) */
  changeType: 'added' | 'modified' | 'deleted';
  runId?: string;
  at: string;
}

export interface DownloadDone {
  wsId: string;
  fileName: string;
  savedTo: string;
  at: string;
}

export interface TerminalInfo {
  termId: string;
  wsId: string;
  title: string;
  kind: 'shell' | 'agent';
  runId?: string;
  alive: boolean;
  /** pty 크기(열·행). 띄운 크기이고 화면이 크기를 바꾸면 따라 바뀐다. 화면은 xterm을 이 크기로 시작한다. */
  cols: number;
  rows: number;
}

export interface RuntimeInfo {
  /** 새 에이전트를 띄우는 런타임 어댑터(#28·API.md §5): herdr(기본) 또는 pty(Herdr를 쓸 수 없을 때 node-pty). */
  agentRuntime: 'herdr' | 'pty';
  /** 함께 배포한 Herdr: 버전, 쓸 수 없으면 그 이유 */
  herdr: { available: boolean; version: string | null; error: string | null };
  /** Claude Code 실행 파일을 찾았는지. */
  claudeAvailable: boolean;
  /** hook relay를 무엇으로 실행하는지(node 또는 Electron의 내장 Node). */
  hookRunner: 'node' | 'electron';
  /** 파일 감시 방식(#19 결과: @parcel/watcher). */
  watcher: '@parcel/watcher';
  /** 비밀값 저장소(safeStorage)를 쓸 수 있는지(Windows는 DPAPI). */
  secretStore: boolean;
  /** 로그인에 쓰는 서버 주소. 팀 서버(CADORA_SERVER_URL·빌드 때 주소)가 없으면 앱 안 임시 서버(127.0.0.1). */
  authServer: string | null;
  /** remote: 팀 서버, local: 앱 안 임시 서버(계정이 이 PC에만 있음), invalid: 주소 설정 오류, needs_client_id: GitHub 연결 설정 필요. */
  authServerState: AuthServerState;
  /** 앱 안 임시 서버를 켜지 못한 이유(unavailable일 때). */
  authServerError: string | null;
  /** Client ID 출처. user일 때만 앱에서 다시 설정할 수 있다. */
  clientIdSource: 'env' | 'build' | 'user' | null;
  /** 이 PC에 설치돼 있어 바로 열 수 있는 외부 앱(설치 경로는 보내지 않는다). */
  apps: Record<ExternalApp, boolean>;
}

export type AuthServerState = 'remote' | 'local' | 'invalid' | 'needs_client_id' | 'unavailable';

/** 로그인 상태(API.md §3 "team:authChanged"). */
export type AuthStatus = 'pending' | 'authenticated' | 'expired' | 'denied' | 'logged_out';
export type Role = 'LEADER' | 'MEMBER' | 'VIEWER';

/** 내 정보(API.md §6.1 Me). 토큰은 담지 않는다. avatarUrl은 GitHub 아바타 주소만 남긴다. */
export interface Me {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  workspaces: Array<{ id: string; name: string; role: Role }>;
  /** 데모 확장: 첫 GitHub 로그인 뒤 가입 마무리(이름 확인·공유 범위 동의)가 남았는지. */
  needsSignup: boolean;
}

/** 팀 종류(API.md §1.3 type). */
export type TeamType = 'DEV_TEAM' | 'ASSIGNMENT' | 'CONTEST' | 'CUSTOM';
/** 초대로 줄 수 있는 역할(§1.5). 팀장(LEADER)은 초대로 주지 않는다. */
export type InviteRole = 'MEMBER' | 'VIEWER';

/** 내가 속한 팀(§1.3 팀 워크스페이스). 이름은 다른 사람이 정한 글이라 화면에서는 글자로만 그린다. */
export interface TeamSummary {
  id: string;
  name: string;
  /** TeamType 중 하나. 서버가 새 종류를 보내면 그대로 온다(화면은 "기타"로 보인다). */
  type: string;
  myRole: Role;
  /** 팀 설정(공유 층) 최신 버전. 0이면 아직 설정이 없다. */
  configVersion: number;
}
export interface TeamMember {
  userId: string;
  displayName: string;
  role: Role;
  isMe: boolean;
  /** 이 팀원이 적용한 팀 설정 버전(0: 아직 없음) */
  appliedVersion: number;
  /** 이 팀원의 준비 단계(§1.6). 아직 보낸 적이 없으면 null */
  onboarding: TeamOnboarding | null;
}

/** 팀원 목록. 보기 전용(VIEWER)은 서버가 목록을 주지 않는다(visible: false). */
export interface TeamMembers {
  visible: boolean;
  members: TeamMember[];
  /** 팀이 지워졌거나 내가 팀에서 빠졌다(서버 404). */
  gone?: boolean;
}

/** 아직 쓰지 않은 초대(팀장만 본다). 코드는 만들 때 한 번만 보여 주고 목록에는 없다. */
export interface TeamPendingInvite {
  id: string;
  role: InviteRole;
  expiresAt: string;
}

/** 방금 만든 초대. code·link는 팀에 들어오는 열쇠라 만든 팀장 화면에만 보이고 어디에도 저장하지 않는다. */
export interface TeamInviteCreated {
  id: string;
  code: string;
  /** cadora://invite/<code> */
  link: string;
  role: InviteRole;
  expiresAt: string;
}

/** 초대 미리보기(§1.5). 받기 전에 어떤 팀인지 보여 준다. */
export interface TeamInvitePreview {
  teamName: string;
  inviterName: string;
  role: InviteRole;
  expiresAt: string;
}

/** 팀 설정(공유 층, §1.4)의 링크 항목. 주소는 http(s)만 받는다. */
export interface TeamLink {
  id: string;
  title: string;
  url: string;
}
export interface TeamServiceLink {
  id: string;
  name: string;
  url: string;
}
/** 팀 실행 스크립트. 팀장이 정한 명령이라 팀원 PC에서는 매번 명령을 보여 주고 확인을 받은 뒤에만 실행한다. */
export interface TeamScript {
  id: string;
  name: string;
  command: string;
  autoStart: boolean;
  requiresApproval: boolean;
  port?: number;
  host?: string;
}
export interface TeamConfig {
  repo: { url: string; baseBranch: string } | null;
  scripts: TeamScript[];
  pinnedTabs: TeamLink[];
  materials: TeamLink[];
  services: TeamServiceLink[];
  /** 팀 AI 규칙 파일(예: CLAUDE.md). 팀원이 내용을 보고 확인해야 폴더에 쓴다. */
  aiRules: { path: string; content: string } | null;
  secrets: Array<{ name: string }>;
  watch: { extraIgnore: string[] };
}
/** 팀 설정 한 버전. 보기 전용(VIEWER)은 저장소·고정 탭·자료·서비스만 받는다(viewerOnly). */
export interface TeamConfigSnapshot {
  version: number;
  config: TeamConfig;
  viewerOnly: boolean;
  authorId: string;
  createdAt: string;
}
export type OnboardingStepId = 'clone' | 'install' | 'secrets' | 'services' | 'server';
export type OnboardingStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
/** 팀원 준비 단계(§1.6). 정해진 값만 보낸다(폴더 경로·명령 출력은 보내지 않는다). */
export interface TeamOnboarding {
  steps: Array<{ id: OnboardingStepId; status: OnboardingStatus }>;
  services: Array<{ id: string; done: boolean }>;
}
/** 캘린더 항목(FR-20). 이 PC에만 저장한다. wsId가 null이면 워크스페이스와 상관없는 내 일정. */
export interface CalendarItem {
  id: string;
  wsId: string | null;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 하루 종일이면 null */
  time: string | null;
  kind: 'deadline' | 'event';
  done: boolean;
  checklist: Array<{ id: string; text: string; done: boolean }>;
  createdAt: string;
}
export interface CalendarInput {
  wsId: string | null;
  title: string;
  date: string;
  time: string | null;
  kind: 'deadline' | 'event';
}
export type CalendarPatch = Partial<Pick<CalendarItem, 'title' | 'date' | 'time' | 'kind' | 'done' | 'wsId'>> & {
  /** 체크리스트: 추가(text), 체크(id, done), 지우기(id, remove) */
  checklist?: { add: string } | { id: string; done: boolean } | { id: string; remove: true };
};

/** 로그인 시작 결과. 화면에는 사용자가 입력할 코드와 GitHub 주소만 준다(deviceCode는 main에만 있다). */
export interface LoginStart {
  userCode: string;
  verificationUri: string;
  expiresAt: string;
}


// ── 팀 실시간(API.md §2): main의 team-live가 만들어 앱 화면에 보낸다 ──
export type LiveConn = 'off' | 'connecting' | 'live' | 'retrying' | 'no_teams';
export type LivePresence = 'active' | 'background' | 'sleep' | 'elsewhere' | 'offline' | 'online';
export type LiveRole = 'LEADER' | 'MEMBER' | 'VIEWER';
export interface LiveMember {
  userId: string;
  displayName: string;
  role: LiveRole;
  presence: LivePresence;
}
export interface LiveRun {
  id: string;
  userId: string;
  tool: string;
  taskTitle: string | null;
  branch: string;
  runStatus: 'running' | 'stopped' | 'exited' | 'error';
  agentStatus: string | null;
  observe: string;
  startedAt: string | null;
  lastAt: string;
  files: Array<{ path: string; category: string; changeType: string; at: string }>;
  /** 내 실행이면 이 PC의 실행 · 워크스페이스(터미널 열기에 쓴다) */
  local?: { runId: string; wsId: string } | null;
}
export interface LiveAlert {
  id: string;
  type: 'db' | 'dep' | 'env' | 'sim';
  severity: 'high' | 'medium' | 'info';
  title: string;
  rule: string;
  fromUserId: string;
  file: string | null;
  branch: string | null;
  myRunId: string | null;
  otherRunId: string | null;
  actions: string[];
  status: 'new' | 'dismissed' | 'notified' | 'handled';
  createdAt: string;
  feedback: boolean | null;
}
export interface LiveFeedItem {
  seq: string;
  event: Record<string, unknown>;
}
export interface LiveSimilar {
  a: string;
  b: string;
  reason: string;
}
export interface LiveTeamState {
  id: string;
  name: string;
  role: LiveRole;
  sub: 'pending' | 'subscribed' | 'forbidden' | 'not_found';
  members: LiveMember[];
  runs: LiveRun[];
  feed: LiveFeedItem[];
  alerts: LiveAlert[];
  similar: LiveSimilar[];
  shareTaskTitle: boolean | null;
  configVersion: number | null;
}
export interface LiveSnapshot {
  conn: LiveConn;
  me: string | null;
  teams: LiveTeamState[];
}
export interface LiveAlertNotice {
  teamId: string;
  teamName: string;
  from: string;
  alert: LiveAlert;
}

export interface CadoraEvents {
  'team:authChanged': { status: AuthStatus; message?: string };
  'workspace:changed': LocalWorkspaceView[];
  'browser:tabs': { wsId: string; tabs: TabInfo[]; activeTabId: string | null };
  'download:done': DownloadDone;
  'terminal:data': { termId: string; data: string };
  'terminal:list': { wsId: string; terminals: TerminalInfo[] };
  'agent:status': AgentRunInfo;
  'file:changed': FileChange;
  /** 웹페이지 안에 초점이 있을 때 누른 Cadora 단축키(F11: 웹페이지만 보기). */
  'browser:shortcut': { action: 'toggle-focus' };
  /** 팀 실시간 상태(접속 · 실행 · 활동 · 알림) */
  'team:live': LiveSnapshot;
  /** 새로 온 충돌 알림(실시간으로 받은 것만) */
  'team:alert': LiveAlertNotice;
  /** OS 알림을 눌렀을 때: 활동 화면을 연다 */
  'team:openActivity': { teamId: string };
}

export type CadoraEventName = keyof CadoraEvents;

export interface CadoraBridge {
  /** 'win32' | 'darwin' | 'linux' — 운영체제별 화면 처리에 쓴다. */
  readonly platform: string;
  /** @cadora/protocol의 PROTOCOL_VERSION. */
  readonly protocolVersion: number;
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };

  readonly runtime: { info(): Promise<RuntimeInfo> };

  readonly workspace: {
    list(): Promise<LocalWorkspaceView[]>;
    create(input: CreateWorkspaceInput): Promise<LocalWorkspaceView>;
    rename(id: string, name: string): Promise<LocalWorkspaceView>;
    remove(id: string): Promise<void>;
    activate(id: string): Promise<void>;
    setState(id: string, state: 'background' | 'sleep'): Promise<void>;
    setEnv(id: string, name: string, value: string): Promise<LocalWorkspaceView>;
    removeEnv(id: string, name: string): Promise<LocalWorkspaceView>;
    openFolder(id: string): Promise<void>;
    pickFolder(): Promise<string | null>;
    /** 팀(팀 서버의 팀 워크스페이스)에 연결하거나(link) 연결을 끊는다(null). 한 팀은 이 PC의 워크스페이스 하나에만 연결한다. */
    linkTeam(id: string, link: { teamId: string; appliedVersion: number } | null): Promise<LocalWorkspaceView>;
    /** 적용한 팀 설정 버전·필요한 서비스 체크를 이 PC에 저장한다. */
    setTeamProgress(id: string, patch: { appliedVersion?: number; serviceId?: string; done?: boolean }): Promise<LocalWorkspaceView>;
  };

  readonly browser: {
    openTab(wsId: string, url: string): Promise<TabInfo>;
    closeTab(wsId: string, tabId: string): Promise<void>;
    selectTab(wsId: string, tabId: string): Promise<void>;
    listTabs(wsId: string): Promise<{ tabs: TabInfo[]; activeTabId: string | null }>;
    navigate(wsId: string, tabId: string, action: 'back' | 'forward' | 'reload' | { url: string }): Promise<void>;
    /** 보이는 영역에 탭을 배치한다. bounds가 null이면 모든 웹 뷰를 숨긴다. */
    showView(wsId: string | null, bounds: Rect | null): void;
    clearSession(wsId: string): Promise<void>;
    openDownloadFolder(wsId: string): Promise<void>;
    recentDownloads(wsId: string): Promise<DownloadDone[]>;
    /** S1 대안: 워크스페이스 전용 Edge 프로필로 연다(내장 브라우저 로그인이 막히는 서비스용). */
    openExternal(wsId: string, url: string): Promise<void>;
    /** 웹페이지 확대·축소. 바뀐 비율을 돌려준다. */
    zoom(wsId: string, tabId: string, dir: 'in' | 'out' | 'reset'): Promise<number>;
  };

  /** 외부 앱 바로 열기. VS Code는 워크스페이스 폴더를 연다(wsId가 null이면 폴더 없이). */
  readonly apps: {
    /** 설치돼 있으면 실행하고 opened: true, 없으면 opened: false. */
    open(app: ExternalApp, wsId: string | null): Promise<{ opened: boolean }>;
    /** 설치 안 됨: 공식 다운로드 페이지를 기본 브라우저로 연다. */
    openDownloadPage(app: ExternalApp): Promise<void>;
  };

  readonly terminal: {
    open(wsId: string): Promise<TerminalInfo>;
    list(wsId: string): Promise<TerminalInfo[]>;
    write(termId: string, data: string): void;
    resize(termId: string, cols: number, rows: number): void;
    /** 터미널 자리 크기(열·행). 다음에 여는 터미널이 이 크기로 뜬다. 터미널을 열기 전에 기다린다. */
    setSize(cols: number, rows: number): Promise<void>;
    close(termId: string): Promise<void>;
    /** 화면을 다시 그릴 때 지난 출력을 받는다(최근 일부만 보관). */
    backlog(termId: string): Promise<string>;
  };

  readonly agents: {
    start(wsId: string, input: { tool: 'claude'; taskTitle: string }): Promise<AgentRunInfo>;
    stop(runId: string): Promise<void>;
    list(wsId: string): Promise<AgentRunInfo[]>;
    /** Herdr로 실행한 에이전트의 화면(Herdr)을 터미널 탭으로 연다. 닫아도 에이전트는 계속 돈다. */
    view(runId: string): Promise<{ termId: string }>;
  };

  readonly files: {
    recent(wsId: string): Promise<FileChange[]>;
  };

  /** Cadora 계정(API.md §3 team 중 로그인 부분). 토큰·기기 코드는 main에만 있고 화면으로 오지 않는다. */
  readonly team: {
    /** GitHub Device Flow를 시작한다. 승인 결과는 "team:authChanged"로 온다. */
    login(): Promise<LoginStart>;
    cancelLogin(): Promise<void>;
    /** 진행 중인 로그인의 GitHub 페이지(https://github.com만)를 기본 브라우저로 연다. */
    openVerification(): Promise<void>;
    /** 로그인되어 있으면 내 정보, 아니면 null. 저장된 로그인이 있는데 서버에 닿지 못하면 오류. */
    me(): Promise<Me | null>;
    logout(): Promise<void>;
    /** 데모: 가입 마무리(팀에 보일 이름 확정). */
    completeSignup(displayName: string): Promise<Me>;
    /** 데모: 앱 안 임시 서버에 쓸 GitHub OAuth App Client ID(비밀값 아님)를 저장하고 서버를 켠다. */
    setGithubClientId(clientId: string): Promise<{ authServer: string | null; authServerState: AuthServerState; clientIdSource: RuntimeInfo['clientIdSource'] }>;

    // 팀·멤버·초대(§1.3·§1.5). 팀 서버에 로그인했을 때만 쓴다.
    /** 내가 속한 팀 목록. */
    teams(): Promise<TeamSummary[]>;
    /** 팀을 만든다. 만든 사람이 팀장(LEADER)이다. */
    /** config를 주면 팀 설정 1버전도 함께 만든다(§1.3). */
    createTeam(name: string, type: TeamType, config?: TeamConfig | null): Promise<TeamSummary>;
    members(teamId: string): Promise<TeamMembers>;
    /** 팀장: 아직 쓰지 않은 초대 목록. */
    invites(teamId: string): Promise<TeamPendingInvite[]>;
    /** 팀장: 초대를 만든다(유효 시간 1~720시간). 한 초대는 한 사람만 받을 수 있다. */
    createInvite(teamId: string, role: InviteRole, expiresInHours: number): Promise<TeamInviteCreated>;
    /** 팀장: 초대를 회수한다. */
    revokeInvite(inviteId: string): Promise<void>;
    /** 초대 코드나 링크(cadora://invite/…)로 어떤 팀인지 미리 본다. */
    previewInvite(codeOrLink: string): Promise<TeamInvitePreview>;
    /** 초대를 받아 팀에 들어간다. */
    acceptInvite(codeOrLink: string): Promise<TeamSummary>;
    /** 팀에서 나간다(마지막 팀장은 나갈 수 없다). */
    leaveTeam(teamId: string): Promise<void>;
    /** 팀장: 팀원을 내보낸다. */
    removeMember(teamId: string, userId: string): Promise<void>;
    /** 팀장: 팀을 지운다(팀원 모두 빠진다). */
    deleteTeam(teamId: string): Promise<void>;

    // 팀 설정(공유 층 §1.4)과 준비 단계(§1.6)
    teamInfo(teamId: string): Promise<TeamSummary>;
    /** 최신 팀 설정. 아직 없으면 null */
    config(teamId: string): Promise<TeamConfigSnapshot | null>;
    /** 팀장만. baseVersion이 최신이 아니면 실패한다(다른 곳에서 먼저 바꿈). */
    saveConfig(teamId: string, baseVersion: number, config: TeamConfig, summary: string): Promise<{ version: number }>;
    reportSync(teamId: string, appliedVersion: number, onboarding: TeamOnboarding): Promise<void>;
    /** 팀 설정의 저장소를 parentDir(없으면 기본 위치) 아래에 받는다(git clone). 주소는 main이 팀 서버에서 다시 읽는다. */
    cloneRepo(teamId: string, parentDir: string | null): Promise<{ path: string }>;
    cancelClone(): Promise<void>;
    /** 팀 AI 규칙을 연결된 워크스페이스 폴더에 쓴다. version이 최신 설정과 다르면 쓰지 않는다. 이미 있으면 overwrite일 때만 바꾼다. */
    writeAiRules(wsId: string, version: number, overwrite: boolean): Promise<{ status: 'written' | 'exists' }>;

    // 팀 실시간(§2): 접속 상태 · 팀원 실행 · 활동 · 알림
    live(): Promise<LiveSnapshot>;
    /** 알림 처리: 무시(dismiss) · 해결(handled) */
    alertAction(alertId: string, action: 'dismiss' | 'handled'): Promise<boolean>;
    /** 내 에이전트 입력창에 정해진 안내 문장을 넣는다(Enter는 누르지 않는다). 넣으면 알림을 '알림 보냄'으로 바꾼다. */
    alertNotifyAgent(alertId: string): Promise<{ ok: boolean; reason?: 'no_agent' | 'busy' | 'not_found' | 'failed' }>;
    /** 넣을 문장과 대상(확인 창에 그대로 보여 준다). 입력을 기다리는 내 에이전트가 없으면 reason. */
    alertNoticePreview(alertId: string): Promise<{ ok: boolean; reason?: 'no_agent' | 'busy' | 'not_found'; text?: string; wsName?: string; taskTitle?: string }>;
    alertFeedback(alertId: string, useful: boolean): Promise<boolean>;
    alertEvidence(alertId: string): Promise<Array<Record<string, unknown>>>;
    /** 팀에 내 작업 제목을 공유할지(기본: 서버 설정) */
    setShareTaskTitle(teamId: string, share: boolean): Promise<boolean>;
  };

  /** 캘린더(FR-20). 이 PC에만 저장한다. */
  readonly calendar: {
    list(): Promise<CalendarItem[]>;
    add(input: CalendarInput): Promise<CalendarItem>;
    update(id: string, patch: CalendarPatch): Promise<CalendarItem>;
    remove(id: string): Promise<void>;
  };

  on<E extends CadoraEventName>(event: E, cb: (payload: CadoraEvents[E]) => void): () => void;
}
