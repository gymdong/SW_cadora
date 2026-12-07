/**
 * TerminalManager(#28, FR-03): node-pty(ConPTY) 터미널.
 * - 워크스페이스 폴더에서 PowerShell을 띄우고, 허용 목록 환경변수 + 그 워크스페이스 환경변수만 넘긴다.
 * - 종료는 스파이크 #20 결과대로 "프로세스 트리 종료(taskkill /T /F) → pty.kill()"로 한다.
 *   taskkill만 하면 의사 콘솔(conhost)이 남고, pty.kill()은 콘솔에 붙은 프로세스만 끈다.
 * - Windows는 node-pty에 들어 있는 ConPTY(conpty.dll·OpenConsole.exe)를 쓴다(useConptyDll).
 *   Windows 기본 ConPTY는 터미널을 닫거나 셸이 끝날 때마다 conhost.exe가 하나씩 앱을 끌 때까지 남았다
 *   (40번 열고 닫으면 40개). 들어 있는 ConPTY는 같은 순서로 닫아도, 셸이 스스로 끝나도 남지 않는다.
 *   DLL을 불러오지 못하면(백신이 막는 등) 기본 ConPTY로 띄운다.
 * - 단, Herdr 화면(TUI 클라이언트)은 Windows 기본 ConPTY로 띄운다(systemConpty). 들어 있는 ConPTY에서는 Herdr 클라이언트가
 *   스스로 끝날 때(ctrl+b q로 나가기, Herdr 서버 종료) 앱의 메인 스레드가 멈춰 화면과 IPC가 모두 응답하지 않았다(0.5.0 개발 중, 매번).
 *   셸·Claude Code가 스스로 끝날 때는 멈추지 않았고, 기본 ConPTY에서는 나가기·서버 종료·워크스페이스 삭제 모두 멈추지 않았다.
 *   기본 ConPTY는 프로세스가 살아 있을 때 pty.kill()로 닫는다(kill). node-pty(1.2.0-beta.19)는 프로세스가 먼저 끝나면
 *   의사 콘솔을 닫지 않아 conhost.exe가 앱을 끌 때까지 남았다(화면을 닫을 때마다 하나씩). 스스로 끝난 화면(나가기, 밖에서 끈 서버)의
 *   conhost는 앱을 끌 때까지 남는다: Cadora가 서버를 끌 때는 화면부터 닫는다(agents.ts closeView).
 * - node-pty(1.1.0, 1.2.0-beta.19)는 useConptyDll일 때 출력 중계 Worker(스레드 하나·약 11MB)를 끝내지 않는 경우가 있다
 *   (셸이 스스로 끝났을 때, 셸을 먼저 끈 뒤 kill()해서 출력이 더 오지 않을 때). 그래서 닫거나 끝나면 직접 끝낸다(releaseConout).
 * - 앱을 끌 때는 터미널을 끈 뒤 node-pty가 종료를 알릴 때까지 기다린다(disposeAll). 알림이 오기 전에 앱 프로세스가 끝나면
 *   Windows에서 Electron이 0xC0000409로 비정상 종료했다(0.4.1, 터미널 2개 이상에서 매번). 프로세스 트리는 그때 한꺼번에 끈다
 *   (하나씩 끄면 터미널 20개에서 3초를 넘겨 같은 비정상 종료가 났다, 0.5.0).
 * - pty는 하나씩 닫고, Windows에서는 셸 종료 알림을 받은 뒤에 닫는다(kill). node-pty 1.1.0(Windows)은 셸이 끝나면 다른 스레드에서
 *   프로세스 핸들을 닫고 내부 목록에서 지우는데(잠금 없음), 그 사이에 pty.kill()이 같은 목록을 읽거나 여러 셸이 한꺼번에
 *   끝나면 앱이 드물게 비정상 종료(0xC0000005)했다(터미널 4개를 한꺼번에 끌 때 14번 중 1번).
 *   셸이 스스로 끝나는 순간 다른 터미널의 크기를 바꾸거나 새 터미널을 띄워도 같았다(경합 시험: 1.1.0은 11번 중 5번).
 *   1.2.0-beta.19는 이 목록에 잠금을 넣어 고쳤다(같은 시험 20번 중 0번). 그래서 그 버전을 쓰고, 하나씩 닫는 것은 그대로 둔다.
 *   macOS·Linux는 기다리지 않는다: 대화형 셸은 SIGTERM을 무시해서 pty.kill()(SIGHUP)을 불러야 끝난다.
 * - 새 터미널은 화면이 마지막으로 알려 준 크기로 띄운다. 100x28로 띄우고 나중에 줄이면 Claude Code가 처음 그린 화면이
 *   좁은 터미널에서 줄바꿈되어 깨졌다. 화면은 터미널이 하나도 없을 때도 터미널 자리 크기를 알려 준다(setSize).
 *   그래서 앱을 켠 뒤 처음 여는 터미널도 화면 크기로 뜬다(전에는 100x28로 떴다가 줄어 첫 프롬프트가 깨졌다).
 * - 출력은 16ms 단위로 묶어 화면에 보내고, 다시 그릴 때를 위해 최근 출력 일부를 보관한다.
 *   보관은 조각 배열로 해서 출력이 올 때마다 20만 자를 복사하지 않는다.
 */
import { execFile } from 'node:child_process';
import * as pty from 'node-pty';
import type { TerminalInfo } from '../shared/bridge';
import { emit } from './events';
import { userShell } from './shell-path';
import { newId } from './workspaces';

const BACKLOG_LIMIT = 200_000;
/** 셸을 끈 뒤 pty.kill() 전에 종료 알림을 기다리는 최대 시간(터미널 하나). */
export const KILL_EXIT_WAIT_MS = 1000;
/** 앱을 끌 때 터미널 정리에 쓰는 최대 시간. index.ts의 종료 정리 전체 제한(5초) 안에 들어가야 한다. */
export const QUIT_EXIT_WAIT_MS = 3000;
/** 화면이 아직 크기를 알려 주지 않았을 때 새 터미널 크기. */
const DEFAULT_SIZE = { cols: 100, rows: 28 };
/** 끝난 에이전트 터미널은 워크스페이스마다 이만큼만 남긴다(나머지는 오래된 것부터 닫는다). */
export const KEEP_EXITED_AGENT_TERMINALS = 20;

/** 최근 출력: 조각 배열 + 전체 길이. 앞쪽 조각을 버려서 BACKLOG_LIMIT 안팎으로 유지한다. */
export class Backlog {
  private chunks: string[] = [];
  private size = 0;

  constructor(private readonly limit = BACKLOG_LIMIT) {}

  push(data: string): void {
    if (!data) return;
    this.chunks.push(data);
    this.size += data.length;
    while (this.chunks.length > 1 && this.size - this.chunks[0]!.length >= this.limit) this.size -= this.chunks.shift()!.length;
    // 아주 작은 조각이 많이 쌓이면 한 번 합쳐 둔다(배열 길이도 제한).
    if (this.chunks.length > 1024) {
      const joined = this.text();
      this.chunks = [joined];
      this.size = joined.length;
    }
  }

  text(): string {
    const s = this.chunks.join('');
    return s.length > this.limit ? s.slice(-this.limit) : s;
  }
}

interface Term {
  info: TerminalInfo;
  proc: pty.IPty;
  backlog: Backlog;
  pending: string;
  flushTimer: NodeJS.Timeout | null;
  onExit?: (code: number) => void;
  /** Windows 기본 ConPTY로 띄웠다(닫는 순서가 다르다, kill). */
  systemConpty: boolean;
  /** 앱을 끌 때 프로세스 트리를 이미 한꺼번에 껐다(disposeAll). kill에서 다시 끄지 않는다. */
  treeKilled?: boolean;
}

export interface SpawnSpec {
  wsId: string;
  title: string;
  kind: 'shell' | 'agent';
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  runId?: string;
  onExit?: (code: number) => void;
  /** Windows: 들어 있는 ConPTY(conpty.dll) 대신 Windows 기본 ConPTY로 띄운다(Herdr 화면, 위 설명). */
  systemConpty?: boolean;
}

export function defaultShell(): { file: string; args: string[] } {
  if (process.platform === 'win32') return { file: 'powershell.exe', args: ['-NoLogo'] };
  return { file: userShell() ?? '/bin/bash', args: ['-l'] };
}

export function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    // node-pty 1.2.0-beta(Windows)는 출력 연결이 끝난 뒤에 pid를 채운다. 그 전(0)에 닫으면 끌 프로세스를 모르니 넘어간다
    // (PID 0은 Windows의 System Idle Process이고, macOS·Linux의 process.kill(0)은 앱 자신의 프로세스 그룹이다).
    if (!Number.isInteger(pid) || pid <= 0) {
      resolve();
      return;
    }
    if (process.platform !== 'win32') {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* 이미 끝났다 */
        }
      }
      resolve();
      return;
    }
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

/**
 * 출력 중계 Worker를 끝낸다(node-pty 내부 필드, 1.1.0·1.2.0-beta.19 같음. 버전이 바뀌어 없으면 아무것도 하지 않는다).
 * dispose()는 남은 출력을 1초 기다린 뒤 Worker를 끝내고, 여러 번 불려도 된다.
 */
export function releaseConout(proc: pty.IPty): void {
  const agent = (proc as unknown as { _agent?: { _conoutSocketWorker?: { dispose?: () => void } } })._agent;
  try {
    agent?._conoutSocketWorker?.dispose?.();
  } catch {
    /* 이미 끝났다 */
  }
}

/**
 * node-pty(Windows ConPTY)가 프로세스 종료를 네이티브 쪽에서 알렸는지 본다(내부 필드 `_exitCode`, 1.1.0·1.2.0-beta.19 같음).
 * 화면용 onExit는 출력 파이프가 닫힐 때 오므로 네이티브 알림보다 먼저 올 수 있어 둘 다 본다.
 * 이 구조가 없으면(macOS·Linux, 다른 버전) 기다릴 것이 없다고 본다.
 */
export function nativeExitDelivered(proc: pty.IPty): boolean {
  const agent = (proc as unknown as { _agent?: { _exitCode?: number; _$onProcessExit?: unknown } })._agent;
  if (!agent || typeof agent._$onProcessExit !== 'function') return true;
  return agent._exitCode !== undefined;
}

/** node-pty(Windows)가 네이티브 쪽에서 알린 종료 코드(내부 필드 `_exitCode`). 아직 없거나 구조가 다르면 undefined. */
export function nativeExitCode(proc: pty.IPty): number | undefined {
  const agent = (proc as unknown as { _agent?: { _exitCode?: number } })._agent;
  return typeof agent?._exitCode === 'number' ? agent._exitCode : undefined;
}

/** 화면용 onExit와 네이티브 종료 알림이 모두 왔다. */
function exitSettled(t: Term): boolean {
  return !t.info.alive && nativeExitDelivered(t.proc);
}

/** 이 pty의 프로세스가 끝났다는 것을 안다: 네이티브 종료 알림(Windows, node-pty 내부) 또는 화면용 onExit. */
function knownExited(t: Term): boolean {
  const agent = (t.proc as unknown as { _agent?: { _exitCode?: number; _$onProcessExit?: unknown } })._agent;
  const native = !!agent && typeof agent._$onProcessExit === 'function' && agent._exitCode !== undefined;
  return native || !t.info.alive;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** cond가 참이 되거나 ms가 지날 때까지 기다린다. */
async function waitUntil(cond: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await delay(20);
}

function spawnPty(spec: SpawnSpec, size: { cols: number; rows: number }): pty.IPty {
  const options = { name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd: spec.cwd, env: spec.env };
  if (process.platform !== 'win32' || spec.systemConpty) return pty.spawn(spec.file, spec.args, options);
  try {
    return pty.spawn(spec.file, spec.args, { ...options, useConptyDll: true });
  } catch {
    return pty.spawn(spec.file, spec.args, options);
  }
}

export class TerminalManager {
  private readonly terms = new Map<string, Term>();
  /** runHidden으로 띄운, 아직 다 닫지 않은 pty(앱을 끌 때 종료 알림을 기다린다). */
  private readonly hidden = new Set<pty.IPty>();
  /** 화면이 마지막으로 알려 준 터미널 크기. 터미널은 모두 같은 자리에 그려져서 새 터미널도 이 크기다. */
  private size = { ...DEFAULT_SIZE };

  spawn(spec: SpawnSpec): TerminalInfo {
    const size = { ...this.size };
    const proc = spawnPty(spec, size);
    const info: TerminalInfo = {
      termId: newId('term'),
      wsId: spec.wsId,
      title: spec.title,
      kind: spec.kind,
      runId: spec.runId,
      alive: true,
      cols: size.cols,
      rows: size.rows,
    };
    const term: Term = { info, proc, backlog: new Backlog(), pending: '', flushTimer: null, onExit: spec.onExit, systemConpty: process.platform === 'win32' && !!spec.systemConpty };
    this.terms.set(info.termId, term);
    const flush = () => {
      if (term.flushTimer) clearTimeout(term.flushTimer);
      term.flushTimer = null;
      const chunk = term.pending;
      term.pending = '';
      if (chunk) emit('terminal:data', { termId: info.termId, data: chunk });
    };
    proc.onData((data) => {
      term.backlog.push(data);
      term.pending += data;
      if (!term.flushTimer) term.flushTimer = setTimeout(flush, 16);
    });
    proc.onExit(({ exitCode }) => {
      info.alive = false;
      releaseConout(proc);
      // 아직 묶어 두고 보내지 않은 마지막 출력을 먼저 보내고 종료 표시를 붙인다.
      flush();
      const tail = `\r\n\x1b[90m[프로세스 종료 · 코드 ${exitCode}]\x1b[0m\r\n`;
      term.backlog.push(tail);
      emit('terminal:data', { termId: info.termId, data: tail });
      this.publish(spec.wsId);
      term.onExit?.(exitCode);
    });
    this.publish(spec.wsId);
    return { ...info };
  }

  /**
   * 화면에 보이지 않는 짧은 프로세스를 pty로 실행하고, 끝나면 종료 코드를 돌려준다(timeoutMs가 지나면 실패).
   * Windows의 node-pty는 핸들을 물려주지 않고 프로세스를 만든다(bInheritHandles=false): 오래 도는 프로세스를 Cadora의
   * 소켓·파일 핸들 없이 띄울 때 쓴다(herdr.ts, resources/herdr-launch.cjs). 프로세스 트리는 끄지 않는다:
   * 띄운 쪽은 끝나도, 그 프로세스가 분리해서 띄운 서버는 계속 돌아야 한다.
   */
  runHidden(spec: { file: string; args: string[]; cwd: string; env: Record<string, string> }, timeoutMs = 15000): Promise<number> {
    const proc = spawnPty({ ...spec, wsId: '', title: '', kind: 'shell' }, { cols: 80, rows: 24 });
    this.hidden.add(proc);
    const close = () => {
      try {
        proc.kill();
      } catch {
        /* 이미 닫혔다 */
      }
    };
    // 끝났으면 네이티브 종료 알림을 기다린 뒤 pty를 닫고, 멈춰 있으면 먼저 닫고 알림을 기다린다.
    const release = (hung: boolean) => {
      if (hung) close();
      void waitUntil(() => nativeExitDelivered(proc), KILL_EXIT_WAIT_MS).then(() => {
        if (!hung) close();
        releaseConout(proc);
        this.hidden.delete(proc);
      });
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        release(true);
        reject(new Error('시간 안에 끝나지 않았어요.'));
      }, timeoutMs);
      proc.onData(() => undefined);
      proc.onExit(({ exitCode }) => {
        clearTimeout(timer);
        releaseConout(proc);
        if (typeof exitCode === 'number') {
          release(false);
          resolve(exitCode);
          return;
        }
        // Windows: 화면용 onExit는 출력 파이프가 닫힐 때 와서, 네이티브 종료 알림보다 먼저 오면 종료 코드가 아직 없다(undefined).
        // 그러면 네이티브 알림을 기다려 그 값을 쓴다. 끝내 모르면 -1(실패로 본다).
        void waitUntil(() => nativeExitDelivered(proc), KILL_EXIT_WAIT_MS).then(() => {
          const code = nativeExitCode(proc);
          release(false);
          resolve(code ?? -1);
        });
      });
    });
  }

  private publish(wsId: string): void {
    emit('terminal:list', { wsId, terminals: this.list(wsId) });
  }

  list(wsId: string): TerminalInfo[] {
    return [...this.terms.values()].filter((t) => t.info.wsId === wsId).map((t) => ({ ...t.info }));
  }

  get(termId: string): TerminalInfo | null {
    const t = this.terms.get(termId);
    return t ? { ...t.info } : null;
  }

  write(termId: string, data: string): void {
    const t = this.terms.get(termId);
    if (t && t.info.alive) t.proc.write(data);
  }

  resize(termId: string, cols: number, rows: number): void {
    const t = this.terms.get(termId);
    if (t) {
      this.size = { cols, rows };
      t.info.cols = cols;
      t.info.rows = rows;
    }
    if (t && t.info.alive) {
      try {
        t.proc.resize(cols, rows);
      } catch {
        /* 종료 직후 resize는 무시한다 */
      }
    }
  }

  /** 화면이 알려 준 터미널 자리 크기. 다음에 띄우는 터미널이 이 크기로 뜬다(떠 있는 터미널은 resize로 맞춘다). */
  setSize(cols: number, rows: number): void {
    this.size = { cols, rows };
  }

  backlog(termId: string): string {
    return this.terms.get(termId)?.backlog.text() ?? '';
  }

  /** 끝난 에이전트 터미널을 워크스페이스마다 keep개만 남기고 오래된 것부터 닫는다. 닫은 termId를 돌려준다. */
  pruneExitedAgents(wsId: string, keep = KEEP_EXITED_AGENT_TERMINALS): string[] {
    const exited = [...this.terms.values()].filter((t) => t.info.wsId === wsId && t.info.kind === 'agent' && !t.info.alive);
    const drop = exited.slice(0, Math.max(0, exited.length - keep)).map((t) => t.info.termId);
    for (const id of drop) this.terms.delete(id);
    if (drop.length) this.publish(wsId);
    return drop;
  }

  /** 트리 종료 → pty 닫기 → 목록에서 뺀다. until: 종료 알림을 기다릴 수 있는 마지막 시각(앱 종료용). */
  async close(termId: string, until = Infinity): Promise<void> {
    const t = this.terms.get(termId);
    if (!t) return;
    if (t.info.alive) await this.kill(t, until);
    this.terms.delete(termId);
    this.publish(t.info.wsId);
  }

  /** 프로세스만 끄고 화면 기록은 남긴다(에이전트 종료). */
  async stop(termId: string): Promise<void> {
    const t = this.terms.get(termId);
    if (t && t.info.alive) await this.kill(t);
  }

  /** pty를 닫는 작업 줄: 여러 터미널을 한꺼번에 닫아도 하나씩 닫는다(위 설명). */
  private killing: Promise<void> = Promise.resolve();

  /**
   * 프로세스 트리 종료 → (Windows) 종료 알림(최대 KILL_EXIT_WAIT_MS, until까지) → pty.kill().
   * 기본 ConPTY(systemConpty)는 반대로 pty.kill()로 의사 콘솔부터 닫고(프로세스도 끝난다), 끝나지 않을 때만 트리로 끈다(위 설명).
   */
  private kill(t: Term, until = Infinity): Promise<void> {
    const run = this.killing.then(async () => {
      // 줄을 기다리는 동안 이미 끝났다(중지 뒤 탭 닫기처럼 같은 터미널을 두 번 끄는 등). 끝난 pid는 다른 프로그램이
      // 다시 쓸 수 있으므로 트리로 끄지 않는다. 기본 ConPTY의 pty.kill()도 그 pid의 콘솔에 붙은 프로세스를 끄므로 부르지 않는다.
      if (knownExited(t)) {
        releaseConout(t.proc);
        return;
      }
      const wait = () => Math.max(0, Math.min(KILL_EXIT_WAIT_MS, until - Date.now()));
      if (t.systemConpty) {
        try {
          t.proc.kill();
        } catch {
          /* 이미 닫혔다 */
        }
        await waitUntil(() => nativeExitDelivered(t.proc), wait());
        // 끝났다는 알림이 왔으면 트리로 끄지 않는다(끝난 pid는 다른 프로세스가 다시 쓸 수 있다).
        if (!nativeExitDelivered(t.proc)) await killTree(t.proc.pid);
        releaseConout(t.proc);
        return;
      }
      if (!t.treeKilled) await killTree(t.proc.pid);
      if (process.platform === 'win32') await waitUntil(() => exitSettled(t), wait());
      try {
        t.proc.kill();
      } catch {
        /* 이미 닫혔다 */
      }
      releaseConout(t.proc);
    });
    this.killing = run.catch(() => undefined);
    return run;
  }

  async closeWorkspace(wsId: string): Promise<void> {
    await Promise.all([...this.terms.values()].filter((t) => t.info.wsId === wsId).map((t) => this.close(t.info.termId)));
  }

  /**
   * 앱 종료: 모든 터미널을 끄고, node-pty가 종료를 알릴 때까지(화면용 onExit와 네이티브 알림 모두) 기다린다(전체 최대 waitMs).
   * 실행 중에 닫을 때는 앱이 계속 돌아서 알림이 나중에 와도 되지만, 끄는 중에는 알림이 오기 전에 프로세스가 끝나면 안 된다.
   */
  async disposeAll(waitMs = QUIT_EXIT_WAIT_MS): Promise<void> {
    const until = Date.now() + waitMs;
    const all = [...this.terms.values()];
    if (process.platform === 'win32') {
      // 셸·에이전트의 프로세스 트리는 먼저 한꺼번에 끈다. 하나씩 끄면 터미널마다 0.2초쯤 걸려 많을 때(20개) 시간 안에 다 끄지
      // 못하고, 종료 알림이 오기 전에 앱이 끝나 0xC0000409로 비정상 종료했다. pty를 닫는 것(kill)은 그대로 하나씩 한다.
      const live = all.filter((t) => t.info.alive && !t.systemConpty && !knownExited(t));
      for (const t of live) t.treeKilled = true;
      await Promise.all(live.map((t) => killTree(t.proc.pid)));
    }
    await Promise.all(all.map((t) => this.close(t.info.termId, until)));
    await waitUntil(() => all.every(exitSettled) && this.hidden.size === 0, Math.max(0, until - Date.now()));
  }
}
