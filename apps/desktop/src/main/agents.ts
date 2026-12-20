/**
 * AgentManager(#28·#35, FR-04·11·13): Claude Code를 워크스페이스 폴더에서 실행하고 상태를 받는다.
 * - 기본은 HerdrRuntime(API.md §5.2, herdr.ts)이다. 워크스페이스별 Herdr 세션 안에서 띄우고 상태는 Herdr 이벤트로 받는다(관찰 수준: herdr).
 *   Cadora를 닫아도 에이전트는 계속 돌고, 다시 켜면 저장해 둔 실행(userData/herdr/runs.json)을 Herdr에 물어 이어서 보여 준다.
 *   화면은 따로 보내지 않는다. 필요하면 터미널 탭에 Herdr 화면(TUI 클라이언트)을 띄운다(닫아도 에이전트는 그대로).
 * - Herdr를 쓸 수 없으면(실행 파일 없음·서버 실패) PtyRuntime(API.md §5.4)으로 띄운다: node-pty 터미널, 상태는 hook으로 받는다.
 * - 실행마다 run ID와 토큰을 새로 만들고, 환경변수(CADORA_HOOK_*)로 넘긴다. 토큰은 화면에 보내지 않는다.
 *   Herdr 실행도 hook을 넣는다: 상태는 Herdr에서만 받고(두 곳에서 받으면 오락가락한다), hook은 파일 변경만 쓴다.
 * - 워크스페이스 폴더의 .claude/settings.local.json에 Cadora hook을 합쳐 넣는다(기존 설정은 보존).
 *   이 파일은 그 폴더가 속한 git 저장소의 info/exclude에 추가해 커밋되지 않게 한다(API.md §4.1).
 *   워크스페이스가 저장소의 하위 폴더여도 저장소 맨 위를 찾아 그 기준 경로로 넣는다.
 * - Windows에서는 cmd.exe로 claude를 띄운다. cmd.exe는 실행 파일을 PATH보다 현재 폴더(워크스페이스)에서 먼저 찾아서,
 *   저장소에 claude.cmd가 들어 있으면 진짜 Claude Code 대신 그 파일이 실행된다. 그래서 NoDefaultCurrentDirectoryInExePath를
 *   항상 넣는다(워크스페이스 환경변수로 바꿀 수 없다).
 * - 작업 제목은 Cadora의 메타데이터일 뿐 명령줄로 넘기지 않는다(명령 주입 방지). 프롬프트는 사용자가 터미널(Herdr 화면)에 직접 입력한다.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { AgentRunInfo, AgentStatus } from '../shared/bridge';
import { baseEnv, EXE_CWD_GUARD, setEnvVar, withWorkspaceEnv } from './env';
import { emit } from './events';
import type { HookEvent, HookReceiver } from './hooks';
import type { TerminalManager } from './terminals';
import { mergeHookSettings } from './hook-settings';
import { mapHerdrStatus, sessionName, type HerdrHost, type HerdrPaneEvent, type HerdrPaneRef } from './herdr';
import { newId, validateName, type WorkspaceManager } from './workspaces';
import { writeJsonAtomic } from './store';

export function which(cmd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const tool = process.platform === 'win32' ? 'where.exe' : 'which';
    execFile(tool, [cmd], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout).split(/\r?\n/).find(Boolean) ?? null);
    });
  });
}

/** gitignore 문법에서 특별한 글자를 이스케이프한다(경로에 공백·대괄호 등이 있어도 그 파일 하나만 가리키게). */
export function gitignoreLiteral(rel: string): string {
  let out = rel.replace(/[\\*?[\]]/g, (c) => `\\${c}`);
  if (/^[#!]/.test(out)) out = `\\${out}`;
  return out.replace(/ +$/, (sp) => sp.replace(/ /g, '\\ '));
}

/**
 * dir이 속한 git 저장소를 찾는다: 저장소 맨 위 폴더와 git이 읽는 info/exclude 파일.
 * .git이 파일이면(worktree·submodule) 그 gitdir을 따라가고, worktree는 공통 폴더(commondir)의 exclude를 쓴다. 없으면 null.
 */
export function findGitExclude(dir: string): { top: string; exclude: string } | null {
  let cur = resolve(dir);
  for (let i = 0; i < 64; i++) {
    const dotGit = join(cur, '.git');
    try {
      const st = statSync(dotGit);
      if (st.isDirectory()) return { top: cur, exclude: join(dotGit, 'info', 'exclude') };
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'));
        if (!m) return null;
        const gitdir = isAbsolute(m[1]!) ? m[1]! : resolve(cur, m[1]!);
        let common = gitdir;
        try {
          const c = readFileSync(join(gitdir, 'commondir'), 'utf8').trim();
          if (c) common = isAbsolute(c) ? c : resolve(gitdir, c);
        } catch {
          /* submodule: commondir 없음 */
        }
        return { top: cur, exclude: join(common, 'info', 'exclude') };
      }
    } catch {
      /* 이 폴더에는 .git이 없다 */
    }
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
  return null;
}

/** settings.local.json을 저장소의 info/exclude에 넣는다(이미 있으면 그대로). 저장소가 아니면 아무것도 하지 않는다. */
export function excludeFromGit(file: string): void {
  const found = findGitExclude(dirname(file));
  if (!found) return;
  const rel = relative(found.top, file).split('\\').join('/');
  if (!rel || rel.startsWith('../')) return;
  const line = rel === '.claude/settings.local.json' ? rel : `/${gitignoreLiteral(rel)}`;
  const cur = existsSync(found.exclude) ? readFileSync(found.exclude, 'utf8') : '';
  if (cur.split(/\r?\n/).includes(line)) return;
  mkdirSync(dirname(found.exclude), { recursive: true });
  appendFileSync(found.exclude, `${cur.endsWith('\n') || !cur ? '' : '\n'}${line}\n`);
}

interface Run {
  info: AgentRunInfo;
  /** 프로세스(pty)가 끝났다. 이후에는 어떤 hook도 상태를 바꾸지 않는다. */
  ended: boolean;
  /** 사용자가 중지를 눌렀다. 이 뒤에 끝나면 '중지됨'(stopped), 아니면 '종료됨'(exited)이다. */
  stopRequested?: boolean;
  /** Herdr로 띄운 실행: 세션·창 ID와 이벤트 구독을 끊는 함수 */
  herdr?: HerdrPaneRef & { unwatch?: () => void };
  /** Herdr에 잠깐 묻지 못했을 때 다시 묻는 타이머와 그 간격(ms) */
  retry?: { timer: NodeJS.Timeout | null; delay: number };
}

/** Cadora를 다시 켰을 때 이어서 보여 줄 Herdr 실행(userData/herdr/runs.json). 토큰·환경변수·절대경로는 넣지 않는다. */
export interface SavedRun {
  runId: string;
  wsId: string;
  taskTitle: string;
  status: AgentStatus;
  startedAt: string;
  lastActivityAt: string;
  session: string;
  paneId: string;
  tabId: string;
}

export interface RunStore {
  load(): SavedRun[];
  save(runs: SavedRun[]): void;
}

/** runs.json 파일 저장소. 깨진 파일은 빈 목록으로 본다. 임시 파일에 쓰고 디스크에 내린 뒤 이름을 바꾼다. */
const SAVED_STATUS = new Set(['starting', 'working', 'waiting', 'done', 'idle']);
const HERDR_REF = /^[A-Za-z0-9:_-]{1,64}$/;

/**
 * runs.json의 한 줄이 Cadora가 쓴 모양인지. 세션 이름은 워크스페이스 ID에서 다시 만들어 맞춰 본다:
 * 파일이 망가지거나 바뀌어도 Cadora 세션(cadora-ws_…)이 아닌 Herdr 세션은 끄거나 지우지 않게.
 */
function isSavedRun(r: unknown): r is SavedRun {
  if (!r || typeof r !== 'object') return false;
  const v = r as Record<string, unknown>;
  return (
    typeof v['runId'] === 'string' &&
    /^run_[a-f0-9]{12}$/.test(v['runId']) &&
    typeof v['wsId'] === 'string' &&
    /^ws_[a-f0-9]{12}$/.test(v['wsId']) &&
    v['session'] === sessionName(v['wsId']) &&
    typeof v['paneId'] === 'string' &&
    HERDR_REF.test(v['paneId']) &&
    typeof v['tabId'] === 'string' &&
    HERDR_REF.test(v['tabId']) &&
    typeof v['taskTitle'] === 'string' &&
    v['taskTitle'].length <= 200 &&
    typeof v['status'] === 'string' &&
    SAVED_STATUS.has(v['status']) &&
    typeof v['startedAt'] === 'string' &&
    typeof v['lastActivityAt'] === 'string'
  );
}

export function fileRunStore(file: string): RunStore {
  return {
    load() {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8')) as { runs?: unknown[] };
        return Array.isArray(j.runs) ? j.runs.filter(isSavedRun) : [];
      } catch {
        return [];
      }
    },
    save(runs) {
      writeJsonAtomic(file, { version: 1, runs });
    },
  };
}

/** 끝난 Herdr 실행은 워크스페이스마다 이만큼만 목록에 남긴다. */
const KEEP_ENDED_HERDR_RUNS = 20;

function comspec(): string {
  const c = process.env['ComSpec'];
  if (c && isAbsolute(c)) return c;
  return join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'cmd.exe');
}

export class AgentManager {
  private readonly runs = new Map<string, Run>();
  private claudePath: string | null = null;
  private nodePath: string | null = null;
  private detected: () => void = () => undefined;
  /** detect()가 끝나면 풀린다. macOS는 로그인 셸 PATH를 읽은 뒤에 찾으므로 창을 띄운 뒤에 끝날 수 있다. */
  private readonly ready = new Promise<void>((r) => (this.detected = r));
  /** 워크스페이스별로 열려 있는 Herdr 화면 터미널 */
  private readonly views = new Map<string, string>();
  private saveTimer: NodeJS.Timeout | null = null;
  /**
   * runs.json에서 읽었지만 아직 Herdr에 묻지 않은 실행(null: 아직 읽지 않음). 저장할 때 그대로 남긴다:
   * Herdr를 쓸 수 없는 채로 켰거나 다시 켜는 중에 껐을 때 지난 실행을 목록에서 지우면 다음에 켜도 보이지 않는다.
   */
  private unrestored: SavedRun[] | null = null;
  /** 시작 중인 Herdr 실행(앱을 끌 때 기다렸다가 저장한다) */
  private readonly starting = new Set<Promise<void>>();
  /** 앱을 끄는 중: 새 실행을 받지 않고 구독·화면을 새로 열지 않는다. */
  private disposed = false;

  constructor(
    private readonly workspaces: WorkspaceManager,
    private readonly terminals: TerminalManager,
    private readonly hooks: HookReceiver,
    private readonly relayPath: string,
    private readonly onFile: (e: HookEvent & { signal: { kind: 'file' } }) => void,
    /** 없거나 쓸 수 없으면 node-pty(PtyRuntime)로만 실행한다. */
    private readonly herdr: HerdrHost | null = null,
    private readonly store: RunStore | null = null,
  ) {
    hooks.onEvent((e) => this.onHook(e));
  }

  async detect(): Promise<void> {
    try {
      [this.claudePath, this.nodePath] = await Promise.all([which('claude'), which('node')]);
    } finally {
      this.detected();
    }
  }

  /** claude·node 찾기가 끝날 때까지 기다린다(런타임 정보·에이전트 실행 전에). */
  whenReady(): Promise<void> {
    return this.ready;
  }

  get claudeAvailable(): boolean {
    return !!this.claudePath;
  }

  get hookRunner(): 'node' | 'electron' {
    return this.nodePath ? 'node' : 'electron';
  }

  /** 새 실행에 쓰는 런타임(화면의 런타임 정보) */
  get runtimeKind(): 'herdr' | 'pty' {
    return this.herdr?.available ? 'herdr' : 'pty';
  }

  private hookCommand(): string {
    const relay = this.relayPath.replace(/\\/g, '/');
    // `|| exit 0`: Cadora를 지운 뒤에도 이 hook이 실패로 끝나 Claude Code에 오류를 띄우지 않게 한다(bash·cmd 모두 동작).
    if (this.nodePath) return `node "${relay}" || exit 0`;
    // Node가 없으면 Electron의 내장 Node로 relay를 돌린다(Claude Code는 Windows에서 hook을 Git Bash로 실행한다).
    return `ELECTRON_RUN_AS_NODE=1 "${process.execPath.replace(/\\/g, '/')}" "${relay}" || exit 0`;
  }

  /** hook 설정을 넣는다. 성공하면 true(관찰 수준: hooks), 기존 파일이 깨져 있으면 false(관찰 수준: process). */
  private installHooks(root: string): boolean {
    const dir = join(root, '.claude');
    const file = join(dir, 'settings.local.json');
    const existing = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const merged = mergeHookSettings(existing, this.hookCommand());
    if (merged === null) return false;
    mkdirSync(dir, { recursive: true });
    if (merged !== existing) writeFileSync(file, merged, 'utf8');
    try {
      excludeFromGit(file);
    } catch {
      /* exclude 파일을 쓰지 못해도 실행은 계속한다 */
    }
    return true;
  }

  private readonly changeListeners: Array<(info: AgentRunInfo) => void> = [];

  /** 실행 상태가 바뀔 때마다(팀 실시간 동기화가 쓴다). */
  onChange(fn: (info: AgentRunInfo) => void): void {
    this.changeListeners.push(fn);
  }

  /** 모든 워크스페이스의 실행 */
  all(): AgentRunInfo[] {
    return [...this.runs.values()].map((r) => ({ ...r.info }));
  }

  private publish(run: Run): void {
    emit('agent:status', { ...run.info });
    for (const fn of this.changeListeners) {
      try {
        fn({ ...run.info });
      } catch {
        /* 듣는 쪽 오류는 실행에 영향을 주지 않는다 */
      }
    }
  }

  private setStatus(run: Run, status: AgentStatus): void {
    run.info.status = status;
    run.info.lastActivityAt = new Date().toISOString();
    this.publish(run);
    if (run.herdr) this.saveSoon();
  }

  // hook → 상태(API.md §4.3·§5.3). SessionStart는 대기, 입력(UserPromptSubmit)과 파일 변경은 작업 중이다.
  // SessionEnd는 /clear에서도 와서 상태를 바꾸지 않는다. '종료됨'은 프로세스가 끝날 때(onExit)만 정한다.
  // Herdr 실행은 상태를 Herdr에서만 받고 hook은 파일 변경만 쓴다.
  private onHook(e: HookEvent): void {
    const run = this.runs.get(e.runId);
    if (!run || run.ended) return;
    const s = e.signal;
    if (!run.herdr) this.setStatus(run, s.kind === 'status' ? s.status : 'working');
    if (s.kind === 'file') this.onFile({ ...e, signal: s });
  }

  async start(wsId: string, input: { tool: 'claude'; taskTitle: string }): Promise<AgentRunInfo> {
    if (this.disposed) throw new Error('Cadora를 끄는 중이에요.');
    if (input.tool !== 'claude') throw new Error('지금은 Claude Code만 실행할 수 있어요.');
    if (!this.claudePath) await this.ready; // 앱을 막 켠 직후: claude 찾기가 끝날 때까지
    if (!this.claudePath) throw new Error('Claude Code(claude)를 찾지 못했어요. 설치 후 Cadora를 다시 켜 주세요.');
    const taskTitle = validateName(input.taskTitle);
    const ws = this.workspaces.get(wsId);
    const runId = newId('run');
    const hooked = this.installHooks(ws.localPath);
    const observe = hooked ? 'hooks' : 'process';
    const token = hooked ? this.hooks.register(runId, wsId, ws.localPath) : '';
    const env = withWorkspaceEnv(baseEnv(), await this.workspaces.envValues(wsId));
    if (token) Object.assign(env, { CADORA_HOOK_URL: this.hooks.url, CADORA_HOOK_TOKEN: token, CADORA_RUN_ID: runId });
    // 저장소에 들어 있는 claude.cmd·claude.exe가 진짜 claude 대신 실행되지 않게 한다(맨 마지막에 넣어 덮어쓸 수 없게).
    if (process.platform === 'win32') setEnvVar(env, EXE_CWD_GUARD, '1');
    const now = new Date().toISOString();
    const run: Run = {
      info: { runId, wsId, tool: 'claude', taskTitle, termId: '', status: 'starting', observe, startedAt: now, lastActivityAt: now },
      ended: false,
    };
    this.runs.set(runId, run);
    if (this.herdr?.available) {
      const starting = this.startInHerdr(run, ws.localPath, env);
      this.starting.add(starting);
      try {
        await starting;
        this.publish(run);
        this.saveNow();
        this.prune(wsId);
        // 시작하는 동안 중지를 눌렀다: 창이 생겼으니 지금 멈춘다.
        if (run.stopRequested) await this.stop(runId);
        return { ...run.info };
      } catch (err) {
        if (this.disposed) {
          // 끄는 중에는 node-pty로 바꿔 띄우지 않는다.
          this.runs.delete(runId);
          this.hooks.unregister(runId);
          throw err;
        }
        // Herdr가 실패하면 이 실행은 node-pty로 띄운다(ARCHITECTURE §7.1 S2의 대체 경로).
        console.warn('[cadora] Herdr로 에이전트를 띄우지 못해 node-pty로 띄워요:', err instanceof Error ? err.message : String(err));
        run.herdr?.unwatch?.();
        run.herdr = undefined;
        run.info.observe = observe;
        run.info.termId = '';
      } finally {
        this.starting.delete(starting);
      }
    }
    const spawnSpec =
      process.platform === 'win32'
        ? { file: process.env['ComSpec'] || 'cmd.exe', args: ['/d', '/c', 'claude'] }
        : { file: this.claudePath, args: [] as string[] };
    let term: { termId: string };
    try {
      term = this.terminals.spawn({
        wsId,
        title: `Claude Code · ${taskTitle}`,
        kind: 'agent',
        runId,
        cwd: ws.localPath,
        env,
        ...spawnSpec,
        onExit: () => {
          run.ended = true;
          this.hooks.unregister(runId);
          this.setStatus(run, run.stopRequested ? 'stopped' : 'exited');
        },
      });
    } catch (err) {
      // 띄우지 못하면 '시작 중' 실행이 목록에 남지 않게 지우고, 발급한 hook 토큰도 거둔다.
      this.runs.delete(runId);
      this.hooks.unregister(runId);
      throw err;
    }
    run.info.termId = term.termId;
    this.publish(run);
    this.prune(wsId);
    // 시작하는 동안 중지를 눌렀다
    if (run.stopRequested && !run.ended) void this.terminals.stop(term.termId).catch(() => undefined);
    return { ...run.info };
  }

  /** Herdr 세션에 창을 만들어 claude를 띄우고, 상태를 구독하고, Herdr 화면을 연다. */
  private async startInHerdr(run: Run, cwd: string, env: Record<string, string>): Promise<void> {
    const herdr = this.herdr!;
    // 셸을 거치지 않고 바로 띄운다(PowerShell 실행 정책·프로필과 무관). Windows는 PtyRuntime과 같은 cmd /d /c claude.
    const command = process.platform === 'win32' ? [comspec(), '/d', '/c', 'claude'] : [this.claudePath!];
    const ref = await herdr.start({ wsId: run.info.wsId, cwd, env, command, label: `Claude Code · ${run.info.taskTitle}` });
    run.herdr = { ...ref };
    run.info.observe = 'herdr';
    // 끄는 중이거나 시작하는 동안 중지를 눌렀다: 구독·화면은 열지 않는다(저장·중지는 start가 한다).
    if (this.disposed || run.stopRequested) return;
    this.watchHerdr(run);
    try {
      run.info.termId = await this.openView(run);
    } catch {
      /* 화면은 '보기'로 다시 열 수 있다 */
    }
  }

  private watchHerdr(run: Run): void {
    if (!this.herdr || !run.herdr) return;
    run.herdr.unwatch?.();
    run.herdr.unwatch = this.herdr.watch(run.herdr, (e) => void this.onHerdrEvent(run, e));
  }

  private async onHerdrEvent(run: Run, e: HerdrPaneEvent): Promise<void> {
    if (run.ended) return;
    if (e.type === 'status') {
      const s = mapHerdrStatus(e.status);
      if (s && s !== run.info.status) this.setStatus(run, s);
      return;
    }
    if (e.type === 'closed') {
      // 창이 닫혔다: Cadora의 중지, 또는 사용자가 Herdr 화면에서 닫았다.
      this.endHerdr(run, 'stopped');
      void this.dropIfEmpty(run).catch(() => undefined);
      return;
    }
    // released(에이전트가 창에서 사라짐)·resync(다시 연결함)·gone(연결 못 함): Herdr에 지금 상태를 묻는다.
    await this.reconcile(run, e.type === 'gone');
  }

  private async reconcile(run: Run, rewatch: boolean): Promise<void> {
    const herdr = this.herdr;
    const ref = run.herdr;
    if (!herdr || !ref || run.ended) return;
    let st;
    try {
      st = await herdr.inspect(ref);
    } catch {
      // 잠깐 묻지 못했다. 구독이 끊긴 뒤(gone)라면 다음 이벤트가 오지 않으므로 조금 있다 다시 묻는다.
      if (rewatch) this.retryLater(run);
      return;
    }
    if (run.ended) return;
    this.clearRetry(run);
    if (!st.server || !st.pane) {
      this.endHerdr(run, run.stopRequested ? 'stopped' : 'exited');
      // 서버가 꺼졌으면 세션 폴더도 지운다: 남겨 두면 이 워크스페이스에서 다음에 시작할 때 Herdr가 지난 창 배치를
      // 셸로 되살려 세션이 비지 않는다. 서버가 있으면 빈 세션일 때만 끈다.
      void this.dropIfEmpty(run).catch(() => undefined);
      return;
    }
    if (!st.pane.alive) {
      // Claude Code가 스스로 끝났다. Herdr는 그 창에 셸을 다시 띄우므로 창을 닫고, 빈 세션이면 정리한다.
      this.endHerdr(run, 'exited');
      void herdr
        .close(ref)
        .then(() => this.dropIfEmpty(run))
        .catch(() => undefined);
      return;
    }
    const s = mapHerdrStatus(st.pane.status);
    if (s && s !== run.info.status) this.setStatus(run, s);
    if (rewatch) this.watchHerdr(run);
  }

  /** Herdr에 잠깐 묻지 못했다: 조금 있다(점점 길게, 최대 1분) 다시 묻고, 되면 다시 구독한다. */
  private retryLater(run: Run): void {
    if (run.ended || this.disposed || run.retry?.timer) return;
    const delay = Math.min((run.retry?.delay ?? 1000) * 2, 60_000);
    const timer = setTimeout(() => {
      if (run.retry) run.retry.timer = null;
      void this.reconcile(run, true);
    }, delay);
    timer.unref?.();
    run.retry = { timer, delay };
  }

  private clearRetry(run: Run): void {
    if (run.retry?.timer) clearTimeout(run.retry.timer);
    run.retry = undefined;
  }

  private endHerdr(run: Run, status: 'stopped' | 'exited'): void {
    if (run.ended) return;
    run.ended = true;
    this.clearRetry(run);
    run.herdr?.unwatch?.();
    this.hooks.unregister(run.info.runId);
    this.setStatus(run, status);
    this.saveNow();
  }

  /** Herdr 화면(TUI 클라이언트)을 워크스페이스의 터미널 탭으로 연다. 이미 열려 있으면 그 탭을 쓰고, 이 실행의 탭으로 옮긴다. */
  private async openView(run: Run): Promise<string> {
    const herdr = this.herdr;
    if (!herdr || !run.herdr) throw new Error('Herdr로 실행한 에이전트가 아니에요.');
    const wsId = run.info.wsId;
    await herdr.focus(run.herdr).catch(() => undefined);
    const cur = this.views.get(wsId);
    if (cur && this.terminals.get(cur)?.alive) {
      this.assignView(wsId, cur);
      return cur;
    }
    const cmd = herdr.viewCommand(run.herdr.session);
    const ws = this.workspaces.get(wsId);
    const term = this.terminals.spawn({
      wsId,
      title: 'Claude Code (Herdr)',
      kind: 'agent',
      cwd: ws.localPath,
      env: cmd.env,
      file: cmd.file,
      args: cmd.args,
      // 화면은 스스로 끝날 수 있다(ctrl+b q로 나가기, 서버 종료): 들어 있는 ConPTY에서는 그때 앱이 멈췄다(terminals.ts).
      systemConpty: true,
      onExit: () => {
        // 화면만 닫혔다(에이전트는 Herdr 안에서 계속 돈다).
        if (this.views.get(wsId) === term.termId) this.views.delete(wsId);
        for (const r of this.runs.values()) {
          if (r.info.termId === term.termId) {
            r.info.termId = '';
            this.publish(r);
          }
        }
      },
    });
    this.views.set(wsId, term.termId);
    this.assignView(wsId, term.termId);
    return term.termId;
  }

  /**
   * 이 실행의 창이 닫혔거나 닫는 중일 때: 세션에 남은 에이전트가 없으면 서버를 끄고 세션 폴더를 지운다.
   * 끄기 전에 그 워크스페이스의 Herdr 화면부터 닫는다(서버가 꺼져 화면이 스스로 끝나면 conhost.exe가 남는다, terminals.ts).
   */
  private dropIfEmpty(run: Run): Promise<void> {
    const herdr = this.herdr;
    const ref = run.herdr;
    if (!herdr || !ref) return Promise.resolve();
    return herdr.dropSessionIfEmpty(ref.session, [ref.paneId], () => this.closeView(run.info.wsId));
  }

  /** 워크스페이스의 Herdr 화면 터미널을 끈다(화면 기록은 남는다). */
  private async closeView(wsId: string): Promise<void> {
    const termId = this.views.get(wsId);
    if (!termId) return;
    this.views.delete(wsId);
    if (this.terminals.get(termId)?.alive) await this.terminals.stop(termId).catch(() => undefined);
  }

  private assignView(wsId: string, termId: string): void {
    for (const r of this.runs.values()) {
      if (r.herdr && !r.ended && r.info.wsId === wsId && r.info.termId !== termId) {
        r.info.termId = termId;
        this.publish(r);
      }
    }
  }

  /** '보기': 이 실행의 Herdr 화면을 연다(Cadora를 다시 켠 뒤 등). */
  async view(runId: string): Promise<{ termId: string }> {
    const run = this.runs.get(runId);
    if (!run?.herdr) throw new Error('Herdr로 실행한 에이전트가 아니에요.');
    if (run.ended) throw new Error('이미 끝난 실행이에요.');
    return { termId: await this.openView(run) };
  }

  /**
   * Cadora를 켤 때: 지난번에 저장한 Herdr 실행을 Herdr에 물어 아직 돌면 이어서 보여 주고(상태 구독), 끝났으면 '종료됨'으로 둔다.
   * 지워진 워크스페이스의 세션은 정리한다.
   */
  async restore(): Promise<void> {
    const herdr = this.herdr;
    if (!herdr?.available || !this.store) return;
    const pending = this.pendingSaved();
    for (const p of [...pending]) {
      if (this.disposed) return;
      if (!this.workspaces.has(p.wsId) && this.workspaces.loadFailed) continue; // 워크스페이스 목록을 읽지 못했다: 세션을 끄지 않고 그대로 둔다
      // 이 실행은 이제 아래에서 실행 목록(runs)으로 옮기거나 정리한다.
      pending.splice(pending.indexOf(p), 1);
      if (this.runs.has(p.runId)) continue;
      if (!this.workspaces.has(p.wsId)) {
        void herdr.removeSession(p.session).catch(() => undefined);
        continue;
      }
      const run: Run = {
        info: {
          runId: p.runId,
          wsId: p.wsId,
          tool: 'claude',
          taskTitle: p.taskTitle,
          termId: '',
          status: p.status,
          observe: 'herdr',
          startedAt: p.startedAt,
          lastActivityAt: p.lastActivityAt,
        },
        ended: false,
        herdr: { session: p.session, paneId: p.paneId, tabId: p.tabId },
      };
      this.runs.set(p.runId, run);
      const st = await herdr.inspect(run.herdr!).catch(() => undefined);
      // 묻는 동안 끄기 시작했거나, 사용자가 중지했거나, 워크스페이스를 지웠다.
      if (this.disposed) return;
      if (run.ended || this.runs.get(p.runId) !== run) continue;
      if (!st) {
        // 잠깐 묻지 못했다(서버가 느림 등): 끝난 것으로 보지 않고 저장한 상태로 보이다가 조금 있다 다시 묻는다.
        this.publish(run);
        this.retryLater(run);
        continue;
      }
      if (!st.server || !st.pane || !st.pane.alive) {
        // Cadora가 꺼져 있는 동안 끝났다(PC를 다시 켰으면 서버도 없다).
        run.ended = true;
        run.info.status = 'exited';
        const ref = run.herdr!;
        if (st.server && st.pane) void herdr.close(ref).then(() => this.dropIfEmpty(run)).catch(() => undefined);
        else void this.dropIfEmpty(run).catch(() => undefined);
        this.publish(run);
        continue;
      }
      const s = mapHerdrStatus(st.pane.status);
      if (s) run.info.status = s;
      else if (run.info.status === 'starting') run.info.status = 'idle';
      this.watchHerdr(run);
      this.publish(run);
    }
    this.saveNow();
  }

  private pendingSaved(): SavedRun[] {
    if (this.unrestored === null) this.unrestored = this.store ? this.store.load() : [];
    return this.unrestored;
  }

  /** 아직 도는 Herdr 실행을 저장한다(상태가 자주 바뀌므로 모아서). */
  private saveSoon(): void {
    if (!this.store || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 500);
  }

  private saveNow(): void {
    if (!this.store) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const live: SavedRun[] = [];
    for (const r of this.runs.values()) {
      if (!r.herdr || r.ended) continue;
      const { runId, wsId, taskTitle, status, startedAt, lastActivityAt } = r.info;
      live.push({ runId, wsId, taskTitle, status, startedAt, lastActivityAt, session: r.herdr.session, paneId: r.herdr.paneId, tabId: r.herdr.tabId });
    }
    // 아직 Herdr에 묻지 않은 지난 실행은 그대로 남긴다(Herdr를 쓸 수 없는 채로 켰거나 다시 켜는 중이다).
    for (const p of this.pendingSaved()) if (!this.runs.has(p.runId)) live.push(p);
    try {
      this.store.save(live);
    } catch (e) {
      console.warn('[cadora] 실행 목록을 저장하지 못했어요:', e instanceof Error ? e.message : String(e));
    }
  }

  /** 끝난 실행은 워크스페이스마다 최근 것만 남긴다(터미널 기록과 함께). */
  private prune(wsId: string): void {
    for (const termId of this.terminals.pruneExitedAgents(wsId)) {
      for (const [id, r] of this.runs) if (r.info.termId === termId && r.ended) this.runs.delete(id);
    }
    const endedHerdr = [...this.runs.values()].filter((r) => r.herdr && r.ended && r.info.wsId === wsId);
    for (const r of endedHerdr.slice(0, Math.max(0, endedHerdr.length - KEEP_ENDED_HERDR_RUNS))) this.runs.delete(r.info.runId);
  }

  async stop(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    if (!run.herdr && !run.info.termId) {
      // 아직 시작 중(Herdr 창·터미널을 띄우기 전): 시작이 끝나면 start가 바로 멈춘다.
      if (!run.ended) run.stopRequested = true;
      return;
    }
    if (run.herdr) {
      if (run.ended || !this.herdr) return;
      run.stopRequested = true;
      const ref = run.herdr;
      try {
        await this.herdr.close(ref);
      } catch {
        /* 서버가 이미 없으면 끝난 것으로 본다 */
      }
      this.endHerdr(run, 'stopped');
      void this.dropIfEmpty(run).catch(() => undefined);
      return;
    }
    if (!run.ended) run.stopRequested = true;
    await this.terminals.stop(run.info.termId);
  }

  list(wsId: string): AgentRunInfo[] {
    return [...this.runs.values()].filter((r) => r.info.wsId === wsId).map((r) => ({ ...r.info }));
  }

  /** 워크스페이스를 지울 때: 실행 기록을 지우고, 그 워크스페이스의 Herdr 세션을 끈다(그 안의 에이전트도 끝난다). */
  async forgetWorkspace(wsId: string): Promise<void> {
    for (const [id, r] of this.runs) {
      if (r.info.wsId === wsId) {
        this.hooks.unregister(id);
        this.clearRetry(r);
        r.herdr?.unwatch?.();
        this.runs.delete(id);
      }
    }
    this.saveNow();
    // 화면부터 닫고 서버를 끈다(dropIfEmpty와 같은 이유).
    await this.closeView(wsId);
    if (this.herdr?.available) await this.herdr.removeSession(sessionName(wsId)).catch(() => undefined);
  }

  /**
   * 앱을 끌 때: 시작 중인 Herdr 실행은 (최대 waitMs) 기다렸다가 저장하고, 구독만 끊는다. Herdr 서버와 에이전트는 계속 돈다(FR-04).
   * 기다리지 않으면 창은 Herdr에 생겼는데 실행 목록에는 없어 다음에 켜도 보이지 않을 수 있다.
   */
  async dispose(waitMs = 3000): Promise<void> {
    this.disposed = true;
    if (this.starting.size) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.allSettled([...this.starting]), new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
      clearTimeout(timer);
    }
    this.saveNow();
    for (const r of this.runs.values()) {
      this.clearRetry(r);
      r.herdr?.unwatch?.();
    }
  }
}
