import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamLive, dirKey, titleSimilarity, wsUrl, type LiveAlert, type LiveDeps, type LiveLocalRun, type SocketLike } from './team-live';
import { agentRunUuid, validClientMessage } from './team-protocol';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

class FakeSocket implements SocketLike {
  sent: Array<Record<string, unknown>> = [];
  closed: number | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string, readonly headers: Record<string, string>) {}
  send(data: string) {
    const m = JSON.parse(data);
    expect(validClientMessage(m), JSON.stringify(m)).toBe(true);
    this.sent.push(m);
  }
  close(code?: number) {
    this.closed = code ?? 1000;
  }
  open() {
    this.onopen?.({});
  }
  recv(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop(code: number) {
    this.onclose?.({ code });
  }
  of(t: string) {
    return this.sent.filter((m) => m['t'] === t);
  }
}

const TEAM = 'ws_team1';
const at = '2026-12-07T10:00:00.000Z';
const ev = (type: string, extra: Record<string, unknown>, userId = 'u_other') => ({ id: crypto.randomUUID(), v: 1, workspaceId: TEAM, userId, at, type, ...extra });
const runEv = (runId: string, status: string, userId = 'u_other', title: string | null = '회원가입 API') =>
  ev('agent_run', { agentRunId: runId, tool: 'claude-code', taskTitle: title, branch: 'feature/a', status, observe: 'hooks' }, userId);

function setup(opts: { role?: 'LEADER' | 'MEMBER' | 'VIEWER'; share?: boolean; runs?: unknown[]; alerts?: unknown[]; ledger?: Record<string, string[]> } = {}) {
  const sockets: FakeSocket[] = [];
  const api = vi.fn(async (method: string, path: string, body?: unknown) => {
    if (path.endsWith('/members')) return { status: 200, data: [{ userId: 'u_me', displayName: '나', role: 'LEADER', online: true }, { userId: 'u_other', displayName: '민수', role: 'MEMBER', online: false }] };
    if (path.endsWith('/members/me/privacy')) return { status: 200, data: { shareTaskTitle: method === 'PATCH' ? (body as { shareTaskTitle: boolean }).shareTaskTitle : (opts.share ?? false) } };
    if (path.includes('/runs?active=true')) return { status: 200, data: opts.runs ?? [] };
    if (path.includes('/alerts?status=')) return { status: 200, data: opts.alerts ?? [] };
    if (path.endsWith('/actions')) return { status: 200, data: {} };
    return { status: 404, data: null };
  });
  const auth = { session: 1, status: 'authenticated', userId: 'u_me' as string | null, socketToken: vi.fn(async () => ({ token: `tok${auth.session}`, session: auth.session, base: 'https://cadora.example/v1' })), api };
  const local: LiveLocalRun[] = [];
  const alerts: Array<{ a: LiveAlert; from: string }> = [];
  const deps: LiveDeps = {
    auth,
    enabled: () => true,
    teams: async () => [{ id: TEAM, name: '캡스톤', role: opts.role ?? 'LEADER' }],
    teamOfWorkspace: (wsId) => (wsId === 'w1' ? TEAM : null),
    localRuns: () => local,
    localReady: async () => undefined,
    branchOf: () => 'feature/me',
    version: '0.7.0',
    os: 'win32',
    runLedger: { load: (k) => opts.ledger?.[k] ?? [], save: (k, ids) => { (opts.ledger ??= {})[k] = ids; } },
    socket: (url, headers) => {
      const s = new FakeSocket(url, headers);
      sockets.push(s);
      return s;
    },
    onState: () => undefined,
    onAlert: (a, _t, from) => alerts.push({ a, from }),
  };
  const live = new TeamLive(deps);
  return { live, sockets, api, auth, local, alerts };
}

async function connect(s: ReturnType<typeof setup>, status = 'subscribed') {
  s.live.start();
  await vi.advanceTimersByTimeAsync(0);
  const sock = s.sockets.at(-1)!;
  sock.open();
  const hello = sock.sent[0]!;
  sock.recv({ t: 'hello.ok', rid: hello['rid'], serverTime: at, subscriptions: [{ workspaceId: TEAM, status }] });
  await vi.advanceTimersByTimeAsync(0);
  return sock;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('TeamLive 연결', () => {
  it('wss 주소와 Authorization 헤더로 연결하고 hello 전에는 아무것도 보내지 않는다', async () => {
    const s = setup();
    s.live.start();
    await vi.advanceTimersByTimeAsync(0);
    const sock = s.sockets[0]!;
    expect(sock.url).toBe('wss://cadora.example/v1/ws');
    expect(sock.headers).toEqual({ Authorization: 'Bearer tok1' });
    sock.open();
    expect(sock.sent.map((m) => m['t'])).toEqual(['hello']);
    expect(sock.sent[0]).toMatchObject({ client: { app: 'desktop', version: '0.7.0', os: 'win32' }, workspaces: [{ id: TEAM, afterSeq: '0' }] });
    s.local.push({ runId: 'r1', wsId: 'w1', taskTitle: 't', status: 'working', observe: 'hooks' });
    s.live.onLocalRun(s.local[0]!);
    expect(sock.sent.length).toBe(1); // hello.ok 전
  });

  it('hello.ok 뒤: 접속 상태를 알리고 팀원 · 실행 · 알림 · 공유 설정을 읽는다', async () => {
    const s = setup();
    const sock = await connect(s);
    expect(sock.of('presence.update')).toEqual([expect.objectContaining({ workspaceId: TEAM, state: 'active' })]);
    const paths = s.api.mock.calls.map((c) => c[1]);
    expect(paths).toEqual(expect.arrayContaining([`/workspaces/${TEAM}/members`, `/workspaces/${TEAM}/members/me/privacy`, `/workspaces/${TEAM}/runs?active=true`, `/workspaces/${TEAM}/alerts?status=NEW,NOTIFIED`]));
    const snap = s.live.snapshot();
    expect(snap.conn).toBe('live');
    expect(snap.teams[0]!.members.map((m) => [m.displayName, m.presence])).toEqual([['나', 'online'], ['민수', 'offline']]);
    sock.recv({ t: 'presence', workspaceId: TEAM, userId: 'u_other', state: 'background' });
    expect(s.live.snapshot().teams[0]!.members[1]!.presence).toBe('background');
    s.live.setFocus(false);
    expect(sock.of('presence.update').at(-1)).toMatchObject({ state: 'background' });
  });

  it('받은 이벤트: 피드 · 실행에 반영하고 같은 seq나 규칙에 어긋난 이벤트는 버린다', async () => {
    const s = setup();
    const sock = await connect(s);
    const run = agentRunUuid(TEAM, 'x');
    sock.recv({ t: 'event', seq: '1', stateRevision: '1', event: runEv(run, 'running') });
    sock.recv({ t: 'event', seq: '1', stateRevision: '1', event: runEv(run, 'running') });
    sock.recv({ t: 'event', seq: '2', stateRevision: '2', event: { ...runEv(run, 'running'), prompt: 'x' } });
    sock.recv({ t: 'event', seq: '3', stateRevision: '3', event: ev('file_change', { agentRunId: run, tool: 'claude-code', taskTitle: null, branch: 'feature/a', relativePath: 'src/api/user.ts', changeType: 'modified', category: 'api', source: 'watcher' }) });
    sock.recv({ t: 'event', seq: '4', stateRevision: '4', event: ev('agent_status', { agentRunId: run, status: 'waiting', source: 'hook' }) });
    const t = s.live.snapshot().teams[0]!;
    expect(t.feed.map((f) => f.seq)).toEqual(['1', '3', '4']);
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]).toMatchObject({ userId: 'u_other', taskTitle: '회원가입 API', runStatus: 'running', agentStatus: 'waiting', files: [{ path: 'src/api/user.ts', category: 'api' }] });
    // 다시 연결하면 받은 위치부터
    sock.drop(1006);
    await vi.advanceTimersByTimeAsync(61_000);
    const again = s.sockets.at(-1)!;
    again.open();
    expect(again.sent[0]).toMatchObject({ workspaces: [{ id: TEAM, afterSeq: '4' }] });
  });

  it('내 실행: 한 번에 하나씩 보내고 ack를 받으면 다음을 보낸다. 거절된 것은 버린다', async () => {
    const s = setup();
    const sock = await connect(s);
    s.local.push({ runId: 'r1', wsId: 'w1', taskTitle: '로그인 화면', status: 'working', observe: 'hooks' });
    s.live.onLocalRun(s.local[0]!);
    await vi.advanceTimersByTimeAsync(2000);
    let pubs = sock.of('event.publish');
    expect(pubs).toHaveLength(1);
    expect(pubs[0]!['event']).toMatchObject({ type: 'agent_run', status: 'running', taskTitle: null, branch: 'feature/me', agentRunId: agentRunUuid(TEAM, 'r1') });
    sock.recv({ t: 'error', rid: pubs[0]!['rid'], code: 'privacy_violation', message: 'x' });
    pubs = sock.of('event.publish');
    expect(pubs).toHaveLength(2);
    expect(pubs[1]!['event']).toMatchObject({ type: 'agent_status', status: 'working', source: 'hook' });
    sock.recv({ t: 'ack', rid: pubs[1]!['rid'], eventId: (pubs[1]!['event'] as { id: string }).id, seq: '9' });
    s.local[0]!.status = 'exited';
    s.live.onLocalRun(s.local[0]!);
    expect(sock.of('event.publish').at(-1)!['event']).toMatchObject({ type: 'agent_run', status: 'exited' });
  });

  it('작업 제목은 공유 설정이 켜졌을 때만 보내고, 켜지면 진행 중 실행을 제목과 함께 다시 알린다', async () => {
    const s = setup({ share: false });
    const sock = await connect(s);
    s.local.push({ runId: 'r1', wsId: 'w1', taskTitle: '결제 API', status: 'working', observe: 'herdr' });
    s.live.onLocalRun(s.local[0]!);
    const first = sock.of('event.publish')[0]!;
    expect(first['event']).toMatchObject({ taskTitle: null });
    sock.recv({ t: 'ack', rid: first['rid'], eventId: (first['event'] as { id: string }).id, seq: '1' });
    await s.live.setShareTaskTitle(TEAM, true);
    const last = sock.of('event.publish').at(-1)!['event'];
    expect(last).toMatchObject({ type: 'agent_run', status: 'running', taskTitle: '결제 API' });
  });

  it('토큰이 만료돼 끊기면(4001) 갱신한 토큰으로 다시 연결한다', async () => {
    const s = setup();
    const sock = await connect(s);
    sock.drop(4001);
    await vi.advanceTimersByTimeAsync(400);
    expect(s.auth.socketToken).toHaveBeenLastCalledWith('tok1');
    expect(s.sockets).toHaveLength(2);
  });

  it('알림: 처음 읽은 것은 조용히, 그 뒤 새로 생긴 알림만 알린다', async () => {
    const alert = (id: string) => ({ id, workspaceId: TEAM, recipientId: 'u_me', key: `db|u_other|${id}`, type: 'db', severity: 'high', title: 'DB 스키마 충돌 가능', fromUserId: 'u_other', rule: 'r', file: 'prisma/schema.prisma', branch: 'feature/a', evidence: [crypto.randomUUID()], actions: ['notify', 'evidence', 'dismiss'], status: 'new', createdAt: at });
    const s = setup({ alerts: [alert('a1')] });
    const sock = await connect(s);
    expect(s.alerts).toHaveLength(0);
    expect(s.live.snapshot().teams[0]!.alerts.map((a) => a.id)).toEqual(['a1']);
    s.api.mockImplementationOnce(async () => ({ status: 200, data: [alert('a2'), alert('a1')] }));
    sock.recv({ t: 'state.changed', workspaceId: TEAM, stateRevision: '5', resources: ['alerts'] });
    await vi.advanceTimersByTimeAsync(400);
    expect(s.alerts.map((x) => [x.a.id, x.from])).toEqual([['a2', '민수']]);
    expect(await s.live.alertAction('a2', 'dismiss')).toBe(true);
    expect(s.live.snapshot().teams[0]!.alerts.map((a) => a.id)).toEqual(['a1']);
  });

  it('보기 전용(VIEWER)은 아무것도 보내지 않는다', async () => {
    const s = setup({ role: 'VIEWER' });
    const sock = await connect(s);
    s.local.push({ runId: 'r1', wsId: 'w1', taskTitle: 't', status: 'working', observe: 'hooks' });
    s.live.onLocalRun(s.local[0]!);
    s.live.onLocalFile({ wsId: 'w1', relativePath: 'src/a.ts', changeType: 'modified', source: 'watcher', branch: 'main' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sock.of('event.publish')).toHaveLength(0);
    expect(sock.of('presence.update')).toHaveLength(0);
  });

  it('파일 변경: 같은 경로는 묶고(생김+바뀜=생김, 생김+지움=안 보냄), 민감 · 제외 경로는 보내지 않는다', async () => {
    const s = setup();
    const sock = await connect(s);
    const f = (relativePath: string, changeType: 'added' | 'modified' | 'deleted') => s.live.onLocalFile({ wsId: 'w1', relativePath, changeType, source: 'watcher', branch: 'feature/me' });
    f('src/a.ts', 'added');
    f('src/a.ts', 'modified');
    f('tmp.txt', 'added');
    f('tmp.txt', 'deleted');
    f('.env', 'modified');
    f('node_modules/x/i.js', 'modified');
    await vi.advanceTimersByTimeAsync(2500);
    const pubs = sock.of('event.publish');
    expect(pubs).toHaveLength(1);
    expect(pubs[0]!['event']).toMatchObject({ type: 'file_change', relativePath: 'src/a.ts', changeType: 'added', category: 'code', agentRunId: null });
  });

  it('서버에는 실행 중인데 이 PC에 없는 내 실행은 끝난 것으로 알린다(이 PC가 알린 실행만)', async () => {
    const ghost = agentRunUuid(TEAM, 'old');
    const other = agentRunUuid(TEAM, 'other-pc');
    const row = (id: string) => ({ id, workspaceId: TEAM, userId: 'u_me', tool: 'claude-code', taskTitle: null, branch: 'main', runStatus: 'running', agentStatus: 'working', observe: 'hooks', lastActivityAt: at });
    const ledger: Record<string, string[]> = { [`u_me:${TEAM}`]: [ghost] };
    const s = setup({ runs: [row(ghost), row(other)], ledger });
    const sock = await connect(s);
    await vi.advanceTimersByTimeAsync(0);
    const pubs = sock.of('event.publish');
    expect(pubs).toHaveLength(1);
    expect(pubs[0]!['event']).toMatchObject({ type: 'agent_run', agentRunId: ghost, status: 'exited' });
    expect(ledger[`u_me:${TEAM}`]).toEqual([]);
  });

  it('내 실행을 알리면 이 PC 기록에 남기고, 끝나면 지운다', async () => {
    const ledger: Record<string, string[]> = {};
    const s = setup({ ledger });
    await connect(s);
    s.local.push({ runId: 'r9', wsId: 'w1', taskTitle: 't', status: 'working', observe: 'hooks' });
    s.live.onLocalRun(s.local[0]!);
    expect(ledger[`u_me:${TEAM}`]).toEqual([agentRunUuid(TEAM, 'r9')]);
    s.local[0]!.status = 'exited';
    s.live.onLocalRun(s.local[0]!);
    expect(ledger[`u_me:${TEAM}`]).toEqual([]);
  });

  it('한꺼번에 많이 바뀌어도 공유 자원(DB 스키마 · 의존성 · 인프라) 변경은 보낸다', async () => {
    const s = setup();
    const sock = await connect(s);
    for (let i = 0; i < 30; i++) s.live.onLocalFile({ wsId: 'w1', relativePath: `src/f${i}.ts`, changeType: 'modified', source: 'watcher', branch: 'feature/me' });
    s.live.onLocalFile({ wsId: 'w1', relativePath: 'prisma/schema.prisma', changeType: 'modified', source: 'watcher', branch: 'feature/me' });
    await vi.advanceTimersByTimeAsync(2500);
    // 한 번에 하나씩 보내므로 ack를 돌려주며 모두 꺼낸다
    for (let i = 0; i < 40; i++) {
      const last = sock.of('event.publish').at(-1);
      if (!last) break;
      sock.recv({ t: 'ack', rid: last['rid'], eventId: (last['event'] as { id: string }).id, seq: String(100 + i) });
    }
    const paths = sock.of('event.publish').map((m) => (m['event'] as { relativePath?: string }).relativePath);
    expect(paths.filter((p) => p?.startsWith('src/'))).toHaveLength(20);
    expect(paths).toContain('prisma/schema.prisma');
  });

  it('계정이 바뀌면 받은 상태를 모두 지운다', async () => {
    const s = setup();
    const sock = await connect(s);
    sock.recv({ t: 'event', seq: '1', stateRevision: '1', event: runEv(agentRunUuid(TEAM, 'x'), 'running') });
    s.auth.session = 2;
    s.live.authChanged();
    expect(s.live.snapshot().teams.every((t) => t.feed.length === 0)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    s.sockets.at(-1)!.open();
    expect(s.sockets.at(-1)!.sent[0]).toMatchObject({ workspaces: [{ id: TEAM, afterSeq: '0' }] });
  });
});

describe('보조 규칙', () => {
  it('소켓 주소: https만(루프백은 http 허용)', () => {
    expect(wsUrl('https://h.example/v1')).toBe('wss://h.example/v1/ws');
    expect(wsUrl('http://127.0.0.1:14000/v1/')).toBe('ws://127.0.0.1:14000/v1/ws');
    expect(wsUrl('http://h.example/v1')).toBeNull();
  });
  it('제목 유사도는 서버와 같다(같은 fixture)', () => {
    const cases = JSON.parse(readFileSync(join(__dirname, 'team-fixtures', 'title-similarity.json'), 'utf8')) as Array<{ a: string; b: string; expected: number }>;
    for (const c of cases) expect(titleSimilarity(c.a, c.b), `${c.a} / ${c.b}`).toBeCloseTo(c.expected, 6);
    expect(dirKey('src/api/user.ts')).toBe('src/api/');
    expect(dirKey('a.ts')).toBe('./');
  });
});
