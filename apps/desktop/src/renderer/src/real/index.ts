/**
 * 실제 기능 연결층(데모 브랜치). 프로토타입 화면(proto/app.js)이 window.CadoraReal을 통해 쓴다.
 * - 상태: 이 PC의 실제 워크스페이스·탭·터미널·에이전트·파일 변경·다운로드(모두 window.cadora로 받는다).
 * - 터미널: xterm.js를 화면 위 고정 레이어에 두고, app.js가 그린 자리(data-real-slot="term")에 맞춘다.
 *   터미널을 열기 전에 그 자리의 열·행 수를 main에 알려, 새 터미널이 처음부터 화면 크기로 뜨게 한다.
 *   app.js는 상태가 바뀔 때마다 innerHTML을 통째로 다시 그리므로 터미널을 그 안에 두면 매번 사라진다.
 * - 웹 페이지: main의 WebContentsView를 data-real-slot="page" 영역에 배치한다. 모달·메뉴가 열리면 숨긴다
 *   (네이티브 뷰는 HTML 위에 그려지므로 가리지 않게).
 * - 크기 조절: 사이드바 · 웹페이지/터미널 · 터미널/옆 카드 경계(data-split)를 끌어서 바꾼다. 크기는 이 PC의
 *   localStorage에만 둔다. 끄는 동안에는 웹 뷰를 숨긴다(네이티브 뷰 위로 지나가는 마우스를 웹페이지가 가져가지 않게).
 */
import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITerminalOptions } from '@xterm/xterm';
import type {
  AgentRunInfo,
  AuthStatus,
  CalendarInput,
  CalendarItem,
  CalendarPatch,
  TeamConfig,
  TeamConfigSnapshot,
  TeamOnboarding,
  CadoraBridge,
  CreateWorkspaceInput,
  DownloadDone,
  ExternalApp,
  FileChange,
  LocalWorkspaceView,
  InviteRole,
  LoginStart,
  Me,
  RuntimeInfo,
  TabInfo,
  TeamInviteCreated,
  TeamInvitePreview,
  TeamMembers,
  TeamPendingInvite,
  TeamSummary,
  TeamType,
  TerminalInfo,
  LiveAlertNotice,
  LiveSnapshot,
} from '../../../shared/bridge';
import { hasHidden } from '../../../shared/text';

/** Cadora 계정 화면 상태. checking: 시작 직후 확인 중, offline: 저장된 로그인이 있는데 서버에 닿지 못함. */
export interface AuthView {
  status: AuthStatus | 'checking' | 'offline';
  me: Me | null;
  pending: LoginStart | null;
  message: string | null;
  busy: boolean;
  /**
   * "로그인 없이 이 PC 기능만 쓰기"를 골랐는지. 이 PC에 기억해서 다시 켜도 로그인 화면 없이 바로 작업공간으로 간다.
   * 로그인하거나 앱 안에서 로그인을 누르면 지운다. 저장된 로그인이 있으면 그쪽이 먼저다.
   */
  skipped: boolean;
}

/**
 * 팀 화면 상태(팀 서버에서 읽은 것). owner는 이 상태를 읽은 계정 id다. 로그아웃하거나 계정이 바뀌면 통째로 비운다.
 * 실시간 연결은 아직 없어서 팀 화면을 열 때와 "새로 고침"을 누를 때 다시 읽는다.
 */
export interface TeamView {
  owner: string | null;
  list: TeamSummary[] | null;
  loading: boolean;
  error: string | null;
  sel: string | null;
  members: Record<string, TeamMembers>;
  invites: Record<string, TeamPendingInvite[]>;
  /** 팀 하나의 팀원·초대를 읽는 중인지 */
  detailLoading: Record<string, boolean>;
}

/** 팀 설정(공유 층) 캐시. loaded: 한 번이라도 읽어 봤는지(설정이 없으면 snap이 null). */
export interface TeamConfigView {
  snap: TeamConfigSnapshot | null;
  loading: boolean;
  error: string | null;
  loaded: boolean;
}

export interface RealState {
  auth: AuthView;
  teams: TeamView;
  teamConfigs: Record<string, TeamConfigView>;
  /** 저장소를 받는 중인 팀 id */
  cloning: string | null;
  /** 캘린더 항목(처음 열 때 읽는다) */
  calendar: CalendarItem[] | null;
  available: boolean;
  info: RuntimeInfo | null;
  workspaces: LocalWorkspaceView[];
  tabs: Record<string, { tabs: TabInfo[]; activeTabId: string | null }>;
  terminals: Record<string, TerminalInfo[]>;
  activeTerm: Record<string, string | null>;
  agents: Record<string, AgentRunInfo[]>;
  files: Record<string, FileChange[]>;
  downloads: Record<string, DownloadDone[]>;
  loaded: Record<string, boolean>;
  /** 팀 실시간(접속 · 실행 · 활동 · 알림). main의 team-live가 보낸다 */
  live: LiveSnapshot | null;
}

type Listener = () => void;

const api: CadoraBridge | undefined = (window as unknown as { cadora?: CadoraBridge }).cadora;
const hasFullApi = !!api && typeof api.workspace === 'object';

/** "로그인 없이"를 고른 것(이 PC의 localStorage에만 둔다. 계정 정보는 들어 있지 않다). */
const SKIP_LOGIN_KEY = 'cadora:auth:skip:v1';
function loadSkip(): boolean {
  try {
    return localStorage.getItem(SKIP_LOGIN_KEY) === '1';
  } catch {
    return false;
  }
}
function saveSkip(on: boolean): void {
  try {
    if (on) localStorage.setItem(SKIP_LOGIN_KEY, '1');
    else localStorage.removeItem(SKIP_LOGIN_KEY);
  } catch {
    /* 저장할 수 없으면 이번 실행에만 적용한다 */
  }
}

const emptyTeams = (): TeamView => ({ owner: null, list: null, loading: false, error: null, sel: null, members: {}, invites: {}, detailLoading: {} });

const state: RealState = {
  auth: { status: 'checking', me: null, pending: null, message: null, busy: false, skipped: loadSkip() },
  teams: emptyTeams(),
  teamConfigs: {},
  cloning: null,
  calendar: null,
  live: null,
  available: hasFullApi,
  info: null,
  workspaces: [],
  tabs: {},
  terminals: {},
  activeTerm: {},
  agents: {},
  files: {},
  downloads: {},
  loaded: {},
};

const listeners = new Set<Listener>();
let scheduled = false;
function changed(): void {
  if (scheduled) return;
  scheduled = true;
  const flush = () => {
    if (!scheduled) return;
    scheduled = false;
    for (const l of listeners) l();
  };
  requestAnimationFrame(flush);
  // 창이 다른 창에 가려지면 requestAnimationFrame이 멈춘다(예: GitHub 승인하러 브라우저로 간 동안). 타이머로도 갱신한다.
  setTimeout(flush, 120);
}

let toastFn: ((msg: string) => void) | null = null;
let liveAlertFn: ((n: LiveAlertNotice) => void) | null = null;
let openActivityFn: ((teamId: string) => void) | null = null;
let shortcutFn: ((action: 'toggle-focus') => void) | null = null;
function report(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (toastFn) toastFn(msg);
  else console.warn('[cadora]', msg);
}
async function guard<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (err) {
    report(err);
    return undefined;
  } finally {
    changed();
  }
}
/** 돌려줄 값이 없는 호출: 성공하면 true, 실패하면(오류는 알림으로 보이고) undefined. "…했어요" 알림은 true일 때만 띄운다. */
const ok = (p: Promise<unknown>): Promise<true | undefined> => guard(p.then(() => true as const));
/** 화면 안(모달)에 오류를 보여 줄 호출: 알림을 띄우지 않고 결과나 오류 문장을 돌려준다. */
async function attempt<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    return { ok: true, value: await p };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    changed();
  }
}

// ───────────── 터미널(xterm.js) ─────────────
interface XT {
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  opened: boolean;
}
const xterms = new Map<string, XT>();
let overlay: HTMLDivElement | null = null;
/** 마지막으로 잰 터미널 자리 크기와 main에 알린 크기("열x행"). */
let termSize: { cols: number; rows: number } | null = null;
let sentTermSize = '';

function overlayRoot(): HTMLDivElement {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'real-term-overlay';
    overlay.style.display = 'none';
    document.body.appendChild(overlay);
  }
  return overlay;
}

const TERM_OPTIONS: ITerminalOptions = {
  fontFamily: 'Consolas, "Cascadia Mono", D2Coding, ui-monospace, monospace',
  fontSize: 14,
  lineHeight: 1.2,
  cursorBlink: true,
  scrollback: 5000,
  theme: { background: '#14171b', foreground: '#d0d6de', cursor: '#2dd4bf', selectionBackground: '#2dd4bf55' },
};

function xtermFor(termId: string, info?: TerminalInfo): XT {
  let x = xterms.get(termId);
  if (x) return x;
  // pty와 같은 크기로 시작한다. 화면에 붙기 전에 온 첫 출력(프롬프트)이 80열에 맞춰 꺾였다가 다시 펴지며 깨지지 않게.
  // 화면에 붙인 뒤 터미널 자리와 크기가 다르면 fit이 크기를 바꾸고 onResize로 pty도 맞춘다.
  const t = info ?? Object.values(state.terminals).flat().find((i) => i.termId === termId);
  const size = t && t.cols > 0 && t.rows > 0 ? { cols: t.cols, rows: t.rows } : termSize;
  const term = new Terminal({ ...TERM_OPTIONS, ...(size ?? {}) });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const el = document.createElement('div');
  el.className = 'real-term';
  el.style.display = 'none';
  overlayRoot().appendChild(el);
  term.onData((d) => api?.terminal.write(termId, d));
  term.onResize(({ cols, rows }) => api?.terminal.resize(termId, cols, rows));
  // Ctrl+V는 브라우저 붙여넣기로, 선택 영역이 있으면 Ctrl+C는 복사로 처리한다.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && (e.key === 'v' || e.key === 'V')) return false;
    if (e.ctrlKey && (e.key === 'c' || e.key === 'C') && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined);
      term.clearSelection();
      return false;
    }
    return true;
  });
  x = { term, fit, el, opened: false };
  xterms.set(termId, x);
  // 첫 출력이 올 때 만들어지면 그 터미널을 고른 배치는 이미 끝나서 화면에 붙지 않았다(새 워크스페이스의 첫 터미널이
  // 다른 화면으로 갔다 올 때까지 비어 보임). 만들자마자 다시 배치한다.
  queueLayout();
  return x;
}

/**
 * 터미널 자리(data-real-slot="term")에 xterm을 그리면 몇 열·몇 줄이 되는지 잰다. 터미널이 하나도 없어도 잴 수 있게
 * 화면 밖에 숨긴 xterm 하나로 글자 크기를 잰다(같은 글꼴·설정). main은 다음 터미널을 이 크기로 띄운다.
 */
let probe: { fit: FitAddon; box: HTMLDivElement } | null = null;
function measureTermSize(): { cols: number; rows: number } | null {
  const slot = document.querySelector<HTMLElement>('[data-real-slot="term"]');
  if (!slot) return null;
  const r = slot.getBoundingClientRect();
  // 터미널은 오버레이 안쪽(패딩을 뺀 자리)에 그려진다.
  const pad = getComputedStyle(overlayRoot());
  const width = r.width - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
  const height = r.height - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
  if (!(width > 40 && height > 20)) return null;
  if (!probe) {
    const box = document.createElement('div');
    box.className = 'real-term';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, { position: 'fixed', left: '-10000px', top: '0', visibility: 'hidden', pointerEvents: 'none' });
    document.body.appendChild(box);
    const term = new Terminal({ ...TERM_OPTIONS, cursorBlink: false, disableStdin: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box);
    probe = { fit, box };
  }
  probe.box.style.width = `${width}px`;
  probe.box.style.height = `${height}px`;
  const d = probe.fit.proposeDimensions();
  if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows)) return null;
  return { cols: Math.min(500, Math.max(2, d.cols)), rows: Math.min(300, Math.max(1, d.rows)) };
}

/**
 * 터미널 자리 크기를 main에 알린다. 배치(layout) 때는 바뀌었을 때만 보낸다.
 * 터미널을 열기 직전에는 늘 보내고(force) 기다려서, 새 터미널이 이 크기로 뜨게 한다.
 */
async function syncTermSize(force = false): Promise<void> {
  if (!api) return;
  const d = measureTermSize();
  if (!d) return;
  termSize = d;
  const key = `${d.cols}x${d.rows}`;
  if (key === sentTermSize && !force) return;
  sentTermSize = key;
  await api.terminal.setSize(d.cols, d.rows).catch(() => {
    sentTermSize = '';
  });
}

function disposeXterm(termId: string): void {
  const x = xterms.get(termId);
  if (!x) return;
  x.term.dispose();
  x.el.remove();
  xterms.delete(termId);
}

// ───────────── Cadora 계정 ─────────────
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** main에 내 정보를 묻는다. 저장된 로그인이 있는데 서버에 닿지 못하면 offline으로 둔다. */
async function refreshMe(): Promise<void> {
  if (!api) return;
  const A = state.auth;
  try {
    const me = await api.team.me();
    A.me = me;
    if (!me || (state.teams.owner && state.teams.owner !== me.id)) resetTeams();
    if (me) {
      A.status = 'authenticated';
      A.message = null;
      if (A.skipped) {
        A.skipped = false;
        saveSkip(false);
      }
    } else if (A.status === 'checking' || A.status === 'offline' || A.status === 'authenticated') {
      A.status = 'logged_out';
    }
  } catch (err) {
    A.me = null;
    A.status = 'offline';
    A.message = errText(err);
    resetTeams();
  }
  changed();
}

// ───────────── 팀(팀 서버) ─────────────
/** 지금 로그인한 계정 id. 팀 응답이 오는 사이 계정이 바뀌면 그 응답은 버린다. */
const teamOwner = () => state.auth.me?.id ?? null;

function resetTeams(): void {
  state.teams = emptyTeams();
  state.teamConfigs = {};
}

/** 팀 목록·팀별 상세를 마지막으로 요청한 번호. 늦게 온 앞 요청의 응답이 새 응답을 덮지 않게 한다. */
let teamListSeq = 0;
const teamDetailSeq: Record<string, number> = {};

/** 팀이 없어졌거나 내가 빠졌으면 목록에서 지우고 다른 팀을 고른다. 다음에 고를 팀 id를 돌려준다. */
function dropTeam(T: TeamView, teamId: string): string | null {
  if (T.list) T.list = T.list.filter((t) => t.id !== teamId);
  delete T.members[teamId];
  delete T.invites[teamId];
  if (T.sel === teamId) T.sel = T.list?.[0]?.id ?? null;
  return T.sel;
}

/**
 * 팀 하나의 팀원(팀장이면 아직 쓰지 않은 초대도)을 읽는다.
 * fromList: 방금 목록을 읽고 부른 것인지. 목록을 다시 읽게 되는 경우(역할이 바뀜)에 서로 계속 부르지 않게 한다.
 */
async function loadTeamDetail(teamId: string, fromList = false): Promise<void> {
  if (!api) return;
  const owner = teamOwner();
  const T = state.teams;
  const team = T.list?.find((t) => t.id === teamId);
  if (!owner || !team) return;
  const seq = (teamDetailSeq[teamId] = (teamDetailSeq[teamId] ?? 0) + 1);
  const current = () => teamOwner() === owner && state.teams === T && teamDetailSeq[teamId] === seq;
  T.detailLoading[teamId] = true;
  changed();
  let next: string | null = null;
  let relist = false;
  try {
    const [mr, ir] = await Promise.allSettled([
      api.team.members(teamId),
      team.myRole === 'LEADER' ? api.team.invites(teamId) : Promise.resolve([] as TeamPendingInvite[]),
    ]);
    if (!current()) return;
    if (mr.status === 'fulfilled' && mr.value.gone) {
      // 팀이 삭제됐거나 팀에서 빠졌다(서버 404). 목록에서 지우고, 아래에서 다음 팀을 읽는다.
      next = dropTeam(T, teamId);
      if (toastFn) toastFn(`${team.name} 팀이 삭제됐거나 팀에서 빠졌어요.`);
    } else {
      if (mr.status === 'rejected') throw mr.reason;
      T.members[teamId] = mr.value;
      // 보기 전용이 아닌데 팀원 목록을 못 받으면 역할이 바뀐 것이다. 목록을 다시 읽어 역할을 맞춘다.
      if (!mr.value.visible && team.myRole !== 'VIEWER' && !fromList) relist = true;
      if (ir.status === 'rejected') throw ir.reason;
      T.invites[teamId] = ir.value;
    }
  } catch (err) {
    if (current()) report(err);
  } finally {
    if (state.teams === T && teamDetailSeq[teamId] === seq) delete T.detailLoading[teamId];
    changed();
  }
  if (relist) await loadTeams();
  else if (next && state.teams === T) await loadTeamDetail(next, true);
}

/** 내 팀 목록을 다시 읽는다. 고른 팀이 없어졌으면 첫 팀을 고른다. */
async function loadTeams(): Promise<void> {
  if (!api) return;
  const owner = teamOwner();
  if (!owner) return;
  if (state.teams.owner !== owner) resetTeams();
  const T = state.teams;
  const seq = ++teamListSeq;
  const current = () => teamOwner() === owner && state.teams === T && teamListSeq === seq;
  T.owner = owner;
  T.loading = true;
  T.error = null;
  changed();
  try {
    const list = await api.team.teams();
    if (!current()) return;
    T.list = list;
    for (const id of Object.keys(T.members)) if (!list.some((t) => t.id === id)) delete T.members[id];
    for (const id of Object.keys(T.invites)) if (!list.some((t) => t.id === id)) delete T.invites[id];
    if (!T.sel || !list.some((t) => t.id === T.sel)) T.sel = list[0]?.id ?? null;
  } catch (err) {
    if (current()) T.error = errText(err);
  } finally {
    if (state.teams === T && teamListSeq === seq) T.loading = false;
    changed();
  }
  if (T.sel && current()) await loadTeamDetail(T.sel, true);
}

// ───────────── 팀 워크스페이스(팀 설정 · 준비 단계 · 이 PC 폴더 연결) ─────────────
// 팀과는 설정과 준비 상태(정해진 값)만 주고받는다. 폴더 경로 · 탭 · 터미널 · 명령 출력은 이 PC에만 둔다.
const NO_API = { ok: false as const, error: '앱 기능을 쓸 수 없어요.' };
const HIDDEN_SCRIPT = '이 스크립트에는 화면에 보이지 않는 글자가 있어 실행하지 않았어요. 팀장에게 명령을 다시 저장해 달라고 하세요.';
const EMPTY_CONFIG = (): TeamConfig => ({ repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } });
/** 이 PC 워크스페이스 이름은 40자까지다. */
const localName = (n: string) => Array.from(n.trim()).slice(0, 40).join('') || '팀 워크스페이스';
const linkedWs = (teamId: string) => state.workspaces.find((w) => w.team?.id === teamId);

async function loadTeamConfig(teamId: string): Promise<TeamConfigSnapshot | null> {
  if (!api) return null;
  const owner = teamOwner();
  const prev = state.teamConfigs[teamId];
  state.teamConfigs[teamId] = { snap: prev?.snap ?? null, loading: true, error: null, loaded: prev?.loaded ?? false };
  changed();
  try {
    const snap = await api.team.config(teamId);
    if (teamOwner() !== owner) return null;
    state.teamConfigs[teamId] = { snap, loading: false, error: null, loaded: true };
    return snap;
  } catch (err) {
    if (teamOwner() === owner) state.teamConfigs[teamId] = { snap: prev?.snap ?? null, loading: false, error: errText(err), loaded: true };
    return null;
  } finally {
    changed();
  }
}

/** 팀장 화면의 "설정 반영 · 준비 단계"에 보일 값. */
function onboardingOf(ws: LocalWorkspaceView, snap: TeamConfigSnapshot | null): TeamOnboarding {
  const link = ws.team;
  const services = snap && link && snap.version === link.appliedVersion ? snap.config.services.map((s) => ({ id: s.id, done: !!link.services[s.id] })) : [];
  const steps: TeamOnboarding['steps'] = [{ id: 'clone', status: link?.cloned ? 'done' : 'skipped' }];
  if (services.length) steps.push({ id: 'services', status: services.every((s) => s.done) ? 'done' : 'pending' });
  return { steps, services };
}
async function reportTeam(ws: LocalWorkspaceView): Promise<void> {
  if (!api || !ws.team) return;
  try {
    await api.team.reportSync(ws.team.id, ws.team.appliedVersion, onboardingOf(ws, state.teamConfigs[ws.team.id]?.snap ?? null));
  } catch {
    /* 팀장 화면에 보일 정보라 실패해도 작업은 계속한다(다음 적용 · 체크 때 다시 보낸다) */
  }
}
/** 팀 고정 탭을 이 워크스페이스 전용 브라우저에 연다(이미 열린 주소는 건너뛴다. 주소는 main이 다시 검사한다). */
async function openPinned(wsId: string, snap: TeamConfigSnapshot | null): Promise<void> {
  if (!api || !snap) return;
  const open = new Set((state.tabs[wsId]?.tabs ?? []).map((t) => t.url));
  for (const t of snap.config.pinnedTabs.slice(0, 10)) if (!open.has(t.url)) await api.browser.openTab(wsId, t.url).catch(() => undefined);
}

const team = {
  teamConfig: (teamId: string): TeamConfigView | null => state.teamConfigs[teamId] ?? null,
  loadTeamConfig,
  linkedWs,
  emptyConfig: EMPTY_CONFIG,
  /** 확인 창에 보인 것과 실제 실행 · 저장이 달라질 수 있는 글자가 있는지 */
  hasHidden,
  /** 팀 서버에 팀을 만들고(내가 팀장) 이 PC에 연결된 워크스페이스를 만든다. */
  async createTeamWorkspace(input: { name: string; type: TeamType; folder: string | null; repoUrl: string; branch: string }) {
    if (!api) return NO_API;
    return attempt(
      (async () => {
        const repoUrl = input.repoUrl.trim();
        const config = repoUrl ? { ...EMPTY_CONFIG(), repo: { url: repoUrl, baseBranch: input.branch.trim() || 'main' } } : null;
        const t = await api.team.createTeam(input.name, input.type, config);
        let ws: LocalWorkspaceView;
        try {
          ws = await api.workspace.create({ name: localName(t.name), type: '팀 프로젝트', ...(input.folder ? { localPath: input.folder } : {}), team: { id: t.id, appliedVersion: t.configVersion } });
        } catch (err) {
          await loadTeams();
          throw new Error(`팀은 만들었지만 이 PC 폴더를 준비하지 못했어요(${errText(err)}) 사이드바의 팀 워크스페이스에서 다시 준비하세요.`, { cause: err });
        }
        await loadTeams();
        if (state.teams.list?.some((x) => x.id === t.id)) {
          state.teams.sel = t.id; // 팀 화면을 열면 새 팀이 골라져 있다
          void loadTeamDetail(t.id);
        }
        if (t.configVersion) await loadTeamConfig(t.id);
        void reportTeam(ws);
        return ws;
      })(),
    );
  },
  /** 이 PC에 아직 없는 팀 워크스페이스를 준비한다: 저장소 받기(clone) · 이미 있는 폴더(folder) · 새 빈 폴더(new). */
  async connectTeam(teamId: string, mode: 'clone' | 'folder' | 'new', folder: string | null) {
    if (!api) return NO_API;
    return attempt(
      (async () => {
        const t = state.teams.list?.find((x) => x.id === teamId);
        if (!t) throw new Error('팀을 찾지 못했어요. 팀 목록을 새로 고쳐 주세요.');
        const snap = await loadTeamConfig(teamId);
        let localPath: string | null = mode === 'folder' ? folder : null;
        let cloned = false;
        if (mode === 'clone') {
          state.cloning = teamId;
          changed();
          try {
            localPath = (await api.team.cloneRepo(teamId, folder)).path;
            cloned = true;
          } finally {
            state.cloning = null;
            changed();
          }
        }
        const ws = await api.workspace.create({
          name: localName(t.name),
          type: '팀 프로젝트',
          ...(localPath ? { localPath } : {}),
          team: { id: teamId, appliedVersion: snap?.version ?? 0, cloned },
        });
        await openPinned(ws.id, snap);
        void reportTeam(ws);
        return ws;
      })(),
    );
  },
  /** 이미 있는 개인 워크스페이스를 팀 워크스페이스로 바꾼다(설정은 따로 "적용"한다). */
  async linkWorkspace(wsId: string, teamId: string) {
    if (!api) return NO_API;
    return attempt(
      (async () => {
        const ws = await api.workspace.linkTeam(wsId, { teamId, appliedVersion: 0 });
        await loadTeamConfig(teamId);
        void reportTeam(ws);
        return ws;
      })(),
    );
  },
  unlinkWorkspace: (wsId: string) => (api ? ok(api.workspace.linkTeam(wsId, null)) : Promise.resolve(undefined)),
  /** 최신 팀 설정을 적용한다: 새 고정 탭을 열고 적용 버전을 저장 · 보고한다. */
  async applyTeamConfig(wsId: string) {
    if (!api) return NO_API;
    return attempt(
      (async () => {
        const ws = state.workspaces.find((w) => w.id === wsId);
        if (!ws?.team) throw new Error('팀 워크스페이스가 아니에요.');
        const snap = await loadTeamConfig(ws.team.id);
        if (!snap) throw new Error(state.teamConfigs[ws.team.id]?.error ?? '팀 설정이 아직 없어요.');
        await openPinned(wsId, snap);
        const next = await api.workspace.setTeamProgress(wsId, { appliedVersion: snap.version });
        void reportTeam(next);
        return snap.version;
      })(),
    );
  },
  async setTeamService(wsId: string, serviceId: string, done: boolean) {
    if (!api) return;
    const next = await guard(api.workspace.setTeamProgress(wsId, { serviceId, done }));
    if (next) void reportTeam(next);
  },
  /** 사용자가 확인한 팀 스크립트 명령을 이 워크스페이스의 새 터미널에서 실행한다. */
  async runTeamScript(wsId: string, command: string): Promise<boolean> {
    if (!api) return false;
    const done = await guard(
      (async () => {
        if (hasHidden(command)) throw new Error(HIDDEN_SCRIPT);
        await syncTermSize(true);
        const t = await api.terminal.open(wsId);
        state.activeTerm[wsId] = t.termId;
        changed();
        await new Promise((r) => setTimeout(r, 700)); // 셸이 뜰 틈
        api.terminal.write(t.termId, `${command}\r`);
        return true;
      })(),
    );
    return done === true;
  },
  writeAiRules: (wsId: string, version: number, overwrite: boolean) => (api ? attempt(api.team.writeAiRules(wsId, version, overwrite)) : Promise.resolve(NO_API)),
  async saveTeamConfig(teamId: string, baseVersion: number, config: TeamConfig, summary: string) {
    if (!api) return NO_API;
    const r = await attempt(api.team.saveConfig(teamId, baseVersion, config, summary));
    if (r.ok) {
      await loadTeamConfig(teamId);
      await loadTeams();
      // 팀장 자신의 팀 워크스페이스에도 바로 적용한다(새 고정 탭 열기 · 반영 보고)
      const ws = linkedWs(teamId);
      if (ws) await team.applyTeamConfig(ws.id);
    }
    return r;
  },
  cancelClone: () => (api ? guard(api.team.cancelClone()) : Promise.resolve(undefined)),

  // 캘린더(이 PC에만 저장)
  async loadCalendar() {
    if (!api) return;
    const list = await guard(api.calendar.list());
    if (list) state.calendar = list;
    changed();
  },
  async addCalendar(input: CalendarInput) {
    if (!api) return NO_API;
    const r = await attempt(api.calendar.add(input));
    if (r.ok) await team.loadCalendar();
    return r;
  },
  async updateCalendar(id: string, patch: CalendarPatch) {
    if (!api) return undefined;
    const c = await guard(api.calendar.update(id, patch));
    if (c && state.calendar) state.calendar = state.calendar.map((x) => (x.id === id ? c : x));
    changed();
    return c;
  },
  async removeCalendar(id: string) {
    if (!api) return undefined;
    const done = await ok(api.calendar.remove(id));
    if (done && state.calendar) state.calendar = state.calendar.filter((x) => x.id !== id);
    changed();
    return done;
  },
};

// ───────────── 초기화와 이벤트 ─────────────
async function loadWorkspace(wsId: string): Promise<void> {
  if (!api) return;
  const [tabs, terminals, agents, files, downloads] = await Promise.all([
    api.browser.listTabs(wsId),
    api.terminal.list(wsId),
    api.agents.list(wsId),
    api.files.recent(wsId),
    api.browser.recentDownloads(wsId),
  ]);
  state.tabs[wsId] = tabs;
  state.terminals[wsId] = terminals;
  state.agents[wsId] = agents;
  state.files[wsId] = files;
  state.downloads[wsId] = downloads;
  for (const t of terminals) {
    if (!xterms.has(t.termId)) {
      const x = xtermFor(t.termId, t);
      x.term.write(await api.terminal.backlog(t.termId));
    }
  }
  if (!state.activeTerm[wsId] && terminals.length) state.activeTerm[wsId] = terminals[terminals.length - 1]!.termId;
  state.loaded[wsId] = true;
}

if (api && hasFullApi) {
  api.on('workspace:changed', (list) => {
    state.workspaces = list;
    changed();
  });
  api.on('browser:tabs', ({ wsId, tabs, activeTabId }) => {
    state.tabs[wsId] = { tabs, activeTabId };
    changed();
  });
  api.on('terminal:data', ({ termId, data }) => {
    xtermFor(termId).term.write(data);
  });
  api.on('terminal:list', ({ wsId, terminals }) => {
    state.terminals[wsId] = terminals;
    for (const id of [...xterms.keys()]) {
      if (!Object.values(state.terminals).some((list) => list.some((t) => t.termId === id))) disposeXterm(id);
    }
    const active = state.activeTerm[wsId];
    if (!active || !terminals.some((t) => t.termId === active)) state.activeTerm[wsId] = terminals[terminals.length - 1]?.termId ?? null;
    changed();
  });
  api.on('agent:status', (run) => {
    const list = (state.agents[run.wsId] ??= []);
    const i = list.findIndex((r) => r.runId === run.runId);
    if (i >= 0) list[i] = run;
    else list.push(run);
    changed();
  });
  api.on('team:live', (s) => {
    state.live = s;
    changed();
  });
  api.on('team:alert', (n) => {
    if (liveAlertFn) liveAlertFn(n);
  });
  api.on('team:openActivity', ({ teamId }) => {
    if (openActivityFn) openActivityFn(teamId);
  });
  void api.team
    .live()
    .then((s) => {
      if (!state.live) {
        state.live = s;
        changed();
      }
    })
    .catch(() => undefined);
  api.on('file:changed', (f) => {
    const list = (state.files[f.wsId] ??= []);
    list.unshift(f);
    if (list.length > 50) list.length = 50;
    changed();
  });
  api.on('download:done', (d) => {
    const list = (state.downloads[d.wsId] ??= []);
    list.push(d);
    if (toastFn) toastFn(`받은 파일을 이 워크스페이스 폴더에 저장했어요 — ${d.fileName}`);
    changed();
  });
  api.on('browser:shortcut', ({ action }) => {
    if (shortcutFn) shortcutFn(action);
  });
  api.on('team:authChanged', ({ status, message }) => {
    const A = state.auth;
    A.status = status;
    A.message = message ?? null;
    if (status !== 'pending') A.pending = null;
    if (status === 'authenticated') {
      A.skipped = false;
      saveSkip(false);
      void refreshMe();
    }
    else if (status !== 'pending') {
      A.me = null;
      resetTeams();
    }
    changed();
  });
  // 첫 정보 읽기. main이 준비되기 전이면 잠깐 뒤에 다시 시도한다.
  const init = async (attempt: number): Promise<void> => {
    try {
      const [info, list] = await Promise.all([api.runtime.info(), api.workspace.list()]);
      state.info = info;
      state.workspaces = list;
      changed();
      void refreshMe();
    } catch (err) {
      if (attempt < 5) setTimeout(() => void init(attempt + 1), 300 * (attempt + 1));
      else {
        report(err);
        // 계정 확인 화면에서 멈추지 않게: 다시 시도할 수 있는 상태로 둔다.
        state.auth.status = 'offline';
        state.auth.message = `앱을 준비하지 못했어요: ${errText(err)}`;
        changed();
      }
    }
  };
  void init(0);
  // 팀 목록(설정 버전 포함)을 1분마다 다시 읽는다. 팀장이 설정을 바꾸면 팀원의 팀 워크스페이스에 "새 팀 설정"이 보인다.
  setInterval(() => {
    if (document.visibilityState === 'visible' && teamOwner() && state.teams.list !== null && !state.teams.loading) void loadTeams();
  }, 60_000);
}

// ───────────── 크기 조절 ─────────────
type SplitKind = 'side' | 'bottom' | 'card';
const SPLIT_KINDS: readonly SplitKind[] = ['side', 'bottom', 'card'];
const SPLIT_VAR: Record<SplitKind, string> = { side: '--r-side-w', bottom: '--r-bottom-h', card: '--r-card-w' };
const LAYOUT_KEY = 'cadora:layout:v1';
const isSplitKind = (v: unknown): v is SplitKind => typeof v === 'string' && (SPLIT_KINDS as readonly string[]).includes(v);

function loadPrefs(): Partial<Record<SplitKind, number>> {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Record<string, unknown>;
    const out: Partial<Record<SplitKind, number>> = {};
    for (const k of SPLIT_KINDS) {
      const v = raw[k];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 5000) out[k] = Math.round(v);
    }
    return out;
  } catch {
    return {};
  }
}
let prefs = loadPrefs();
function savePrefs(): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(prefs));
  } catch {
    /* 저장할 수 없으면 이번 실행에만 적용한다 */
  }
}

const narrow = () => window.innerWidth <= 1350;
/** 기본 크기(예전 화면과 같다). 좁은 창(1350px 이하)은 사이드바·옆 카드가 조금 좁다. */
function defaultSize(k: SplitKind): number {
  if (k === 'bottom') return 330;
  if (k === 'side') return narrow() ? 224 : 276;
  return narrow() ? 260 : 300;
}

/** 지금 창 크기에서 허용하는 범위(웹페이지·터미널·본문이 너무 작아지지 않게). 그 영역이 화면에 없으면 null. */
function splitRange(k: SplitKind): { min: number; max: number } | null {
  if (k === 'side') {
    const frame = document.querySelector<HTMLElement>('[data-real-shell] .frame');
    if (!frame || !frame.querySelector('[data-split="side"]')) return null;
    return { min: 200, max: Math.max(200, Math.min(480, frame.clientWidth - 640)) };
  }
  if (k === 'card') {
    const bottom = document.querySelector<HTMLElement>('[data-real-shell] .rbottom');
    if (!bottom) return null;
    return { min: 220, max: Math.max(220, Math.min(640, bottom.clientWidth - 12 - 360)) };
  }
  const home = document.querySelector<HTMLElement>('[data-real-shell] .rhome');
  const browser = home?.querySelector<HTMLElement>(':scope > .browser');
  if (!home || !browser || !home.querySelector(':scope > .rbottom')) return null;
  // 웹페이지 위쪽(제목·탭 줄)은 이 값과 상관없이 정해지므로, 그 아래 남는 높이로 범위를 잡는다.
  const contentBottom = home.getBoundingClientRect().bottom - parseFloat(getComputedStyle(home).paddingBottom || '0');
  const available = contentBottom - browser.getBoundingClientRect().top - 12;
  // 브라우저 상자는 220px(세션 줄·주소 줄을 빼면 웹페이지 약 140px) 아래로 줄이지 않는다.
  return { min: 140, max: Math.max(140, Math.round(available - 220)) };
}

const clampTo = (v: number, r: { min: number; max: number } | null) => Math.round(r ? Math.min(r.max, Math.max(r.min, v)) : v);
const effectiveSize = (k: SplitKind, r = splitRange(k)) => clampTo(prefs[k] ?? defaultSize(k), r);

/** 저장한 크기를 지금 창에 맞게 줄여서 CSS 변수로 둔다(저장값은 그대로 두어 창을 키우면 돌아온다). */
function applySplitVars(): void {
  const root = document.documentElement.style;
  for (const k of SPLIT_KINDS) {
    const r = splitRange(k);
    if (!r) continue;
    const v = `${effectiveSize(k, r)}px`;
    if (root.getPropertyValue(SPLIT_VAR[k]) !== v) root.setProperty(SPLIT_VAR[k], v);
  }
}

let drag: { kind: SplitKind; start: number; startVal: number; pointerId: number } | null = null;
let resizing = false;
const splitOf = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-split]') : null);

function endDrag(): void {
  if (!drag) return;
  try {
    document.documentElement.releasePointerCapture(drag.pointerId);
  } catch {
    /* 이미 풀렸다 */
  }
  drag = null;
  resizing = false;
  document.body.classList.remove('rsplitting', 'rsplit-rows', 'rsplit-cols');
  savePrefs();
  queueLayout();
}

document.addEventListener('pointerdown', (e) => {
  const el = splitOf(e);
  const kind = el?.dataset['split'];
  if (!el || e.button !== 0 || !isSplitKind(kind)) return;
  e.preventDefault();
  drag = { kind, start: kind === 'bottom' ? e.clientY : e.clientX, startVal: effectiveSize(kind), pointerId: e.pointerId };
  // 화면을 다시 그려 경계 요소가 바뀌어도 끌기가 이어지도록 문서 전체가 포인터를 잡는다.
  try {
    document.documentElement.setPointerCapture(e.pointerId);
  } catch {
    /* 포인터 잡기를 못 해도 창 안에서는 끌 수 있다 */
  }
  document.body.classList.add('rsplitting', kind === 'bottom' ? 'rsplit-rows' : 'rsplit-cols');
  resizing = true;
  queueLayout();
});
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if ((e.buttons & 1) === 0) {
    endDrag();
    return;
  }
  const d = (drag.kind === 'bottom' ? e.clientY : e.clientX) - drag.start;
  // 사이드바는 오른쪽으로 끌면 넓어지고, 옆 카드·아래 영역은 반대쪽으로 끌면 커진다.
  prefs[drag.kind] = clampTo(drag.startVal + (drag.kind === 'side' ? d : -d), splitRange(drag.kind));
  queueLayout();
});
window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);
window.addEventListener('blur', endDrag);
// 두 번 클릭: 기본 크기로
document.addEventListener('dblclick', (e) => {
  const kind = splitOf(e)?.dataset['split'];
  if (!isSplitKind(kind)) return;
  delete prefs[kind];
  savePrefs();
  queueLayout();
});
// 키보드: 경계에 초점을 두고 화살표(Shift를 누르면 크게)
document.addEventListener('keydown', (e) => {
  const kind = splitOf(e)?.dataset['split'];
  if (!isSplitKind(kind)) return;
  const step = e.shiftKey ? 64 : 16;
  const keys: Record<SplitKind, Record<string, number>> = {
    side: { ArrowRight: step, ArrowLeft: -step },
    card: { ArrowLeft: step, ArrowRight: -step },
    bottom: { ArrowUp: step, ArrowDown: -step },
  };
  const delta = keys[kind][e.key];
  if (!delta) return;
  e.preventDefault();
  prefs[kind] = clampTo(effectiveSize(kind) + delta, splitRange(kind));
  savePrefs();
  queueLayout();
});

// ───────────── 배치(layout) ─────────────
let lastView = '';
function overlayOpen(): boolean {
  return !!document.querySelector('.modal-back, .menu, .popover');
}

function layout(selectedWsId: string | null): void {
  if (!api || !hasFullApi) return;
  applySplitVars();
  const blocked = overlayOpen();
  const pageSlot = document.querySelector<HTMLElement>('[data-real-slot="page"]');
  const ws = selectedWsId ? state.workspaces.find((w) => w.id === selectedWsId) : undefined;
  let viewKey = 'none';
  if (pageSlot && ws && ws.state !== 'sleep' && !blocked && !resizing) {
    const r = pageSlot.getBoundingClientRect();
    if (r.width > 20 && r.height > 20) {
      const bounds = { x: r.left, y: r.top, width: r.width, height: r.height };
      viewKey = `${ws.id}:${Math.round(r.left)}:${Math.round(r.top)}:${Math.round(r.width)}:${Math.round(r.height)}`;
      if (viewKey !== lastView) api.browser.showView(ws.id, bounds);
    }
  }
  if (viewKey === 'none' && lastView !== 'none') api.browser.showView(null, null);
  lastView = viewKey;

  const root = overlayRoot();
  const termSlot = document.querySelector<HTMLElement>('[data-real-slot="term"]');
  const termId = ws ? state.activeTerm[ws.id] : null;
  if (termSlot && !resizing) void syncTermSize();
  if (!termSlot || !termId) {
    root.style.display = 'none';
    return;
  }
  const r = termSlot.getBoundingClientRect();
  Object.assign(root.style, {
    display: 'block',
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    visibility: blocked ? 'hidden' : 'visible',
  });
  for (const [id, x] of xterms) {
    const show = id === termId;
    x.el.style.display = show ? 'block' : 'none';
    if (show) {
      if (!x.opened) {
        x.term.open(x.el);
        x.opened = true;
      }
      try {
        x.fit.fit();
      } catch {
        /* 크기가 0이면 다음 배치에서 맞춘다 */
      }
    }
  }
}

let layoutQueued = false;
let lastSelected: string | null = null;
function queueLayout(): void {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => {
    layoutQueued = false;
    layout(lastSelected);
  });
}
window.addEventListener('resize', queueLayout);
document.addEventListener('scroll', queueLayout, true);

// ───────────── app.js가 쓰는 공개 객체 ─────────────
const real = {
  available: hasFullApi,
  state,
  onChange(fn: Listener) {
    listeners.add(fn);
  },
  /** 새 충돌 알림(실시간)이 오면 부를 함수(화면 알림 · 배지). */
  onLiveAlert(fn: (n: LiveAlertNotice) => void) {
    liveAlertFn = fn;
  },
  /** OS 알림을 눌렀을 때 활동 화면을 열 함수. */
  onOpenActivity(fn: (teamId: string) => void) {
    openActivityFn = fn;
  },
  // 팀 실시간: 알림 처리 · 근거 · 피드백 · 작업 제목 공유. 실패하면 false(화면이 짧게 알린다).
  async alertAction(alertId: string, action: 'dismiss' | 'handled') {
    if (!api) return false;
    return (await attempt(api.team.alertAction(alertId, action))).ok ? true : false;
  },
  async alertNotifyAgent(alertId: string) {
    if (!api) return { ok: false as const, reason: 'failed' as const };
    const r = await attempt(api.team.alertNotifyAgent(alertId));
    return r.ok ? r.value : { ok: false as const, reason: 'failed' as const };
  },
  async alertNoticePreview(alertId: string) {
    if (!api) return null;
    const r = await attempt(api.team.alertNoticePreview(alertId));
    return r.ok ? r.value : null;
  },
  async alertFeedback(alertId: string, useful: boolean) {
    if (!api) return false;
    const r = await attempt(api.team.alertFeedback(alertId, useful));
    return r.ok && r.value;
  },
  async alertEvidence(alertId: string) {
    if (!api) return null;
    const r = await attempt(api.team.alertEvidence(alertId));
    return r.ok ? r.value : null;
  },
  async setShareTaskTitle(teamId: string, share: boolean) {
    if (!api) return false;
    const r = await attempt(api.team.setShareTaskTitle(teamId, share));
    return r.ok && r.value;
  },
  setToast(fn: (msg: string) => void) {
    toastFn = fn;
  },
  /** 웹페이지 안에서 누른 단축키(F11)를 화면에 알려 줄 함수. */
  onShortcut(fn: (action: 'toggle-focus') => void) {
    shortcutFn = fn;
  },
  /** 크기 조절을 모두 기본값으로. */
  resetLayout() {
    prefs = {};
    savePrefs();
    queueLayout();
  },
  layout(selectedWsId: string | null) {
    lastSelected = selectedWsId;
    layout(selectedWsId);
  },
  /** 터미널 화면에 지금 보이는 줄(xterm 버퍼). 출력 스트림이 아니라 그려진 결과라 상태 확인·점검에 쓴다. */
  screenText(termId: string, lines = 40): string {
    const x = xterms.get(termId);
    if (!x) return '';
    const b = x.term.buffer.active;
    const end = b.baseY + x.term.rows;
    const out: string[] = [];
    for (let i = Math.max(0, end - lines); i < end; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
    return out.join('\n');
  },
  /** 점검용: 커서 위치(화면 기준 열·행)와 그 줄. 한글 입력기(IME) 조합 글자가 이 자리에 뜬다. */
  cursor(termId: string) {
    const x = xterms.get(termId);
    if (!x) return null;
    const b = x.term.buffer.active;
    return { x: b.cursorX, y: b.cursorY, line: b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? '' };
  },
  /** 점검용: 터미널 자리 크기(main에 알린 열·행)와 그 터미널 화면(xterm)의 열·행. */
  terminalSize(termId: string) {
    const x = xterms.get(termId);
    return { slot: termSize, term: x ? { cols: x.term.cols, rows: x.term.rows } : null };
  },
  focusTerminal(wsId: string) {
    const id = state.activeTerm[wsId];
    if (id) xterms.get(id)?.term.focus();
  },
  async select(wsId: string) {
    if (!api) return;
    await guard(
      (async () => {
        const ws = state.workspaces.find((w) => w.id === wsId);
        if (ws && ws.state !== 'sleep') await api.workspace.activate(wsId);
        if (!state.loaded[wsId]) await loadWorkspace(wsId);
        if (!(state.terminals[wsId] ?? []).length && ws && ws.state !== 'sleep') {
          await syncTermSize(true);
          const t = await api.terminal.open(wsId);
          state.activeTerm[wsId] = t.termId;
        }
      })(),
    );
  },
  async create(input: CreateWorkspaceInput) {
    if (!api) return undefined;
    return guard(api.workspace.create(input));
  },
  pickFolder: () => (api ? guard(api.workspace.pickFolder()) : Promise.resolve(undefined)),
  rename: (id: string, name: string) => api && guard(api.workspace.rename(id, name)),
  remove: (id: string) => api && ok(api.workspace.remove(id)),
  sleep: (id: string) => api && ok(api.workspace.setState(id, 'sleep')),
  wake: (id: string) => api && guard(api.workspace.activate(id)),
  openFolder: (id: string) => api && guard(api.workspace.openFolder(id)),
  setEnv: (id: string, name: string, value: string) => api && guard(api.workspace.setEnv(id, name, value)),
  removeEnv: (id: string, name: string) => api && guard(api.workspace.removeEnv(id, name)),
  openTab: (wsId: string, url: string) => api && guard(api.browser.openTab(wsId, url)),
  selectTab: (wsId: string, tabId: string) => api && guard(api.browser.selectTab(wsId, tabId)),
  closeTab: (wsId: string, tabId: string) => api && guard(api.browser.closeTab(wsId, tabId)),
  navigate: (wsId: string, tabId: string, action: 'back' | 'forward' | 'reload' | { url: string }) =>
    api && guard(api.browser.navigate(wsId, tabId, action)),
  clearSession: (wsId: string) => api && ok(api.browser.clearSession(wsId)),
  openDownloadFolder: (wsId: string) => api && guard(api.browser.openDownloadFolder(wsId)),
  openExternal: (wsId: string, url: string) => api && ok(api.browser.openExternal(wsId, url)),
  zoom: (wsId: string, tabId: string, dir: 'in' | 'out' | 'reset') => api && guard(api.browser.zoom(wsId, tabId, dir)),
  /** 외부 앱 열기. true: 열었음, false: 이 PC에 설치돼 있지 않음, undefined: 오류(토스트로 이미 알림). */
  async openApp(app: ExternalApp, wsId: string | null): Promise<boolean | undefined> {
    if (!api) return undefined;
    const r = await guard(api.apps.open(app, wsId));
    return r ? r.opened : undefined;
  },
  openDownloadPage: (app: ExternalApp) => api && guard(api.apps.openDownloadPage(app)),
  async newTerminal(wsId: string) {
    if (!api) return;
    await syncTermSize(true);
    const t = await guard(api.terminal.open(wsId));
    if (t) state.activeTerm[wsId] = t.termId;
    changed();
  },
  selectTerminal(wsId: string, termId: string) {
    state.activeTerm[wsId] = termId;
    changed();
  },
  closeTerminal: (termId: string) => api && guard(api.terminal.close(termId)),
  async startAgent(wsId: string, taskTitle: string) {
    if (!api) return;
    await syncTermSize(true);
    const run = await guard(api.agents.start(wsId, { tool: 'claude', taskTitle }));
    if (run) {
      state.activeTerm[wsId] = run.termId;
      const list = (state.agents[wsId] ??= []);
      if (!list.some((r) => r.runId === run.runId)) list.push(run);
    }
    changed();
  },
  stopAgent: (runId: string) => api && guard(api.agents.stop(runId)),
  /** Herdr로 실행한 에이전트의 화면을 터미널 탭으로 연다(닫아도 에이전트는 계속 돈다). 연 터미널 id를 돌려준다. */
  async openAgentView(runId: string): Promise<string | null> {
    if (!api) return null;
    await syncTermSize(true);
    const r = await guard(api.agents.view(runId));
    const run = Object.values(state.agents)
      .flat()
      .find((x) => x.runId === runId);
    if (r && run) state.activeTerm[run.wsId] = r.termId;
    changed();
    return r?.termId ?? null;
  },

  // Cadora 계정(GitHub Device Flow). 화면은 코드·주소·내 정보만 받는다.
  async login() {
    if (!api) return;
    const A = state.auth;
    A.busy = true;
    A.message = null;
    A.pending = null;
    changed();
    try {
      A.pending = await api.team.login();
      A.status = 'pending';
    } catch (err) {
      A.message = errText(err);
      A.status = A.me ? 'authenticated' : 'logged_out';
    } finally {
      A.busy = false;
      changed();
    }
  },
  /** 코드를 복사하고 GitHub 페이지를 연다. 결과: 복사·열기 각각 성공했는지. */
  async openLoginPage(): Promise<{ copied: boolean; opened: boolean }> {
    if (!api) return { copied: false, opened: false };
    const code = state.auth.pending?.userCode;
    const copied = !!code && (await navigator.clipboard.writeText(code).then(() => true, () => false));
    const opened = (await guard(api.team.openVerification().then(() => true))) === true;
    return { copied, opened };
  },
  cancelLogin: () => api && guard(api.team.cancelLogin()),
  /** 로그아웃. 이 PC의 로그인 정보를 다 지웠으면 true(실패는 알림으로 보인다). */
  async logoutAccount() {
    if (!api) return undefined;
    const done = await ok(api.team.logout());
    state.auth.me = null;
    state.auth.status = 'logged_out';
    resetTeams();
    changed();
    return done;
  },

  // 팀·멤버·초대(팀 서버). 결과를 모달 안에 보여 줄 호출은 attempt로, 나머지는 실패를 알림으로 보인다.
  loadTeams,
  selectTeam(teamId: string) {
    if (!state.teams.list?.some((t) => t.id === teamId)) return;
    state.teams.sel = teamId;
    changed();
    void loadTeamDetail(teamId);
  },
  refreshTeam: (teamId: string) => loadTeamDetail(teamId),
  async createTeam(name: string, type: TeamType) {
    if (!api) return { ok: false as const, error: '앱 기능을 쓸 수 없어요.' };
    const r = await attempt(api.team.createTeam(name, type));
    if (r.ok) {
      await loadTeams();
      if (state.teams.list?.some((t) => t.id === r.value.id)) {
        state.teams.sel = r.value.id;
        await loadTeamDetail(r.value.id);
      }
    }
    return r;
  },
  createInvite: async (teamId: string, role: InviteRole, hours: number) => {
    if (!api) return { ok: false as const, error: '앱 기능을 쓸 수 없어요.' };
    const r = await attempt<TeamInviteCreated>(api.team.createInvite(teamId, role, hours));
    if (r.ok) void loadTeamDetail(teamId);
    return r;
  },
  async revokeInvite(teamId: string, inviteId: string) {
    if (!api) return undefined;
    const done = await ok(api.team.revokeInvite(inviteId));
    await loadTeamDetail(teamId);
    return done;
  },
  previewInvite: (code: string) => (api ? attempt<TeamInvitePreview>(api.team.previewInvite(code)) : Promise.resolve({ ok: false as const, error: '앱 기능을 쓸 수 없어요.' })),
  async acceptInvite(code: string) {
    if (!api) return { ok: false as const, error: '앱 기능을 쓸 수 없어요.' };
    const r = await attempt(api.team.acceptInvite(code));
    if (r.ok) {
      await loadTeams();
      if (state.teams.list?.some((t) => t.id === r.value.id)) {
        state.teams.sel = r.value.id;
        await loadTeamDetail(r.value.id);
      }
    }
    return r;
  },
  ...team,
  async leaveTeam(teamId: string) {
    if (!api) return undefined;
    const done = await ok(api.team.leaveTeam(teamId));
    if (done) await loadTeams();
    return done;
  },
  async removeMember(teamId: string, userId: string) {
    if (!api) return undefined;
    const done = await ok(api.team.removeMember(teamId, userId));
    await loadTeamDetail(teamId);
    return done;
  },
  async deleteTeam(teamId: string) {
    if (!api) return undefined;
    const done = await ok(api.team.deleteTeam(teamId));
    if (done) await loadTeams();
    return done;
  },
  /** 초대 코드·링크를 클립보드에 넣는다. 화면 밖(파일·로그)에는 남기지 않는다. */
  copyText: (text: string) => navigator.clipboard.writeText(text).then(() => true, () => false),
  skipLogin() {
    if (state.auth.pending && api) void api.team.cancelLogin().catch(() => undefined);
    state.auth.pending = null;
    state.auth.skipped = true;
    saveSkip(true);
    state.auth.message = null;
    changed();
  },
  /** 저장된 로그인을 다시 확인한다(서버가 다시 켜졌을 때). */
  async retryAccount() {
    state.auth.status = 'checking';
    state.auth.message = null;
    changed();
    await refreshMe();
  },
  unskip() {
    state.auth.skipped = false;
    saveSkip(false);
    state.auth.message = null;
    changed();
  },
  clearAuthMessage() {
    state.auth.message = null;
    changed();
  },
  /** 가입 마무리: 팀에 보일 이름을 정한다(데모 확장 PATCH /me). */
  async completeSignup(displayName: string): Promise<Me | undefined> {
    if (!api) return undefined;
    const me = await guard(api.team.completeSignup(displayName));
    if (me) state.auth.me = me;
    changed();
    return me;
  },
  /** 앱 안 임시 서버에 쓸 GitHub OAuth App Client ID(비밀값 아님)를 저장한다. */
  async setClientId(clientId: string): Promise<boolean> {
    if (!api) return false;
    const r = await guard(api.team.setGithubClientId(clientId));
    if (r && state.info) {
      state.info.authServer = r.authServer;
      state.info.authServerState = r.authServerState;
      state.info.authServerError = null;
      state.info.clientIdSource = r.clientIdSource;
    }
    if (r) {
      // 저장된 로그인이 있으면 새 서버로 다시 확인한다.
      state.auth.message = null;
      await refreshMe();
    }
    changed();
    return !!r;
  },
};

(window as unknown as { CadoraReal: typeof real }).CadoraReal = real;
export type CadoraRealApi = typeof real;
