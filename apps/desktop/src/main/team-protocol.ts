/**
 * 팀 실시간 동기화(API.md §2) 메시지·이벤트를 만들고, 보내기 전에 서버와 같은 규칙으로 검사한다.
 * 서버는 모양이 틀린 메시지를 받으면 연결을 끊는다(1008). 그래서 서버 규칙(FileClassifier · TeamEventValidator ·
 * ClientWsValidator · PrivacyCheck)을 그대로 옮겨 두고, 통과한 것만 보낸다. 시험은 서버와 같은 fixture를 쓴다(team-fixtures).
 * Electron·Node 화면 API 없이 판단만 하는 순수 함수다.
 */
import { createHash, randomUUID } from 'node:crypto';

export type TeamCategory = 'db-schema' | 'dependency' | 'infra' | 'test' | 'api' | 'ui' | 'docs' | 'code';
export type Excluded = 'outside' | 'ignored' | 'sensitive';

// ── 파일 분류(서버 rules/FileClassifier.java와 같은 규칙) ──
const IGNORED = /(^|\/)(node_modules|\.git|dist|build|out|release|coverage|\.next)\//i;
const SENSITIVE = [/(^|\/)\.env$/i, /(^|\/)\.env\.(?!example$)[^/]+$/i, /\.(pem|key|p12|pfx)$/i, /(^|\/)id_(rsa|ed25519)/i, /(^|\/)secrets?\//i, /(^|\/)credentials/i];
const RULES: Array<[TeamCategory, RegExp]> = [
  ['db-schema', /(^|\/)schema\.prisma$|(^|\/)migrations?\/|\.sql$/],
  ['dependency', /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml)$/],
  ['infra', /(^|\/)(docker-compose(\.[\w-]+)?\.ya?ml|compose\.ya?ml|Dockerfile)$|^(infra|deploy)\/|(^|\/)\.env\.example$|^\.github\/workflows\//],
  ['test', /\.(test|spec)\.[cm]?[jt]sx?$|^(tests?|__tests__)\//],
  ['api', /^src\/(api|auth|routes|server|services|mail)\//],
  ['ui', /^src\/(pages|components|app|styles|ui)\/|\.(tsx|jsx|css|scss)$/],
  // .txt는 문서로 보되 CMake 빌드 파일(CMakeLists.txt)은 코드로 남긴다.
  ['docs', /\.(md|mdx)$|^docs\/|(?<!(^|\/)CMakeLists)\.txt$/],
];

export function classifyTeamPath(path: string): { category: TeamCategory | null; excluded: Excluded | null } {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes('\0') || path.includes(':') || path.startsWith('/') || path.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    return { category: null, excluded: 'outside' };
  }
  if (IGNORED.test(path)) return { category: null, excluded: 'ignored' };
  if (SENSITIVE.some((r) => r.test(path))) return { category: null, excluded: 'sensitive' };
  for (const [category, r] of RULES) if (r.test(path)) return { category, excluded: null };
  return { category: 'code', excluded: null };
}

// ── 금지 항목 검사(서버 rules/PrivacyCheck.java와 같은 규칙, JSON 문자열 전체에 건다) ──
const P_CODE = /"(old_string|new_string|content|diff|code|patch)":/;
const P_PROMPT = /"prompt":/;
const P_ABS = /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:(\\\\|\/)|\/Users\/|\/home\//;
const P_SECRET = /\bsk-[A-Za-z0-9_-]{8,}|\bghp_[A-Za-z0-9]{10,}|:\/\/[^:\s/@"]+:[^@\s"/]+@/;
const P_COOKIE = /cookie/i;
const P_EMAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+\.[a-z]{2,}/i;

/** 걸린 검사 이름(서버와 같은 이름). 비어 있으면 통과. */
export function privacyRejected(payload: unknown): string[] {
  const v = JSON.stringify(payload ?? {});
  const out: string[] = [];
  if (P_CODE.test(v)) out.push('코드 본문');
  if (P_PROMPT.test(v)) out.push('프롬프트 원문');
  if (P_ABS.test(v)) out.push('OS 절대경로');
  if (P_SECRET.test(v)) out.push('토큰 · 비밀값');
  if (P_COOKIE.test(v) || P_EMAIL.test(v)) out.push('쿠키 · 이메일');
  return out;
}
export const privacyOk = (payload: unknown): boolean => privacyRejected(payload).length === 0;

// ── 이벤트 모양(서버 protocol/TeamEventValidator.java와 같은 규칙) ──
const UUID4 = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const COMMON = ['id', 'v', 'workspaceId', 'userId', 'at', 'type'];
type J = Record<string, unknown>;
const isObj = (x: unknown): x is J => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string';
const ident = (x: unknown) => str(x) && x.length > 0;
const uuid = (x: unknown) => str(x) && UUID4.test(x);
const nstr = (x: unknown) => x === null || str(x);
const oneOf = (x: unknown, ...v: string[]) => str(x) && v.includes(x);
const keysExactly = (o: J, names: string[]) => {
  const want = new Set(names);
  const have = Object.keys(o);
  return have.length === want.size && have.every((k) => want.has(k));
};
export function isoDate(x: unknown): boolean {
  if (!str(x)) return false;
  const m = ISO.exec(x);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}
const teamPath = (x: unknown) => ident(x) && classifyTeamPath(x as string).excluded === null;

export function validTeamEvent(e: unknown): boolean {
  if (!isObj(e) || !uuid(e.id) || typeof e.v !== 'number' || e.v !== 1 || !ident(e.workspaceId) || !ident(e.userId) || !isoDate(e.at) || !str(e.type)) return false;
  const f = (...names: string[]) => keysExactly(e, [...COMMON, ...names]);
  switch (e.type) {
    case 'agent_run':
      return f('agentRunId', 'tool', 'taskTitle', 'branch', 'status', 'observe') && uuid(e.agentRunId) && oneOf(e.tool, 'claude-code', 'codex', 'other') && nstr(e.taskTitle) && str(e.branch) &&
        oneOf(e.status, 'running', 'stopped', 'exited', 'error') && oneOf(e.observe, 'hooks', 'herdr', 'process');
    case 'agent_status':
      return f('agentRunId', 'status', 'source') && uuid(e.agentRunId) && oneOf(e.status, 'working', 'waiting', 'idle', 'done', 'unknown') && oneOf(e.source, 'herdr', 'hook', 'process');
    case 'agent_activity':
      return f('agentRunId', 'activity') && uuid(e.agentRunId) && oneOf(e.activity, 'user_input', 'tool_use', 'turn_end');
    case 'file_change':
      return f('agentRunId', 'tool', 'taskTitle', 'branch', 'relativePath', 'changeType', 'category', 'source') && (e.agentRunId === null || uuid(e.agentRunId)) &&
        (e.tool === null || oneOf(e.tool, 'claude-code', 'codex', 'other')) && nstr(e.taskTitle) && str(e.branch) && teamPath(e.relativePath) &&
        oneOf(e.changeType, 'added', 'modified', 'deleted') && oneOf(e.category, 'db-schema', 'dependency', 'infra', 'test', 'api', 'ui', 'docs', 'code') &&
        classifyTeamPath(e.relativePath as string).category === e.category && oneOf(e.source, 'hook:PostToolUse', 'watcher', 'git');
    default:
      return false;
  }
}

// ── 클라이언트 → 서버 메시지 모양(서버 protocol/ClientWsValidator.java와 같은 규칙) ──
const SEQ_MAX = '9223372036854775807';
export const validSeq = (x: unknown): boolean => str(x) && /^(0|[1-9][0-9]*)$/.test(x) && (x.length < SEQ_MAX.length || (x.length === SEQ_MAX.length && x <= SEQ_MAX));
export const PRESENCE_STATES = ['active', 'background', 'sleep', 'elsewhere', 'offline'] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

export function validClientMessage(m: unknown): boolean {
  if (!isObj(m) || !ident(m.t) || !ident(m.rid)) return false;
  switch (m.t) {
    case 'hello': {
      if (!keysExactly(m, ['t', 'rid', 'client', 'workspaces'])) return false;
      const c = m.client, w = m.workspaces;
      if (!isObj(c) || !keysExactly(c, ['app', 'version', 'os']) || c.app !== 'desktop' || !ident(c.version) || !ident(c.os) || !Array.isArray(w) || w.length > 50) return false;
      const seen = new Set<string>();
      return w.every((i) => isObj(i) && keysExactly(i, ['id', 'afterSeq']) && ident(i.id) && !seen.has(i.id as string) && seen.add(i.id as string) && validSeq(i.afterSeq));
    }
    case 'snapshot.subscribe':
      return keysExactly(m, ['t', 'rid', 'workspaceId']) && ident(m.workspaceId);
    case 'snapshot.apply':
      return keysExactly(m, ['t', 'rid', 'workspaceId', 'snapshotToken', 'snapshotSeq', 'stateRevision']) && ident(m.workspaceId) && ident(m.snapshotToken) && validSeq(m.snapshotSeq) && str(m.stateRevision) && /^(0|[1-9][0-9]*)$/.test(m.stateRevision);
    case 'event.publish':
      return keysExactly(m, ['t', 'rid', 'event']) && validTeamEvent(m.event);
    case 'ping':
      return keysExactly(m, ['t', 'rid']);
    case 'presence.update':
      return keysExactly(m, ['t', 'rid', 'workspaceId', 'state']) && ident(m.workspaceId) && oneOf(m.state, ...PRESENCE_STATES);
    default:
      return false;
  }
}

// ── 만들기 ──
/** 팀·이 PC 실행마다 늘 같은 UUID v4(Cadora를 다시 켜도 Herdr로 이어지는 실행은 같은 id). */
export function agentRunUuid(teamId: string, localRunId: string): string {
  const h = createHash('sha256').update(`cadora-run:${teamId}:${localRunId}`).digest('hex').slice(0, 32).split('');
  h[12] = '4';
  h[16] = ((parseInt(h[16] as string, 16) & 0x3) | 0x8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

export type LocalStatus = 'starting' | 'working' | 'waiting' | 'done' | 'idle' | 'stopped' | 'exited';
export type Observe = 'herdr' | 'hooks' | 'process';
/** 이 PC 실행 상태 → agent_run 상태. */
export const runStatusOf = (s: LocalStatus): 'running' | 'stopped' | 'exited' => (s === 'stopped' ? 'stopped' : s === 'exited' ? 'exited' : 'running');
/** 이 PC 실행 상태 → agent_status(시작 중은 보내지 않는다). */
export const agentStatusOf = (s: LocalStatus): 'working' | 'waiting' | 'idle' | 'done' | null =>
  s === 'working' || s === 'waiting' || s === 'idle' || s === 'done' ? s : null;
export const sourceOf = (o: Observe): 'herdr' | 'hook' | 'process' => (o === 'hooks' ? 'hook' : o);

/** 팀에 보낼 수 있는 작업 제목(제어 문자·앞뒤 공백 없이 200자 안). 못 보내면 null. */
export function cleanTitle(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = t.replace(/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return Array.from(s).slice(0, 200).join('');
}

interface Base {
  teamId: string;
  userId: string;
  at?: Date;
}
const common = (b: Base, type: string) => ({ id: randomUUID(), v: 1 as const, workspaceId: b.teamId, userId: b.userId, at: (b.at ?? new Date()).toISOString(), type });

/**
 * 이벤트를 만들어 서버 규칙으로 검사한다. 제목·브랜치 때문에 금지 항목 검사에 걸리면 제목을 빼고, 그래도 걸리면
 * 브랜치를 '-'로 바꿔 본다. 그래도 안 되면(경로 자체가 걸림) null — 보내지 않는다.
 */
function finish<T extends J>(make: (title: string | null, branch: string) => T, title: string | null, branch: string): T | null {
  for (const [t, b] of [[title, branch], [null, branch], [null, '-']] as Array<[string | null, string]>) {
    const e = make(t, b);
    if (validTeamEvent(e) && privacyOk(e)) return e;
  }
  return null;
}

export function agentRunEvent(b: Base, run: { runId: string; taskTitle: string | null; observe: Observe }, status: 'running' | 'stopped' | 'exited' | 'error', branch: string) {
  return finish((taskTitle, br) => ({ ...common(b, 'agent_run'), agentRunId: agentRunUuid(b.teamId, run.runId), tool: 'claude-code', taskTitle, branch: br, status, observe: run.observe }), cleanTitle(run.taskTitle), branch);
}

export function agentStatusEvent(b: Base, runId: string, status: 'working' | 'waiting' | 'idle' | 'done' | 'unknown', observe: Observe) {
  return finish(() => ({ ...common(b, 'agent_status'), agentRunId: agentRunUuid(b.teamId, runId), status, source: sourceOf(observe) }), null, '-');
}

export function fileChangeEvent(
  b: Base,
  c: { relativePath: string; changeType: 'added' | 'modified' | 'deleted'; source: 'watcher' | 'hook:PostToolUse' },
  run: { runId: string; taskTitle: string | null } | null,
  branch: string,
) {
  const k = classifyTeamPath(c.relativePath);
  if (k.excluded || !k.category) return null;
  const category = k.category;
  return finish(
    (taskTitle, br) => ({
      ...common(b, 'file_change'),
      agentRunId: run ? agentRunUuid(b.teamId, run.runId) : null,
      tool: run ? 'claude-code' : null,
      taskTitle,
      branch: br,
      relativePath: c.relativePath,
      changeType: c.changeType,
      category,
      source: c.source,
    }),
    run ? cleanTitle(run.taskTitle) : null,
    branch,
  );
}

let ridSeq = 0;
export const nextRid = (p = 'r'): string => `${p}${(++ridSeq).toString(36)}`;

export function helloMessage(version: string, os: string, teams: Array<{ id: string; afterSeq: string }>) {
  return { t: 'hello', rid: nextRid('h'), client: { app: 'desktop', version, os }, workspaces: teams.map((x) => ({ id: x.id, afterSeq: x.afterSeq })) };
}
export const pingMessage = () => ({ t: 'ping', rid: nextRid('p') });
export const presenceMessage = (teamId: string, state: PresenceState) => ({ t: 'presence.update', rid: nextRid('s'), workspaceId: teamId, state });
export const publishMessage = (event: J) => ({ t: 'event.publish', rid: nextRid('e'), event });
export const snapshotSubscribeMessage = (teamId: string) => ({ t: 'snapshot.subscribe', rid: nextRid('n'), workspaceId: teamId });
export const snapshotApplyMessage = (teamId: string, token: string, snapshotSeq: string, stateRevision: string) => ({ t: 'snapshot.apply', rid: nextRid('n'), workspaceId: teamId, snapshotToken: token, snapshotSeq, stateRevision });

/** 서버 seq 문자열 비교(BIGINT 범위 10진 문자열). */
export function seqGreater(a: string, b: string): boolean {
  if (a.length !== b.length) return a.length > b.length;
  return a > b;
}
