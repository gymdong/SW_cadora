/**
 * HerdrRuntime(API.md §5.2, FR-04·FR-11): Claude Code를 워크스페이스별 Herdr 세션 안에서 띄운다.
 * Cadora를 닫아도 Herdr 서버와 에이전트는 계속 돌고, 다시 켜면 이어서 보여 준다.
 * - 실행 파일은 설치판 resources/herdr에 들어 있다(scripts/fetch-herdr.mjs가 버전·SHA-256을 고정해 내려받는다. Apache-2.0).
 *   Windows는 userData로 복사해서 실행한다. 계속 도는 서버가 설치 폴더의 파일을 잡고 있으면 Cadora 업데이트·제거가 막힌다.
 * - 설정은 Cadora 전용 파일(HERDR_CONFIG_PATH)이다. 새 버전 확인과 감지 규칙 내려받기를 끈다(Herdr가 네트워크를 쓰지 않는다).
 * - 세션은 워크스페이스마다 하나(cadora-<wsId>)다. 에이전트는 셸을 거치지 않고 바로 띄운다(layout.apply의 command).
 *   환경변수(비밀값 포함)는 소켓 요청으로만 넘긴다. 명령줄에 남지 않고, Herdr는 이 값을 디스크(session.json)에 쓰지 않는다(0.9.5에서 확인).
 * - 소켓은 요청마다 새로 연결한다(응답 뒤 서버가 닫는다). 구독만 연결을 유지한다.
 *   Windows는 named pipe이고, 같은 Windows 계정의 프로세스만 연결할 수 있다(Herdr 문서).
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, constants, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { basename, join, posix, win32 } from 'node:path';
import type { AgentStatus } from '../shared/bridge';
import { baseEnv } from './env';

/** Cadora가 쓰는 Herdr 설정. 켤 때마다 이 내용으로 맞춘다. */
export const HERDR_CONFIG = `# Cadora가 Herdr를 띄울 때 쓰는 설정이에요. Cadora를 켤 때마다 이 내용으로 다시 써요.
onboarding = false

[update]
# herdr.dev에 새 버전과 감지 규칙을 묻지 않는다. Cadora가 버전을 고정해서 함께 배포한다.
version_check = false
manifest_check = false

[ui]
sidebar_start_collapsed = true
# 한글 입력기(IME) 조합 글자가 입력 자리에 뜨게 실제 커서를 쓴다(Windows 기본 auto는 커서를 그려서 조합 창이 엉뚱한 곳에 뜬다).
host_cursor = "native"

[ui.sound]
enabled = false

[session]
resume_agents_on_restore = false

[experimental]
# Claude Code는 커서를 숨기고 직접 그린다: 숨긴 커서 자리도 바깥 터미널에 알려 한글 조합 창이 입력 자리를 따라가게 한다.
reveal_hidden_cursor_for_cjk_ime = true
cjk_ime_agents = ["claude"]
`;

export interface SnapshotPane {
  pane_id?: string;
  agent?: string | null;
  cwd?: string | null;
}

/**
 * 세션에 남은 창이 모두 "끝난" 창인지: 지금 닫는 창(closing)이거나, Herdr가 스스로 만든 빈 셸이다.
 * Herdr는 화면(클라이언트)이 붙어 있는 동안 마지막 작업공간이 닫히면 서버 폴더(serverCwd)에서 셸 작업공간을 새로 만든다.
 * Cadora가 만든 창은 워크스페이스 폴더에서 뜨고, 사용자가 화면에서 연 창도 그 폴더를 따른다(new_cwd = follow).
 */
export function sessionIsIdle(panes: SnapshotPane[], closing: string[], serverCwd: string, platform: NodeJS.Platform = process.platform): boolean {
  const norm = (p: string) => {
    const r = (platform === 'win32' ? win32 : posix).resolve(p).replace(/[\\/]+$/, '');
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  const home = norm(serverCwd);
  return panes.every((p) => closing.includes(String(p.pane_id)) || (!p.agent && typeof p.cwd === 'string' && norm(p.cwd) === home));
}

/** API.md §5.3: Herdr 상태를 Cadora 상태로 바꾼다. unknown은 알려 주는 것이 없어서 상태를 바꾸지 않는다(null). */
export function mapHerdrStatus(status: string | null | undefined): AgentStatus | null {
  switch (status) {
    case 'working':
      return 'working';
    case 'blocked':
      return 'waiting';
    case 'done':
      return 'done';
    case 'idle':
      return 'idle';
    default:
      return null;
  }
}

export const sessionName = (wsId: string): string => `cadora-${wsId}`;

/** status --json의 socket 값을 연결할 주소로 바꾼다(Windows는 named pipe). */
export function socketAddress(socket: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || socket.startsWith('\\\\.\\pipe\\')) return socket;
  return `\\\\.\\pipe\\${socket}`;
}

interface ProcessInfo {
  name?: string;
  argv?: string[];
}

/** 창의 프로세스가 Claude Code(또는 그것을 띄운 cmd /c claude)인지. 에이전트가 끝나면 Herdr가 그 창에 셸을 다시 띄운다. */
export function looksLikeClaude(p: ProcessInfo): boolean {
  const base = (s: string) => basename(s.replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd)$/, '');
  const name = base(p.name ?? p.argv?.[0] ?? '');
  if (name === 'claude') return true;
  const argv = p.argv ?? [];
  if (name === 'cmd') {
    const i = argv.findIndex((a) => /^\/[ck]$/i.test(a));
    return i >= 0 && base(argv[i + 1] ?? '') === 'claude';
  }
  if (name === 'node' || name === 'bun') return argv.slice(1).some((a) => base(a) === 'claude' || /[\\/]@anthropic-ai[\\/]claude-code[\\/]/.test(a));
  return false;
}

export class HerdrError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Herdr의 없음 오류(pane_not_found·tab_not_found·workspace_not_found 등) */
const isNotFound = (e: unknown) => /(^|_)not_found$/.test(String((e as { code?: string } | null)?.code ?? ''));

const isGone = (e: unknown) => {
  const code = (e as { code?: string } | null)?.code;
  return code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EPIPE' || code === 'closed';
};

/** 줄 단위 JSON 요청 하나: 새로 연결해서 보내고 같은 id의 응답을 받으면 닫는다. */
export function herdrRequest(address: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const id = `c_${randomBytes(6).toString('hex')}`;
    const sock = connect(address);
    let buf = '';
    let done = false;
    const finish = (err: Error | null, value?: Record<string, unknown>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve(value ?? {});
    };
    const timer = setTimeout(() => finish(new HerdrError('timeout', `Herdr가 응답하지 않아요(${method}).`)), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(`${JSON.stringify({ id, method, params })}\n`));
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg: { id?: string; result?: Record<string, unknown>; error?: { code?: string; message?: string } };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue;
        }
        if (msg.id !== id) continue;
        if (msg.error) finish(new HerdrError(msg.error.code ?? 'error', msg.error.message ?? 'Herdr 요청이 실패했어요.'));
        else finish(null, msg.result ?? {});
      }
    });
    sock.on('error', (e) => finish(e));
    sock.on('close', () => finish(new HerdrError('closed', `Herdr 연결이 끊겼어요(${method}).`)));
  });
}

export interface HerdrPaneRef {
  session: string;
  paneId: string;
  tabId: string;
}

/** 구독으로 받는 창 이벤트. resync: 다시 연결했으니 지금 상태를 다시 확인하라는 뜻. */
export type HerdrPaneEvent = { type: 'status'; status: string } | { type: 'released' } | { type: 'closed' } | { type: 'resync' } | { type: 'gone' };

export interface HerdrPaneState {
  /** 세션 서버가 떠 있는지 */
  server: boolean;
  /** 창이 없으면 null. alive: 그 창에서 Claude Code가 아직 돈다. */
  pane: { alive: boolean; status: string | null } | null;
}

/** AgentManager가 쓰는 Herdr 기능(시험에서는 가짜로 바꾼다). */
export interface HerdrHost {
  readonly available: boolean;
  start(opts: { wsId: string; cwd: string; env: Record<string, string>; command: string[]; label: string }): Promise<HerdrPaneRef>;
  close(ref: HerdrPaneRef): Promise<void>;
  watch(ref: HerdrPaneRef, cb: (e: HerdrPaneEvent) => void): () => void;
  inspect(ref: HerdrPaneRef): Promise<HerdrPaneState>;
  focus(ref: HerdrPaneRef): Promise<void>;
  /** closing: 지금 닫는 창(아직 목록에 남아 있을 수 있다). beforeStop: 서버를 끄기로 했을 때 끄기 바로 전에 부른다. */
  dropSessionIfEmpty(session: string, closing?: string[], beforeStop?: () => Promise<void>): Promise<void>;
  removeSession(session: string): Promise<void>;
  viewCommand(session: string): { file: string; args: string[]; env: Record<string, string> };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HerdrRuntime implements HerdrHost {
  available = false;
  version: string | null = null;
  /** 쓸 수 없는 이유(화면의 런타임 정보에 보인다). */
  error: string | null = null;
  private exe: string | null = null;
  private readonly configPath: string;
  private readonly addresses = new Map<string, string>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly platform: NodeJS.Platform;

  constructor(
    private readonly opts: {
      /** 함께 배포한 Herdr 폴더(VERSION·실행 파일). 없으면 null. */
      bundledDir: string | null;
      /** Cadora가 쓰는 Herdr 폴더(userData/herdr): 설정·Windows용 실행 파일 복사본 */
      dataDir: string;
      platform?: NodeJS.Platform;
      /**
       * 서버를 Cadora의 핸들을 물려받지 않는 프로세스로 띄우는 방법(Windows: node-pty로 실행한 launcher).
       * 없거나 실패하면 바로 띄운다(Cadora의 상속 가능한 핸들이 서버로 넘어갈 수 있다).
       */
      launch?: (file: string, args: string[], env: Record<string, string>, cwd: string) => Promise<void>;
    },
  ) {
    this.platform = opts.platform ?? process.platform;
    this.configPath = join(opts.dataDir, 'config.toml');
  }

  /** 실행 파일을 찾고(Windows는 복사) 설정을 쓴다. 실패하면 available=false로 두고 node-pty로 실행한다. */
  init(): void {
    try {
      const src = this.opts.bundledDir;
      if (!src || !existsSync(join(src, 'VERSION'))) throw new Error('함께 배포한 Herdr가 없어요.');
      const version = readFileSync(join(src, 'VERSION'), 'utf8').trim();
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Herdr 버전 파일이 올바르지 않아요.');
      const exeName = this.platform === 'win32' ? 'herdr.exe' : 'herdr';
      if (!existsSync(join(src, exeName))) throw new Error('Herdr 실행 파일이 없어요.');
      mkdirSync(this.opts.dataDir, { recursive: true });
      if (this.platform === 'win32') {
        const dst = join(this.opts.dataDir, 'bin', version);
        const want = statSync(join(src, exeName)).size;
        const have = existsSync(join(dst, exeName)) ? statSync(join(dst, exeName)).size : -1;
        if (have !== want) {
          // 임시 폴더에 다 복사한 뒤 이름을 바꾼다(복사가 중간에 끊겨도 반쪽 폴더를 쓰지 않게).
          const tmp = `${dst}.tmp-${randomBytes(4).toString('hex')}`;
          cpSync(src, tmp, { recursive: true });
          rmSync(dst, { recursive: true, force: true });
          renameSync(tmp, dst);
        }
        this.exe = join(dst, exeName);
      } else {
        this.exe = join(src, exeName);
        accessSync(this.exe, constants.X_OK);
      }
      const cur = existsSync(this.configPath) ? readFileSync(this.configPath, 'utf8') : null;
      if (cur !== HERDR_CONFIG) writeFileSync(this.configPath, HERDR_CONFIG, 'utf8');
      this.version = version;
      this.available = true;
      this.error = null;
    } catch (e) {
      this.available = false;
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  /** Herdr 프로세스 환경: Cadora의 기본 환경(비밀값·토큰 없음) + Cadora 전용 설정 파일 */
  private env(): Record<string, string> {
    return { ...baseEnv(), HERDR_CONFIG_PATH: this.configPath };
  }

  private cli(args: string[], timeoutMs = 10000): Promise<string> {
    const exe = this.exe;
    if (!exe) return Promise.reject(new Error('Herdr를 쓸 수 없어요.'));
    return new Promise((resolve, reject) => {
      execFile(exe, args, { env: this.env(), windowsHide: true, timeout: timeoutMs, cwd: this.opts.dataDir }, (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout));
      });
    });
  }

  private async status(session: string): Promise<{ running: boolean; socket: string | null }> {
    const out = await this.cli(['--session', session, 'status', 'server', '--json']);
    const j = JSON.parse(out) as { running?: boolean; socket?: string };
    return { running: j.running === true, socket: typeof j.socket === 'string' ? j.socket : null };
  }

  /** 같은 세션에 대한 작업(서버 켜기·창 만들기·닫기·정리)은 차례로 한다. */
  private serial<T>(session: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(session) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.chains.set(
      session,
      next.catch(() => undefined),
    );
    return next;
  }

  private async ensureServer(session: string): Promise<string> {
    let st = await this.status(session);
    if (!st.running) {
      // Cadora와 떨어진 프로세스로 띄운다: Cadora를 닫아도 서버(와 그 안의 에이전트)는 계속 돈다.
      const args = ['--session', session, 'server'];
      let launched = false;
      if (this.opts.launch) {
        try {
          await this.opts.launch(this.exe!, args, this.env(), this.opts.dataDir);
          launched = true;
        } catch (err) {
          // launcher가 서버를 이미 띄웠는데 종료 코드만 못 받았을 수 있다. 서버가 뜨면 바로 띄우지 않는다
          // (바로 띄우면 서버가 Cadora의 소켓·파일 핸들을 물려받고, 같은 세션 서버가 둘이 될 수 있다).
          for (let i = 0; i < 20 && !st.running; i++) {
            await sleep(100);
            st = await this.status(session).catch(() => st);
          }
          launched = st.running;
          if (!launched) console.warn('[herdr] launcher로 서버를 띄우지 못해 바로 띄워요:', err instanceof Error ? err.message : err);
        }
      }
      if (!launched) {
        const child = spawn(this.exe!, args, { env: this.env(), cwd: this.opts.dataDir, detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => undefined);
        child.unref();
      }
      for (let i = 0; i < 80 && !st.running; i++) {
        await sleep(100);
        st = await this.status(session).catch(() => st);
      }
      if (!st.running) throw new Error('Herdr 서버를 켜지 못했어요.');
    }
    if (!st.socket) throw new Error('Herdr 서버 주소를 알 수 없어요.');
    const address = socketAddress(st.socket, this.platform);
    this.addresses.set(session, address);
    return address;
  }

  private async address(session: string): Promise<string | null> {
    const known = this.addresses.get(session);
    if (known) return known;
    const st = await this.status(session);
    if (!st.running || !st.socket) return null;
    const address = socketAddress(st.socket, this.platform);
    this.addresses.set(session, address);
    return address;
  }

  private async request(session: string, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const address = await this.address(session);
    if (!address) throw new HerdrError('not_running', 'Herdr 서버가 꺼져 있어요.');
    try {
      return await herdrRequest(address, method, params);
    } catch (e) {
      if (isGone(e)) this.addresses.delete(session);
      throw e;
    }
  }

  start(opts: { wsId: string; cwd: string; env: Record<string, string>; command: string[]; label: string }): Promise<HerdrPaneRef> {
    const session = sessionName(opts.wsId);
    return this.serial(session, async () => {
      await this.ensureServer(session);
      const root = { type: 'pane', label: opts.label, cwd: opts.cwd, env: opts.env, command: opts.command };
      const snap = (await this.request(session, 'session.snapshot')) as { snapshot?: { workspaces?: Array<{ workspace_id: string }> } };
      const ws = snap.snapshot?.workspaces?.[0];
      let applied: Record<string, unknown>;
      if (ws) {
        applied = await this.request(session, 'layout.apply', { workspace_id: ws.workspace_id, tab_label: opts.label, focus: false, root });
      } else {
        // 빈 서버에는 워크스페이스부터 만든다. 같이 생기는 셸 탭은 에이전트 탭으로 바꾼다(환경변수는 에이전트 창에만 넣는다).
        const created = (await this.request(session, 'workspace.create', { cwd: opts.cwd, label: 'Cadora', focus: false })) as { tab?: { tab_id?: string } };
        const tabId = created.tab?.tab_id;
        if (!tabId) throw new Error('Herdr 워크스페이스를 만들지 못했어요.');
        applied = await this.request(session, 'layout.apply', { tab_id: tabId, tab_label: opts.label, focus: false, root });
      }
      const layout = (applied as { layout?: { tab_id?: string; root?: { pane_id?: string } } }).layout;
      const paneId = layout?.root?.pane_id;
      if (!paneId || !layout?.tab_id) throw new Error('Herdr 창을 만들지 못했어요.');
      return { session, paneId, tabId: layout.tab_id };
    });
  }

  close(ref: HerdrPaneRef): Promise<void> {
    return this.serial(ref.session, async () => {
      try {
        await this.request(ref.session, 'pane.close', { pane_id: ref.paneId });
      } catch (e) {
        if (!isNotFound(e) && (e as { code?: string }).code !== 'not_running' && !isGone(e)) throw e;
      }
    });
  }

  async focus(ref: HerdrPaneRef): Promise<void> {
    await this.request(ref.session, 'tab.focus', { tab_id: ref.tabId });
  }

  async inspect(ref: HerdrPaneRef): Promise<HerdrPaneState> {
    const st = await this.status(ref.session);
    if (!st.running) {
      this.addresses.delete(ref.session);
      return { server: false, pane: null };
    }
    try {
      const got = (await this.request(ref.session, 'pane.get', { pane_id: ref.paneId })) as { pane?: { agent?: string; agent_status?: string } };
      const pane = got.pane ?? {};
      let alive = pane.agent === 'claude';
      if (!alive) {
        // 감지 전(막 띄운 직후)일 수 있다: 창의 프로세스를 직접 본다.
        const info = (await this.request(ref.session, 'pane.process_info', { pane_id: ref.paneId })) as { process_info?: { foreground_processes?: ProcessInfo[] } };
        alive = (info.process_info?.foreground_processes ?? []).some(looksLikeClaude);
      }
      return { server: true, pane: { alive, status: pane.agent_status ?? null } };
    } catch (e) {
      if (isNotFound(e)) return { server: true, pane: null };
      throw e;
    }
  }

  /** 창 하나의 상태·종료를 구독한다. 연결이 끊기면 다시 연결하고 resync를 알린다. 돌려준 함수로 끊는다. */
  watch(ref: HerdrPaneRef, cb: (e: HerdrPaneEvent) => void): () => void {
    let stopped = false;
    let sock: Socket | null = null;
    let timer: NodeJS.Timeout | null = null;
    let failures = 0;
    const subscriptions = [{ type: 'pane.agent_status_changed', pane_id: ref.paneId }, { type: 'pane.agent_detected' }, { type: 'pane.closed' }];
    const retry = () => {
      if (stopped) return;
      failures++;
      if (failures > 6) {
        cb({ type: 'gone' });
        return;
      }
      timer = setTimeout(() => void open(true), Math.min(400 * failures, 3000));
    };
    const onLine = (line: string, resync: boolean, s: Socket) => {
      let m: { id?: string; error?: unknown; event?: string; data?: Record<string, unknown> };
      try {
        m = JSON.parse(line) as typeof m;
      } catch {
        return;
      }
      if (m.id === 'sub') {
        if (m.error) s.destroy();
        else {
          failures = 0;
          if (resync) cb({ type: 'resync' });
        }
        return;
      }
      const ev = String(m.event ?? '');
      // 이벤트를 놓쳤다: 다시 구독하고(close → retry) 상태를 다시 맞춘다.
      if (/events?[._]lost/.test(ev)) {
        s.destroy();
        return;
      }
      const data = m.data ?? {};
      if (data['pane_id'] !== ref.paneId) return;
      if (ev === 'pane.agent_status_changed') cb({ type: 'status', status: String(data['agent_status'] ?? '') });
      else if ((ev === 'pane_agent_detected' || ev === 'pane.agent_detected') && data['released'] === true) cb({ type: 'released' });
      else if (ev === 'pane_closed' || ev === 'pane.closed') cb({ type: 'closed' });
    };
    const open = async (resync: boolean) => {
      if (stopped) return;
      const address = await this.address(ref.session).catch(() => null);
      if (stopped) return;
      if (!address) {
        cb({ type: 'gone' });
        return;
      }
      const s = connect(address);
      sock = s;
      let buf = '';
      s.setEncoding('utf8');
      s.on('connect', () => s.write(`${JSON.stringify({ id: 'sub', method: 'events.subscribe', params: { subscriptions } })}\n`));
      s.on('data', (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          onLine(line, resync, s);
        }
      });
      s.on('error', (e) => {
        if (isGone(e)) this.addresses.delete(ref.session);
      });
      s.on('close', retry);
    };
    void open(false);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      sock?.destroy();
    };
  }

  /**
   * 에이전트가 다 끝난 세션이면 서버를 끄고 세션 폴더를 지운다(남겨 두지 않는다).
   * 남은 창이 지금 닫는 창이거나 Herdr가 스스로 만든 빈 셸뿐이면 다 끝난 것으로 본다(sessionIsIdle).
   */
  dropSessionIfEmpty(session: string, closing: string[] = [], beforeStop?: () => Promise<void>): Promise<void> {
    return this.serial(session, async () => {
      const st = await this.status(session);
      if (st.running) {
        const snap = (await this.request(session, 'session.snapshot')) as { snapshot?: { panes?: SnapshotPane[] } };
        if (!sessionIsIdle(snap.snapshot?.panes ?? [], closing, this.opts.dataDir, this.platform)) return;
        if (beforeStop) await beforeStop().catch(() => undefined);
      }
      await this.stopAndDelete(session, st.running);
    });
  }

  /** 워크스페이스를 지울 때: 세션 서버를 끄고(그 안의 에이전트도 끝난다) 세션 폴더를 지운다. */
  removeSession(session: string): Promise<void> {
    return this.serial(session, async () => {
      const st = await this.status(session).catch(() => ({ running: false, socket: null }));
      await this.stopAndDelete(session, st.running);
    });
  }

  /** 서버를 끄고, 정말 꺼질 때까지(최대 3초) 기다린 뒤 세션 폴더를 지운다(켜져 있으면 지울 수 없다). */
  private async stopAndDelete(session: string, running: boolean): Promise<void> {
    if (running) {
      await this.cli(['session', 'stop', session, '--json']).catch(() => undefined);
      for (let i = 0; i < 30; i++) {
        const st = await this.status(session).catch(() => ({ running: false, socket: null }));
        if (!st.running) break;
        await sleep(100);
      }
    }
    this.addresses.delete(session);
    await this.cli(['session', 'delete', session, '--json']).catch(() => undefined);
  }

  /** Herdr 화면(TUI 클라이언트)을 띄울 명령. 이 클라이언트를 닫아도 에이전트는 계속 돈다. */
  viewCommand(session: string): { file: string; args: string[]; env: Record<string, string> } {
    if (!this.exe) throw new Error('Herdr를 쓸 수 없어요.');
    return { file: this.exe, args: ['--session', session], env: this.env() };
  }
}
