/**
 * AgentManager(#28·#35, FR-11·13): Claude Code를 워크스페이스 폴더에서 실행하고 상태를 hook으로 받는다(PtyRuntime, API.md §5.4).
 * - 실행마다 run ID와 토큰을 새로 만들고, 환경변수(CADORA_HOOK_*)로 넘긴다. 토큰은 화면에 보내지 않는다.
 * - 워크스페이스 폴더의 .claude/settings.local.json에 Cadora hook을 합쳐 넣는다(기존 설정은 보존).
 *   이 파일은 그 폴더가 속한 git 저장소의 info/exclude에 추가해 커밋되지 않게 한다(API.md §4.1).
 *   워크스페이스가 저장소의 하위 폴더여도 저장소 맨 위를 찾아 그 기준 경로로 넣는다.
 * - Windows에서는 cmd.exe로 claude를 띄운다. cmd.exe는 실행 파일을 PATH보다 현재 폴더(워크스페이스)에서 먼저 찾아서,
 *   저장소에 claude.cmd가 들어 있으면 진짜 Claude Code 대신 그 파일이 실행된다. 그래서 NoDefaultCurrentDirectoryInExePath를
 *   항상 넣는다(워크스페이스 환경변수로 바꿀 수 없다).
 * - 작업 제목은 Cadora의 메타데이터일 뿐 명령줄로 넘기지 않는다(명령 주입 방지). 프롬프트는 사용자가 터미널에 직접 입력한다.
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
import { newId, validateName, type WorkspaceManager } from './workspaces';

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
}

export class AgentManager {
  private readonly runs = new Map<string, Run>();
  private claudePath: string | null = null;
  private nodePath: string | null = null;
  private detected: () => void = () => undefined;
  /** detect()가 끝나면 풀린다. macOS는 로그인 셸 PATH를 읽은 뒤에 찾으므로 창을 띄운 뒤에 끝날 수 있다. */
  private readonly ready = new Promise<void>((r) => (this.detected = r));

  constructor(
    private readonly workspaces: WorkspaceManager,
    private readonly terminals: TerminalManager,
    private readonly hooks: HookReceiver,
    private readonly relayPath: string,
    private readonly onFile: (e: HookEvent & { signal: { kind: 'file' } }) => void,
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

  private publish(run: Run): void {
    emit('agent:status', { ...run.info });
  }

  private setStatus(run: Run, status: AgentStatus): void {
    run.info.status = status;
    run.info.lastActivityAt = new Date().toISOString();
    this.publish(run);
  }

  // hook → 상태(API.md §4.3·§5.3). SessionStart는 대기, 입력(UserPromptSubmit)과 파일 변경은 작업 중이다.
  // SessionEnd는 /clear에서도 와서 상태를 바꾸지 않는다. '종료됨'은 프로세스가 끝날 때(onExit)만 정한다.
  private onHook(e: HookEvent): void {
    const run = this.runs.get(e.runId);
    if (!run || run.ended) return;
    const s = e.signal;
    this.setStatus(run, s.kind === 'status' ? s.status : 'working');
    if (s.kind === 'file') this.onFile({ ...e, signal: s });
  }

  async start(wsId: string, input: { tool: 'claude'; taskTitle: string }): Promise<AgentRunInfo> {
    if (input.tool !== 'claude') throw new Error('지금은 Claude Code만 실행할 수 있어요.');
    if (!this.claudePath) await this.ready; // 앱을 막 켠 직후: claude 찾기가 끝날 때까지
    if (!this.claudePath) throw new Error('Claude Code(claude)를 찾지 못했어요. 설치 후 Cadora를 다시 켜 주세요.');
    const taskTitle = validateName(input.taskTitle);
    const ws = this.workspaces.get(wsId);
    const runId = newId('run');
    const observe = this.installHooks(ws.localPath) ? 'hooks' : 'process';
    const token = observe === 'hooks' ? this.hooks.register(runId, wsId, ws.localPath) : '';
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
    return { ...run.info };
  }

  /** 끝난 실행은 워크스페이스마다 최근 것만 남긴다(터미널 기록과 함께). */
  private prune(wsId: string): void {
    for (const termId of this.terminals.pruneExitedAgents(wsId)) {
      for (const [id, r] of this.runs) if (r.info.termId === termId && r.ended) this.runs.delete(id);
    }
  }

  async stop(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    if (!run.ended) run.stopRequested = true;
    await this.terminals.stop(run.info.termId);
  }

  list(wsId: string): AgentRunInfo[] {
    return [...this.runs.values()].filter((r) => r.info.wsId === wsId).map((r) => ({ ...r.info }));
  }

  forgetWorkspace(wsId: string): void {
    for (const [id, r] of this.runs) {
      if (r.info.wsId === wsId) {
        this.hooks.unregister(id);
        this.runs.delete(id);
      }
    }
  }
}
