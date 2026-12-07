/**
 * 팀 실시간 동기화(API.md §2 · 서버 실험 소켓 /v1/ws).
 * - 받기: 팀원 접속 상태(presence) · 에이전트 실행 · 바뀐 파일 · 내게 온 충돌 알림.
 * - 보내기: 팀 워크스페이스와 연결된 이 PC 워크스페이스의 에이전트 실행 상태와 파일 변경 메타데이터만.
 *   작업 제목(공유 설정이 켜져 있을 때만) · 브랜치 · 저장소 안 상대 경로 · 분류. 코드 · 프롬프트 · OS 절대 경로 · 계정 정보는
 *   보내지 않는다. team-protocol의 서버 규칙 검사를 통과한 메시지만 보낸다(통과하지 못하면 버린다).
 * - 연결: Authorization 헤더로 연결하고 hello.ok 전에는 아무것도 보내지 않는다. 토큰 만료(4001)면 갱신 후 다시 연결한다.
 *   그 밖의 끊김은 지수 백오프(최대 60초, 지터)로 다시 연결한다. 로그아웃하거나 계정이 바뀌면 상태를 모두 지운다.
 * - 로그에는 오류 코드만 남긴다(토큰 · 경로 · 제목 · 알림 내용은 남기지 않는다).
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { LiveAlert, LiveConn, LiveFeedItem, LiveMember, LiveRole, LiveRun, LiveSimilar, LiveSnapshot, LiveTeamState } from '../shared/bridge';
import * as P from './team-protocol';
import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from './store';

export type { LiveAlert, LiveConn, LiveFeedItem, LiveMember, LiveRun, LiveSimilar, LiveSnapshot, LiveTeamState } from '../shared/bridge';
type TeamRole = LiveRole;

export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string, headers: Record<string, string>) => SocketLike;

export interface LiveLocalRun {
  runId: string;
  wsId: string;
  taskTitle: string | null;
  status: P.LocalStatus;
  observe: P.Observe;
  termId?: string | null;
}
export interface LiveLocalFile {
  wsId: string;
  relativePath: string;
  changeType: 'added' | 'modified' | 'deleted';
  source: 'watcher' | 'hook:PostToolUse';
  branch: string;
  runId?: string;
}

export interface LiveDeps {
  auth: {
    readonly session: number;
    readonly status: string;
    readonly userId: string | null;
    socketToken(stale?: string): Promise<{ token: string; session: number; base: string } | null>;
    api(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<{ status: number; data: unknown }>;
  };
  /** 팀 서버(원격)에 연결돼 있는가. 앱 안 임시 서버면 실시간 기능을 쓰지 않는다. */
  enabled(): boolean;
  teams(): Promise<Array<{ id: string; name: string; role: TeamRole }>>;
  teamOfWorkspace(wsId: string): string | null;
  localRuns(): LiveLocalRun[];
  /** 지난번 실행 복원이 끝났을 때(그 전에는 서버의 '실행 중' 기록을 정리하지 않는다). */
  localReady(): Promise<void>;
  branchOf(wsId: string): string;
  version: string;
  os: string;
  socket?: SocketFactory;
  /** 이 PC(설치)가 팀에 '실행 중'으로 알린 실행 id. 다른 PC의 같은 계정 실행을 끝난 것으로 정리하지 않게 쓴다. */
  runLedger?: { load(key: string): string[]; save(key: string, ids: string[]): void };
  onState(s: LiveSnapshot): void;
  onAlert(a: LiveAlert, team: { id: string; name: string }, from: string): void;
  log?(msg: string): void;
}

// ── 서버 응답 모양(REST) ──
const Id = z.string().min(1).max(128);
const Str = (max: number) => z.string().max(max);
const clip = (s: string, n: number) => Array.from(s).slice(0, n).join('');
const MemberRow = z.object({ userId: Id, displayName: z.string().transform((s) => clip(s, 100)), role: z.enum(['LEADER', 'MEMBER', 'VIEWER']), online: z.boolean().optional() });
const RunRow = z.object({
  id: Id,
  userId: Id,
  tool: Str(40),
  taskTitle: Str(400).nullable(),
  branch: Str(400),
  runStatus: z.enum(['running', 'stopped', 'exited', 'error']),
  agentStatus: Str(40).nullable().optional(),
  observe: Str(40),
  lastActivityAt: Str(64).nullable().optional(),
});
const AlertRow = z.object({
  id: Id,
  workspaceId: Id,
  type: z.enum(['db', 'dep', 'env', 'sim']),
  severity: z.enum(['high', 'medium', 'info']),
  title: Str(200),
  rule: Str(400),
  fromUserId: Id,
  file: Str(1000).optional(),
  branch: Str(400).optional(),
  myRunId: Id.optional(),
  otherRunId: Id.optional(),
  actions: z.array(Str(20)).max(10),
  status: z.enum(['new', 'dismissed', 'notified', 'handled']),
  createdAt: Str(64),
});
const PrivacyRow = z.object({ shareTaskTitle: z.boolean() });

const FEED_MAX = 300;
const RUN_FILES = 5;
const ENDED_KEEP_MS = 10 * 60_000;
const PING_MS = 25_000;
const SILENT_MS = 70_000;
const ACK_MS = 15_000;
const QUEUE_MAX = 500;
const FILE_COALESCE_MS = 2000;
const FILE_WINDOW_MS = 10_000;
const FILE_WINDOW_MAX = 20;
const STATUS_COALESCE_MS = 1500;
const EMIT_MS = 200;

interface RunState extends LiveRun {
  lastSeq: string;
  dirs: Set<string>;
}
interface TeamState {
  id: string;
  name: string;
  role: TeamRole;
  sub: LiveTeamState['sub'];
  members: Map<string, LiveMember>;
  presence: Map<string, P.PresenceState>;
  runs: Map<string, RunState>;
  feed: LiveFeedItem[];
  alerts: Map<string, LiveAlert>;
  share: boolean | null;
  configVersion: number | null;
  alertsLoaded: boolean;
}
interface Outgoing {
  teamId: string;
  event: Record<string, unknown>;
}

const SHARED = new Set(['db-schema', 'dependency', 'infra']);
/** 서버 AlertRules.dir과 같은 폴더 키(앞 두 단계). */
export function dirKey(path: string): string {
  const parts = path.split('/');
  return parts.length >= 3 ? `${parts[0]}/${parts[1]}/` : parts.length === 2 ? `${parts[0]}/` : './';
}

// 서버 rules/TitleSimilarity.java와 같은 규칙(Jaccard, 한글은 두 글자씩).
const STOPWORDS = new Set(['구현', '작업', '기능', '수정', '추가', '개발', '만들기', '처리', '및', '개선']);
const DELIMS = /[\s·,./\-_()[\]]+/u;
function titleTokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of s.toLowerCase().split(DELIMS)) {
    if (!w || STOPWORDS.has(w)) continue;
    if (/^[a-z0-9]+$/.test(w) || w.length === 1) out.add(w);
    else for (let i = 0; i < w.length - 1; i++) out.add(w.substring(i, i + 2));
  }
  return out;
}
export function titleSimilarity(a: string, b: string): number {
  const x = titleTokens(a), y = titleTokens(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}

/** 서버 주소(https://…/v1) → 소켓 주소. https만, 이 PC(루프백) 시험 서버만 http를 허용한다. */
export function wsUrl(base: string): string | null {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return null;
  }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  if (u.protocol === 'https:') u.protocol = 'wss:';
  else if (u.protocol === 'http:' && loopback) u.protocol = 'ws:';
  else return null;
  u.username = '';
  u.password = '';
  u.search = '';
  u.hash = '';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws`;
  return u.toString();
}

const defaultSocket: SocketFactory = (url, headers) => {
  const WS = (globalThis as unknown as { WebSocket: new (u: string, o: unknown) => SocketLike }).WebSocket;
  return new WS(url, { headers });
};

export class TeamLive {
  private sock: SocketLike | null = null;
  private gen = 0;
  private session = -1;
  private me: string | null = null;
  private token: string | null = null;
  private staleToken: string | null = null;
  private conn: LiveConn = 'off';
  private teams = new Map<string, TeamState>();
  private cursors = new Map<string, string>();
  private helloDone = false;
  private retry = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private ackTimer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private lastRecv = 0;
  private focus: 'active' | 'background' = 'active';
  private queue: Outgoing[] = [];
  private inFlight: { rid: string; item: Outgoing } | null = null;
  private published = new Map<string, { run: string; status: string | null; title: boolean }>();
  private statusTimers = new Map<string, NodeJS.Timeout>();
  private fileTimers = new Map<string, { timer: NodeJS.Timeout; change: LiveLocalFile }>();
  private fileSent = new Map<string, number[]>();
  private seenAlerts = new Set<string>();
  private reloads = new Map<string, NodeJS.Timeout>();
  private stopped = false;
  private reconciled = new Set<string>();
  private ledger = new Map<string, Set<string>>();

  constructor(private readonly deps: LiveDeps) {}

  // ── 밖에서 부르는 것 ──
  start(): void {
    this.stopped = false;
    void this.open();
  }

  /** 로그인 상태가 바뀌었을 때(로그인 · 로그아웃 · 계정 바뀜 · 토큰 갱신). */
  authChanged(): void {
    if (this.stopped) return;
    if (this.deps.auth.session !== this.session || !this.deps.auth.userId) {
      this.wipe();
      void this.open();
    }
  }

  /** 팀을 만들거나 들어가거나 나갔을 때: 새 팀 목록으로 다시 연결한다(받은 위치는 그대로). */
  refresh(): void {
    if (!this.stopped) void this.open();
  }

  setFocus(focused: boolean): void {
    const next = focused ? 'active' : 'background';
    if (next === this.focus) return;
    this.focus = next;
    if (this.helloDone) for (const t of this.teams.values()) if (this.canWrite(t)) this.send(P.presenceMessage(t.id, next));
  }

  snapshot(): LiveSnapshot {
    const now = Date.now();
    return {
      conn: this.conn,
      me: this.me,
      teams: [...this.teams.values()].map((t) => this.teamView(t, now)),
    };
  }

  dispose(): void {
    this.stopped = true;
    this.gen++;
    this.closeSocket(1000);
    for (const t of [this.retryTimer, this.emitTimer]) if (t) clearTimeout(t);
    for (const t of this.statusTimers.values()) clearTimeout(t);
    for (const f of this.fileTimers.values()) clearTimeout(f.timer);
    for (const t of this.reloads.values()) clearTimeout(t);
    this.statusTimers.clear();
    this.fileTimers.clear();
    this.reloads.clear();
  }

  // ── 이 PC에서 생긴 일 → 팀 이벤트 ──
  onLocalRun(info: LiveLocalRun): void {
    const teamId = this.deps.teamOfWorkspace(info.wsId);
    const userId = this.deps.auth.userId;
    if (!teamId || !userId || this.stopped) return;
    const team = this.teams.get(teamId);
    if (team && team.role === 'VIEWER') return;
    const key = `${teamId}:${info.runId}`;
    const runStatus = P.runStatusOf(info.status);
    let prev = this.published.get(key);
    if (!prev || prev.run !== runStatus) {
      const titled = team?.share === true && !!P.cleanTitle(info.taskTitle);
      const e = P.agentRunEvent({ teamId, userId }, { runId: info.runId, taskTitle: titled ? info.taskTitle : null, observe: info.observe }, runStatus, this.deps.branchOf(info.wsId));
      if (e) {
        this.enqueue(teamId, e);
        this.ledgerMark(teamId, P.agentRunUuid(teamId, info.runId), runStatus === 'running');
      }
      prev = { run: runStatus, status: prev?.status ?? null, title: !!(e && e['taskTitle']) };
      this.published.set(key, prev);
    }
    const st = P.agentStatusOf(info.status);
    if (runStatus !== 'running') {
      const t = this.statusTimers.get(key);
      if (t) clearTimeout(t);
      this.statusTimers.delete(key);
      return;
    }
    if (!st) return;
    const old = this.statusTimers.get(key);
    if (old) clearTimeout(old);
    this.statusTimers.set(
      key,
      setTimeout(() => {
        this.statusTimers.delete(key);
        const p = this.published.get(key);
        if (!p || p.run !== 'running' || p.status === st) return;
        const e = P.agentStatusEvent({ teamId, userId }, info.runId, st, info.observe);
        if (e) this.enqueue(teamId, e);
        p.status = st;
      }, STATUS_COALESCE_MS),
    );
  }

  onLocalFile(change: LiveLocalFile): void {
    const teamId = this.deps.teamOfWorkspace(change.wsId);
    if (!teamId || !this.deps.auth.userId || this.stopped) return;
    if (this.teams.get(teamId)?.role === 'VIEWER') return;
    if (P.classifyTeamPath(change.relativePath).excluded) return;
    const key = `${teamId}:${change.relativePath}`;
    const prev = this.fileTimers.get(key);
    let merged = change;
    if (prev) {
      clearTimeout(prev.timer);
      const a = prev.change.changeType, b = change.changeType;
      if (a === 'added' && b === 'deleted') {
        this.fileTimers.delete(key); // 잠깐 생겼다 사라진 파일(임시 파일)은 보내지 않는다
        return;
      }
      merged = { ...change, changeType: a === 'added' && b === 'modified' ? 'added' : b, runId: change.runId ?? prev.change.runId };
    }
    this.fileTimers.set(key, {
      change: merged,
      timer: setTimeout(() => {
        this.fileTimers.delete(key);
        this.sendFile(teamId, merged);
      }, FILE_COALESCE_MS),
    });
  }

  private sendFile(teamId: string, c: LiveLocalFile): void {
    const userId = this.deps.auth.userId;
    if (!userId) return;
    // 한꺼번에 많이 바뀌면(브랜치 전환 · 설치) 앞의 몇 개만 보낸다. 공유 자원(DB 스키마 · 의존성 · 인프라)은
    // 충돌 알림의 근거라 빼지 않는다.
    const k = P.classifyTeamPath(c.relativePath);
    if (!(k.category && SHARED.has(k.category))) {
      const now = Date.now();
      const sent = (this.fileSent.get(c.wsId) ?? []).filter((t) => now - t < FILE_WINDOW_MS);
      if (sent.length >= FILE_WINDOW_MAX) {
        this.fileSent.set(c.wsId, sent);
        return;
      }
      sent.push(now);
      this.fileSent.set(c.wsId, sent);
    }
    const runs = this.deps.localRuns().filter((r) => r.wsId === c.wsId && P.runStatusOf(r.status) === 'running');
    const run = (c.runId && runs.find((r) => r.runId === c.runId)) || (runs.length === 1 ? runs[0] : null);
    const share = this.teams.get(teamId)?.share === true;
    const e = P.fileChangeEvent(
      { teamId, userId },
      { relativePath: c.relativePath, changeType: c.changeType, source: c.source },
      run ? { runId: run.runId, taskTitle: share ? run.taskTitle : null } : null,
      c.branch,
    );
    if (e) this.enqueue(teamId, e);
  }

  // ── 알림 · 공유 설정(앱 화면에서) ──
  private findAlert(alertId: string): { team: TeamState; alert: LiveAlert } | null {
    for (const team of this.teams.values()) {
      const alert = team.alerts.get(alertId);
      if (alert) return { team, alert };
    }
    return null;
  }

  alertInfo(alertId: string): { teamId: string; alert: LiveAlert; from: string } | null {
    const f = this.findAlert(alertId);
    return f ? { teamId: f.team.id, alert: { ...f.alert }, from: this.nameOf(f.team, f.alert.fromUserId) } : null;
  }

  async alertAction(alertId: string, action: 'dismiss' | 'notified' | 'handled'): Promise<boolean> {
    const f = this.findAlert(alertId);
    if (!f) return false;
    const r = await this.deps.auth.api('POST', `/alerts/${encodeURIComponent(alertId)}/actions`, { action });
    if (r.status !== 200) return false;
    const p = AlertRow.safeParse(r.data);
    const status = p.success ? p.data.status : action === 'dismiss' ? 'dismissed' : action;
    if (status === 'dismissed' || status === 'handled') f.team.alerts.delete(alertId);
    else f.alert.status = status;
    this.changed();
    return true;
  }

  async alertFeedback(alertId: string, useful: boolean): Promise<boolean> {
    const f = this.findAlert(alertId);
    if (!f) return false;
    const r = await this.deps.auth.api('POST', `/alerts/${encodeURIComponent(alertId)}/feedback`, { useful });
    if (r.status !== 204 && r.status !== 200) return false;
    f.alert.feedback = useful;
    this.changed();
    return true;
  }

  async alertEvidence(alertId: string): Promise<Array<Record<string, unknown>>> {
    const f = this.findAlert(alertId);
    if (!f) return [];
    const r = await this.deps.auth.api('GET', `/alerts/${encodeURIComponent(alertId)}/evidence`);
    if (r.status !== 200 || !Array.isArray(r.data)) return [];
    // 서버가 준 것이어도 이벤트 규칙을 통과한 것만 화면에 보낸다.
    return (r.data as unknown[]).filter((e) => P.validTeamEvent(e)).slice(0, 50) as Array<Record<string, unknown>>;
  }

  async setShareTaskTitle(teamId: string, share: boolean): Promise<boolean> {
    const team = this.teams.get(teamId);
    if (!team || team.role === 'VIEWER') return false;
    const r = await this.deps.auth.api('PATCH', `/workspaces/${encodeURIComponent(teamId)}/members/me/privacy`, { shareTaskTitle: share });
    if (r.status !== 200) return false;
    const p = PrivacyRow.safeParse(r.data);
    team.share = p.success ? p.data.shareTaskTitle : share;
    this.republishTitles(team);
    this.changed();
    return true;
  }

  // ── 연결 ──
  private async open(): Promise<void> {
    const gen = ++this.gen;
    this.closeSocket(1000);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.stopped) return;
    if (!this.deps.enabled() || this.deps.auth.status !== 'authenticated') {
      if (this.deps.auth.status !== 'authenticated') this.wipe();
      this.setConn('off');
      return;
    }
    let tok: Awaited<ReturnType<LiveDeps['auth']['socketToken']>>;
    try {
      tok = await this.deps.auth.socketToken(this.staleToken ?? undefined);
    } catch {
      tok = null;
    }
    this.staleToken = null;
    if (gen !== this.gen) return;
    if (!tok) {
      if (this.deps.auth.status === 'authenticated') this.backoff(gen);
      else this.setConn('off');
      return;
    }
    if (tok.session !== this.session) {
      this.wipe();
      this.session = tok.session;
    }
    let list: Array<{ id: string; name: string; role: TeamRole }>;
    try {
      list = (await this.deps.teams()).slice(0, 50);
    } catch {
      if (gen === this.gen) this.backoff(gen);
      return;
    }
    if (gen !== this.gen) return;
    // 팀 목록을 읽는 REST 요청이 토큰을 갱신했을 수 있다. 만료된 토큰으로 연결하지 않게 다시 읽는다.
    const fresh = await this.deps.auth.socketToken().catch(() => null);
    if (gen !== this.gen) return;
    if (fresh && fresh.session === tok.session) tok = fresh;
    this.me = this.deps.auth.userId;
    if (!this.me) {
      this.backoff(gen);
      return;
    }
    this.syncTeams(list);
    if (!list.length) {
      this.setConn('no_teams');
      return;
    }
    const url = wsUrl(tok.base);
    if (!url) {
      this.log('server url not allowed');
      this.setConn('off');
      return;
    }
    this.setConn('connecting');
    let sock: SocketLike;
    try {
      sock = (this.deps.socket ?? defaultSocket)(url, { Authorization: `Bearer ${tok.token}` });
    } catch {
      this.backoff(gen);
      return;
    }
    this.sock = sock;
    this.token = tok.token;
    this.helloDone = false;
    sock.onopen = () => {
      if (gen !== this.gen) return;
      this.lastRecv = Date.now();
      const hello = P.helloMessage(this.deps.version, this.deps.os, [...this.teams.values()].map((t) => ({ id: t.id, afterSeq: this.cursors.get(t.id) ?? '0' })));
      this.send(hello, true);
    };
    sock.onmessage = (ev) => {
      if (gen !== this.gen) return;
      this.lastRecv = Date.now();
      if (typeof ev.data !== 'string' || ev.data.length > 1_048_576) return;
      let m: unknown;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      try {
        this.onMessage(m);
      } catch (err) {
        this.log(`message handling failed: ${err instanceof Error ? err.name : 'error'}`);
      }
    };
    sock.onclose = (ev) => {
      if (gen !== this.gen) return;
      this.onClosed(gen, ev?.code ?? 1006);
    };
    sock.onerror = () => {
      /* onclose가 뒤따른다 */
    };
  }

  private onClosed(gen: number, code: number): void {
    this.sock = null;
    this.helloDone = false;
    this.stopTimers();
    if (this.inFlight) {
      this.queue.unshift(this.inFlight.item);
      this.inFlight = null;
    }
    if (this.stopped) return;
    if (code === 4001) {
      // 토큰 만료: 갱신해서 곧바로 다시 연결한다.
      this.staleToken = this.token;
      this.setConn('retrying');
      this.retryTimer = setTimeout(() => {
        if (gen === this.gen) void this.open();
      }, 300);
      return;
    }
    if (code === 1008 || code === 1009) this.log(`closed by server: ${code}`);
    this.backoff(gen);
  }

  private backoff(gen: number): void {
    if (gen !== this.gen || this.stopped) return;
    this.setConn('retrying');
    const base = Math.min(60_000, 1000 * 2 ** Math.min(this.retry, 6));
    this.retry++;
    const delay = Math.round(base * (0.5 + Math.random() * 0.5));
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (gen === this.gen) void this.open();
    }, delay);
  }

  private closeSocket(code: number): void {
    const s = this.sock;
    this.sock = null;
    this.helloDone = false;
    this.stopTimers();
    if (this.inFlight) {
      this.queue.unshift(this.inFlight.item);
      this.inFlight = null;
    }
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close(code);
      } catch {
        /* 이미 닫힘 */
      }
    }
  }

  private stopTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.pingTimer = this.ackTimer = null;
  }

  private send(m: Record<string, unknown>, beforeHello = false): boolean {
    if (!this.sock || (!this.helloDone && !beforeHello)) return false;
    if (!P.validClientMessage(m) || !P.privacyOk(m)) {
      this.log(`dropped invalid ${String(m['t'])}`);
      return false;
    }
    const text = JSON.stringify(m);
    if (text.length > 900_000) return false;
    try {
      this.sock.send(text);
      return true;
    } catch {
      return false;
    }
  }

  private wipe(): void {
    this.closeSocket(1000);
    this.teams.clear();
    this.cursors.clear();
    this.queue = [];
    this.inFlight = null;
    this.published.clear();
    this.seenAlerts.clear();
    this.reconciled.clear();
    this.ledger.clear();
    this.fileSent.clear();
    for (const t of this.statusTimers.values()) clearTimeout(t);
    for (const f of this.fileTimers.values()) clearTimeout(f.timer);
    for (const t of this.reloads.values()) clearTimeout(t);
    this.statusTimers.clear();
    this.fileTimers.clear();
    this.reloads.clear();
    this.me = null;
    this.token = null;
    this.retry = 0;
    this.changed();
  }

  private syncTeams(list: Array<{ id: string; name: string; role: TeamRole }>): void {
    const ids = new Set(list.map((t) => t.id));
    for (const id of [...this.teams.keys()]) {
      if (!ids.has(id)) {
        this.teams.delete(id);
        this.cursors.delete(id);
      }
    }
    for (const t of list) {
      const cur = this.teams.get(t.id);
      if (cur) {
        cur.name = t.name;
        cur.role = t.role;
        cur.sub = 'pending';
      } else {
        this.teams.set(t.id, {
          id: t.id,
          name: t.name,
          role: t.role,
          sub: 'pending',
          members: new Map(),
          presence: new Map(),
          runs: new Map(),
          feed: [],
          alerts: new Map(),
          share: null,
          configVersion: null,
          alertsLoaded: false,
        });
      }
    }
    this.changed();
  }

  private setConn(c: LiveConn): void {
    if (this.conn === c) return;
    this.conn = c;
    this.changed();
  }

  private canWrite(t: TeamState): boolean {
    return t.sub === 'subscribed' && t.role !== 'VIEWER';
  }

  // ── 받은 메시지 ──
  private onMessage(m: unknown): void {
    if (typeof m !== 'object' || m === null) return;
    const msg = m as Record<string, unknown>;
    switch (msg['t']) {
      case 'hello.ok':
        return this.onHelloOk(msg);
      case 'event':
        return this.onEvent(msg);
      case 'ack':
        if (this.inFlight && msg['rid'] === this.inFlight.rid) {
          this.inFlight = null;
          if (this.ackTimer) clearTimeout(this.ackTimer);
          this.ackTimer = null;
          this.flush();
        }
        return;
      case 'presence': {
        const t = this.teams.get(String(msg['workspaceId']));
        const st = msg['state'];
        if (t && typeof msg['userId'] === 'string' && typeof st === 'string' && (P.PRESENCE_STATES as readonly string[]).includes(st)) {
          t.presence.set(msg['userId'], st as P.PresenceState);
          this.changed();
        }
        return;
      }
      case 'member.updated': {
        const t = this.teams.get(String(msg['workspaceId']));
        if (!t) return;
        if (msg['userId'] === this.me) this.later(`team:${t.id}`, 500, () => this.refresh());
        else this.later(`members:${t.id}`, 500, () => void this.loadMembers(t));
        return;
      }
      case 'config.updated': {
        const t = this.teams.get(String(msg['workspaceId']));
        if (t && typeof msg['version'] === 'number') {
          t.configVersion = msg['version'];
          this.changed();
        }
        return;
      }
      case 'state.changed': {
        const t = this.teams.get(String(msg['workspaceId']));
        const res = Array.isArray(msg['resources']) ? (msg['resources'] as unknown[]) : [];
        if (!t) return;
        if (res.includes('alerts')) this.later(`alerts:${t.id}`, 300, () => void this.loadAlerts(t));
        if (res.includes('members')) this.later(`members:${t.id}`, 500, () => void this.loadMembers(t));
        return;
      }
      case 'error':
        return this.onError(msg);
      default:
        return;
    }
  }

  private onHelloOk(msg: Record<string, unknown>): void {
    const subs = Array.isArray(msg['subscriptions']) ? (msg['subscriptions'] as Array<Record<string, unknown>>) : [];
    let recover = false;
    for (const s of subs) {
      const t = this.teams.get(String(s['workspaceId']));
      if (!t) continue;
      const st = s['status'];
      if (st === 'recovery_required') {
        // 받은 위치가 너무 오래됐다: 처음부터 다시 받는다(seq 0은 만료되지 않는다).
        this.cursors.set(t.id, '0');
        t.feed = [];
        t.runs.clear();
        recover = true;
        continue;
      }
      t.sub = st === 'subscribed' ? 'subscribed' : st === 'not_found' ? 'not_found' : 'forbidden';
    }
    if (recover) {
      this.closeSocket(1000);
      const gen = this.gen;
      this.retryTimer = setTimeout(() => {
        if (gen === this.gen) void this.open();
      }, 200);
      return;
    }
    this.helloDone = true;
    this.retry = 0;
    this.setConn('live');
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastRecv > SILENT_MS) {
        this.log('no reply, reconnecting');
        const gen = this.gen;
        this.closeSocket(4000);
        this.backoff(gen);
        return;
      }
      this.send(P.pingMessage());
    }, PING_MS);
    for (const t of this.teams.values()) {
      t.presence.clear(); // 끊긴 동안의 접속 상태는 믿지 않는다(목록의 online과 새 presence로 다시 채운다)
      if (t.sub !== 'subscribed') continue;
      if (this.canWrite(t)) this.send(P.presenceMessage(t.id, this.focus));
      void this.loadMembers(t);
      if (t.role !== 'VIEWER') {
        void this.loadPrivacy(t);
        void this.loadRuns(t);
        void this.loadAlerts(t);
      }
    }
    // 연결이 끊긴 동안 이 PC에서 시작한 실행을 알린다.
    for (const r of this.deps.localRuns()) {
      const teamId = this.deps.teamOfWorkspace(r.wsId);
      if (teamId && (P.runStatusOf(r.status) === 'running' || this.published.has(`${teamId}:${r.runId}`))) this.onLocalRun(r);
    }
    this.flush();
    this.changed();
  }

  private onError(msg: Record<string, unknown>): void {
    const code = typeof msg['code'] === 'string' ? msg['code'] : 'unknown';
    if (this.inFlight && msg['rid'] === this.inFlight.rid) {
      // 서버가 거절한 이벤트는 다시 보내지 않는다(같은 것을 또 보내면 또 거절된다).
      this.log(`event rejected: ${code}`);
      this.inFlight = null;
      if (this.ackTimer) clearTimeout(this.ackTimer);
      this.ackTimer = null;
      this.flush();
      return;
    }
    const t = typeof msg['workspaceId'] === 'string' ? this.teams.get(msg['workspaceId']) : undefined;
    if (code === 'resync_required') {
      const gen = this.gen;
      this.closeSocket(1000);
      this.backoff(gen);
    } else if (code === 'forbidden' && t) {
      t.sub = 'forbidden';
      this.changed();
    } else this.log(`server error: ${code}`);
  }

  private onEvent(msg: Record<string, unknown>): void {
    const seq = msg['seq'];
    const e = msg['event'] as Record<string, unknown> | undefined;
    if (!P.validSeq(seq) || !P.validTeamEvent(e) || !e) return;
    const t = this.teams.get(String(e['workspaceId']));
    if (!t) return;
    const cur = this.cursors.get(t.id) ?? '0';
    if (!P.seqGreater(seq as string, cur)) return; // 이미 받은 것
    this.cursors.set(t.id, seq as string);
    t.feed.push({ seq: seq as string, event: e });
    if (t.feed.length > FEED_MAX) t.feed.splice(0, t.feed.length - FEED_MAX);
    this.applyRun(t, seq as string, e);
    this.changed();
  }

  private applyRun(t: TeamState, seq: string, e: Record<string, unknown>): void {
    const id = String(e['agentRunId'] ?? '');
    const at = String(e['at']);
    const userId = String(e['userId']);
    const get = (): RunState => {
      let r = t.runs.get(id);
      if (!r) {
        r = { id, userId, tool: 'claude-code', taskTitle: null, branch: '-', runStatus: 'running', agentStatus: null, observe: 'process', startedAt: null, lastAt: at, files: [], lastSeq: seq, dirs: new Set() };
        t.runs.set(id, r);
      }
      return r;
    };
    switch (e['type']) {
      case 'agent_run': {
        const r = get();
        const status = e['status'] as LiveRun['runStatus'];
        if (status === 'running' && r.runStatus !== 'running') r.startedAt = at;
        if (status === 'running' && !r.startedAt) r.startedAt = at;
        r.runStatus = status;
        r.tool = String(e['tool']);
        r.taskTitle = (e['taskTitle'] as string | null) ?? null;
        r.branch = String(e['branch']);
        r.observe = String(e['observe']);
        r.lastAt = at;
        r.lastSeq = seq;
        return;
      }
      case 'agent_status': {
        if (!t.runs.has(id) && e['status'] === 'done') return;
        const r = get();
        r.agentStatus = String(e['status']);
        r.lastAt = at;
        r.lastSeq = seq;
        return;
      }
      case 'file_change': {
        if (!id || e['agentRunId'] === null) return;
        const r = t.runs.get(id);
        if (!r) return;
        const path = String(e['relativePath']);
        const category = String(e['category']);
        r.files = [{ path, category, changeType: String(e['changeType']), at }, ...r.files.filter((f) => f.path !== path)].slice(0, RUN_FILES);
        if (!SHARED.has(category) && r.dirs.size < 50) r.dirs.add(dirKey(path));
        r.lastAt = at;
        r.lastSeq = seq;
        return;
      }
      default:
        return;
    }
  }

  // ── REST로 현재 상태 읽기 ──
  private async get(path: string): Promise<unknown> {
    const gen = this.gen;
    const r = await this.deps.auth.api('GET', path);
    if (gen !== this.gen || r.status !== 200) return undefined;
    return r.data;
  }

  private async loadMembers(t: TeamState): Promise<void> {
    try {
      const data = await this.get(`/workspaces/${encodeURIComponent(t.id)}/members`);
      const p = z.array(MemberRow).max(1000).safeParse(data);
      if (!p.success) return;
      t.members = new Map(p.data.map((m) => [m.userId, { userId: m.userId, displayName: m.displayName, role: m.role, presence: m.online ? 'online' : 'offline' }]));
      this.changed();
    } catch {
      /* 다음 연결 때 다시 읽는다 */
    }
  }

  private async loadPrivacy(t: TeamState): Promise<void> {
    try {
      const p = PrivacyRow.safeParse(await this.get(`/workspaces/${encodeURIComponent(t.id)}/members/me/privacy`));
      if (!p.success) return;
      const was = t.share;
      t.share = p.data.shareTaskTitle;
      if (was !== t.share) this.republishTitles(t);
      this.changed();
    } catch {
      /* 모르면 제목을 보내지 않는다 */
    }
  }

  /** 제목 공유가 바뀌면 진행 중인 내 실행을 다시 알린다(제목을 넣거나 뺀다). */
  private republishTitles(t: TeamState): void {
    const userId = this.deps.auth.userId;
    if (!userId) return;
    for (const r of this.deps.localRuns()) {
      if (this.deps.teamOfWorkspace(r.wsId) !== t.id || P.runStatusOf(r.status) !== 'running') continue;
      const key = `${t.id}:${r.runId}`;
      const p = this.published.get(key);
      const want = t.share === true && !!P.cleanTitle(r.taskTitle);
      if (!p || p.title === want) continue;
      const e = P.agentRunEvent({ teamId: t.id, userId }, { runId: r.runId, taskTitle: want ? r.taskTitle : null, observe: r.observe }, 'running', this.deps.branchOf(r.wsId));
      if (e) this.enqueue(t.id, e);
      p.title = want;
    }
  }

  private async loadRuns(t: TeamState): Promise<void> {
    const seqAtFetch = this.cursors.get(t.id) ?? '0';
    try {
      const p = z.array(RunRow).max(2000).safeParse(await this.get(`/workspaces/${encodeURIComponent(t.id)}/runs?active=true`));
      if (!p.success) return;
      const active = new Set(p.data.map((r) => r.id));
      for (const row of p.data) {
        const cur = t.runs.get(row.id);
        if (cur && P.seqGreater(cur.lastSeq, seqAtFetch)) continue; // 조회 뒤에 받은 이벤트가 더 새롭다
        const title = row.taskTitle === null ? null : clip(row.taskTitle, 200);
        t.runs.set(row.id, {
          id: row.id,
          userId: row.userId,
          tool: row.tool,
          taskTitle: title,
          branch: clip(row.branch, 200),
          runStatus: row.runStatus,
          agentStatus: row.agentStatus ?? cur?.agentStatus ?? null,
          observe: row.observe,
          startedAt: cur?.startedAt ?? null,
          lastAt: row.lastActivityAt ?? cur?.lastAt ?? new Date().toISOString(),
          files: cur?.files ?? [],
          lastSeq: cur?.lastSeq ?? '0',
          dirs: cur?.dirs ?? new Set(),
        });
      }
      for (const r of t.runs.values()) {
        if (r.runStatus === 'running' && !active.has(r.id) && !P.seqGreater(r.lastSeq, seqAtFetch)) r.runStatus = 'exited';
      }
      this.changed();
      void this.reconcile(t, p.data);
    } catch {
      /* 다음 연결 때 다시 읽는다 */
    }
  }

  /** 서버에는 '실행 중'인데 이 PC에 없는 내 실행(앱이 꺼진 사이 끝남)을 끝난 것으로 알린다. */
  private async reconcile(t: TeamState, rows: Array<z.infer<typeof RunRow>>): Promise<void> {
    if (this.reconciled.has(t.id)) return;
    const gen = this.gen;
    await this.deps.localReady().catch(() => undefined);
    if (gen !== this.gen || this.reconciled.has(t.id) || !this.canWrite(t)) return;
    this.reconciled.add(t.id);
    const me = this.deps.auth.userId;
    if (!me) return;
    const mine = new Set(this.deps.localRuns().filter((r) => this.deps.teamOfWorkspace(r.wsId) === t.id && P.runStatusOf(r.status) === 'running').map((r) => P.agentRunUuid(t.id, r.runId)));
    const known = this.ledgerSet(t.id);
    for (const row of rows) {
      // 이 PC가 알린 실행만 정리한다(같은 계정으로 다른 PC에서 돌리는 실행은 그대로 둔다).
      if (row.userId !== me || row.runStatus !== 'running' || mine.has(row.id) || !known.has(row.id)) continue;
      const e = {
        id: randomUUID(),
        v: 1,
        workspaceId: t.id,
        userId: me,
        at: new Date().toISOString(),
        type: 'agent_run',
        agentRunId: row.id,
        tool: (['claude-code', 'codex', 'other'] as const).includes(row.tool as 'other') ? row.tool : 'other',
        taskTitle: null,
        branch: row.branch,
        status: 'exited',
        observe: (['hooks', 'herdr', 'process'] as const).includes(row.observe as 'process') ? row.observe : 'process',
      };
      if (P.validTeamEvent(e) && P.privacyOk(e)) {
        this.enqueue(t.id, e);
        this.ledgerMark(t.id, row.id, false);
      }
    }
  }

  private ledgerKey(teamId: string): string {
    return `${this.deps.auth.userId ?? '-'}:${teamId}`;
  }

  private ledgerSet(teamId: string): Set<string> {
    const key = this.ledgerKey(teamId);
    let s = this.ledger.get(key);
    if (!s) {
      let ids: string[];
      try {
        ids = this.deps.runLedger?.load(key) ?? [];
      } catch {
        ids = [];
      }
      s = new Set(ids.filter((x) => typeof x === 'string').slice(-500));
      this.ledger.set(key, s);
    }
    return s;
  }

  private ledgerMark(teamId: string, runUuid: string, running: boolean): void {
    const s = this.ledgerSet(teamId);
    if (s.has(runUuid) === running) return;
    if (running) s.add(runUuid);
    else s.delete(runUuid);
    while (s.size > 500) s.delete(s.values().next().value as string);
    try {
      this.deps.runLedger?.save(this.ledgerKey(teamId), [...s]);
    } catch {
      /* 저장하지 못해도 이번 실행에서는 메모리로 기억한다 */
    }
  }

  private async loadAlerts(t: TeamState): Promise<void> {
    try {
      const data = await this.get(`/workspaces/${encodeURIComponent(t.id)}/alerts?status=NEW,NOTIFIED`);
      if (!Array.isArray(data)) return;
      const fresh: LiveAlert[] = [];
      const next = new Map<string, LiveAlert>();
      for (const raw of data.slice(0, 200)) {
        const p = AlertRow.safeParse(raw);
        if (!p.success || p.data.workspaceId !== t.id) continue;
        const a = p.data;
        const alert: LiveAlert = {
          id: a.id,
          type: a.type,
          severity: a.severity,
          title: a.title,
          rule: a.rule,
          fromUserId: a.fromUserId,
          file: a.file ?? null,
          branch: a.branch ?? null,
          myRunId: a.myRunId ?? null,
          otherRunId: a.otherRunId ?? null,
          actions: a.actions,
          status: a.status,
          createdAt: a.createdAt,
          feedback: t.alerts.get(a.id)?.feedback ?? null,
        };
        next.set(a.id, alert);
        if (!this.seenAlerts.has(a.id)) {
          this.seenAlerts.add(a.id);
          if (t.alertsLoaded && a.status === 'new') fresh.push(alert);
        }
      }
      t.alerts = next;
      t.alertsLoaded = true;
      this.changed();
      for (const a of fresh) this.deps.onAlert(a, { id: t.id, name: t.name }, this.nameOf(t, a.fromUserId));
    } catch {
      /* 다음 신호 때 다시 읽는다 */
    }
  }

  private nameOf(t: TeamState, userId: string): string {
    return t.members.get(userId)?.displayName ?? '팀원';
  }

  // ── 보내기 ──
  private enqueue(teamId: string, event: Record<string, unknown>): void {
    this.queue.push({ teamId, event });
    if (this.queue.length > QUEUE_MAX) this.queue.splice(0, this.queue.length - QUEUE_MAX);
    this.flush();
  }

  private flush(): void {
    while (this.helloDone && !this.inFlight && this.queue.length) {
      const item = this.queue.shift()!;
      const t = this.teams.get(item.teamId);
      if (!t || !this.canWrite(t)) {
        if (t && t.sub === 'pending') {
          this.queue.unshift(item);
          return;
        }
        continue; // 구독하지 못한 팀(권한 없음)의 이벤트는 버린다
      }
      const msg = P.publishMessage(item.event);
      if (!this.send(msg)) continue;
      this.inFlight = { rid: msg.rid, item };
      const gen = this.gen;
      this.ackTimer = setTimeout(() => {
        if (gen !== this.gen) return;
        this.log('ack timeout, reconnecting');
        this.closeSocket(4000);
        this.backoff(gen);
      }, ACK_MS);
    }
  }

  // ── 화면에 보내기 ──
  private later(key: string, ms: number, fn: () => void): void {
    const old = this.reloads.get(key);
    if (old) clearTimeout(old);
    this.reloads.set(
      key,
      setTimeout(() => {
        this.reloads.delete(key);
        fn();
      }, ms),
    );
  }

  private changed(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.deps.onState(this.snapshot());
    }, EMIT_MS);
  }

  private teamView(t: TeamState, now: number): LiveTeamState {
    for (const [id, r] of t.runs) if (r.runStatus !== 'running' && now - Date.parse(r.lastAt) > ENDED_KEEP_MS) t.runs.delete(id);
    const members = [...t.members.values()].map((m) => ({ ...m, presence: t.presence.get(m.userId) ?? m.presence }));
    const mine = new Map<string, { runId: string; wsId: string }>();
    for (const r of this.deps.localRuns()) if (this.deps.teamOfWorkspace(r.wsId) === t.id) mine.set(P.agentRunUuid(t.id, r.runId), { runId: r.runId, wsId: r.wsId });
    const runs = [...t.runs.values()].map((r) => ({ id: r.id, userId: r.userId, tool: r.tool, taskTitle: r.taskTitle, branch: r.branch, runStatus: r.runStatus, agentStatus: r.agentStatus, observe: r.observe, startedAt: r.startedAt, lastAt: r.lastAt, files: r.files.map((f) => ({ ...f })), local: r.userId === this.me ? (mine.get(r.id) ?? null) : null }));
    return {
      id: t.id,
      name: t.name,
      role: t.role,
      sub: t.sub,
      members,
      runs,
      feed: t.feed.slice(-120),
      alerts: [...t.alerts.values()].map((a) => ({ ...a, actions: [...a.actions] })),
      similar: this.similar(t),
      shareTaskTitle: t.share,
      configVersion: t.configVersion,
    };
  }

  /** 서로 다른 팀원의 진행 중 실행 중 제목이 비슷하거나(서버와 같은 0.25 기준) 같은 폴더를 고치는 쌍. */
  private similar(t: TeamState): LiveSimilar[] {
    const live = [...t.runs.values()].filter((r) => r.runStatus === 'running');
    const out: LiveSimilar[] = [];
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i]!, b = live[j]!;
        if (a.userId === b.userId) continue;
        const sim = a.taskTitle && b.taskTitle ? titleSimilarity(a.taskTitle, b.taskTitle) : 0;
        const dir = [...a.dirs].find((d) => b.dirs.has(d));
        if (sim >= 0.25) out.push({ a: a.id, b: b.id, reason: `작업 제목 ${Math.round(sim * 100)}% 비슷` });
        else if (dir) out.push({ a: a.id, b: b.id, reason: `같은 폴더 ${dir}` });
        if (out.length >= 20) return out;
      }
    }
    return out;
  }

  private log(msg: string): void {
    this.deps.log?.(`[team-live] ${msg}`);
  }
}

/** 이 PC가 팀에 알린 실행 id 기록(userData의 JSON 파일 하나). 계정 · 팀마다 최대 500개. */
export function fileRunLedger(path: string): NonNullable<LiveDeps['runLedger']> {
  const read = (): Record<string, string[]> => {
    try {
      const v = JSON.parse(readFileSync(path, 'utf8')) as { version?: number; keys?: Record<string, unknown> };
      const out: Record<string, string[]> = {};
      for (const [k, ids] of Object.entries(v.keys ?? {})) if (Array.isArray(ids)) out[k] = ids.filter((x): x is string => typeof x === 'string').slice(-500);
      return out;
    } catch {
      return {};
    }
  };
  return {
    load: (key) => read()[key] ?? [],
    save: (key, ids) => {
      const all = read();
      if (ids.length) all[key] = ids.slice(-500);
      else delete all[key];
      writeJsonAtomic(path, { version: 1, keys: all });
    },
  };
}
