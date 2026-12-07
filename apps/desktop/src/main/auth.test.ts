import { describe, expect, it, vi } from 'vitest';
import { AuthService, guideFor, isGithubVerificationUri, NAME_MAX, networkError, parseServerUrl, safeAvatarUrl } from './auth';
import type { AuthStatus } from '../shared/bridge';

const BASE = 'http://127.0.0.1:4000/v1';
const DEVICE = { deviceCode: 'dc-secret', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', interval: 5, expiresIn: 900 };
const AVATAR = 'https://avatars.githubusercontent.com/u/1?v=4';
const USER = { id: 'c1', displayName: '건한', avatarUrl: AVATAR };
const ME = { ...USER, workspaces: [] };
/** 앱이 화면에 주는 내 정보: 가입 마무리 여부가 붙는다. */
const ME_OUT = { ...ME, needsSignup: false };

type Reply = { status: number; body?: unknown } | Error;
type Handler = (body: Record<string, unknown> | undefined, auth: string | undefined) => Reply | Promise<Reply>;

function fakeServer(routes: Record<string, Handler>) {
  const calls: Array<{ method: string; path: string; body?: Record<string, unknown>; auth?: string; cache?: RequestInit['cache'] }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1/, '');
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, path, body, auth: headers['authorization'], cache: init?.cache });
    const h = routes[`${method} ${path}`];
    const r = h ? await h(body, headers['authorization']) : { status: 404, body: { error: { code: 'not_found' } } };
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { fetchFn, calls };
}

function setup(routes: Record<string, Handler>, opts: { stored?: string | null; serverUrl?: string | null; sleep?: (ms: number) => Promise<void> } = {}) {
  const url = opts.serverUrl === undefined ? BASE : opts.serverUrl;
  const srv = fakeServer(routes);
  const statuses: Array<[AuthStatus, string | undefined]> = [];
  const saved: Array<string | null> = [];
  const opened: string[] = [];
  const sleeps: number[] = [];
  let now = 1_000_000;
  const auth = new AuthService({
    server: () => ({ url, state: url ? 'remote' : 'invalid' }),
    loadRefreshToken: async () => opts.stored ?? null,
    saveRefreshToken: async (t) => {
      saved.push(t);
    },
    openExternal: async (u) => {
      opened.push(u);
    },
    onStatus: (s, m) => statuses.push([s, m]),
    fetch: srv.fetchFn,
    sleep:
      opts.sleep ??
      (async (ms) => {
        sleeps.push(ms);
        now += ms;
      }),
    now: () => now,
  });
  const polls = () => srv.calls.filter((c) => c.path === '/auth/github/poll').length;
  return { auth, srv, statuses, saved, opened, sleeps, polls };
}

const refused = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
const pendingReply = { status: 202, body: { status: 'pending' } };
const loginDone = (at = 'at-1', rt = 'rt-1') => ({ status: 200, body: { accessToken: at, refreshToken: rt, user: USER } });
const meFor = (token: string) => (_b: unknown, auth: string | undefined): Reply => (auth === `Bearer ${token}` ? { status: 200, body: ME } : { status: 401, body: { error: { code: 'unauthenticated' } } });
const never = () => new Promise<void>(() => undefined);

describe('주소 검사', () => {
  it('서버 주소는 https, 또는 이 PC의 http만 받는다', () => {
    expect(parseServerUrl(undefined)).toBe('http://localhost:4000/v1');
    expect(parseServerUrl('https://cadora.example.com/v1/')).toBe('https://cadora.example.com/v1');
    expect(parseServerUrl('http://127.0.0.1:4000/v1')).toBe('http://127.0.0.1:4000/v1');
    expect(parseServerUrl('http://cadora.example.com/v1')).toBeNull();
    expect(parseServerUrl('https://user:pw@cadora.example.com/v1')).toBeNull();
    expect(parseServerUrl('file:///C:/Windows')).toBeNull();
    expect(parseServerUrl('주소 아님')).toBeNull();
  });

  it('로그인 페이지는 https://github.com만, 아바타는 GitHub 아바타 주소만 쓴다', () => {
    expect(isGithubVerificationUri('https://github.com/login/device')).toBe(true);
    expect(isGithubVerificationUri('http://github.com/login/device')).toBe(false);
    expect(isGithubVerificationUri('https://github.com.evil.example/login/device')).toBe(false);
    expect(isGithubVerificationUri('https://user@github.com/login/device')).toBe(false);
    expect(isGithubVerificationUri('https://github.com:8443/login/device')).toBe(false);
    expect(safeAvatarUrl(AVATAR)).toBe(AVATAR);
    expect(safeAvatarUrl('https://evil.example/pixel.png')).toBeNull();
    expect(safeAvatarUrl(null)).toBeNull();
  });
});

describe('Device Flow 로그인', () => {
  it('승인될 때까지 interval마다 묻고, 화면에는 코드·주소·내 정보만 준다', async () => {
    let n = 0;
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': (b) => (b?.['deviceCode'] === 'dc-secret' && ++n >= 3 ? loginDone() : pendingReply),
      'GET /me': meFor('at-1'),
    });
    const start = await t.auth.login();
    expect(start).toEqual({ userCode: 'WDJB-MJHT', verificationUri: DEVICE.verificationUri, expiresAt: expect.any(String) });
    expect(JSON.stringify(start)).not.toContain('dc-secret');
    await vi.waitFor(() => expect(t.auth.status).toBe('authenticated'));
    expect(t.statuses.map((s) => s[0])).toEqual(['pending', 'authenticated']);
    expect(t.sleeps).toEqual([5000, 5000, 5000]);
    expect(t.saved).toEqual(['rt-1']);
    const me = await t.auth.me();
    expect(me).toEqual(ME_OUT);
    expect(JSON.stringify(me)).not.toMatch(/at-1|rt-1|dc-secret/);
  });

  it('slow_down이면 간격을 늘린다(최소 +5초, 서버가 준 retryAfterSeconds 이상)', async () => {
    const replies: Reply[] = [pendingReply, { status: 429, body: { error: { code: 'slow_down', details: { retryAfterSeconds: 12 } } } }, loginDone()];
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => replies.shift() ?? pendingReply,
      'GET /me': meFor('at-1'),
    });
    await t.auth.login();
    await vi.waitFor(() => expect(t.auth.status).toBe('authenticated'));
    expect(t.sleeps).toEqual([5000, 5000, 12000]);
  });

  it('거부(403 device_denied)와 만료(410 device_expired)를 알리고 멈춘다', async () => {
    const denied = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => ({ status: 403, body: { error: { code: 'device_denied' } } }),
    });
    await denied.auth.login();
    await vi.waitFor(() => expect(denied.auth.status).toBe('denied'));
    expect(denied.statuses.at(-1)?.[1]).toContain('거부');
    expect(denied.polls()).toBe(1);
    expect(denied.saved).toEqual([]);

    const expired = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => ({ status: 410, body: { error: { code: 'device_expired' } } }),
    });
    await expired.auth.login();
    await vi.waitFor(() => expect(expired.auth.status).toBe('expired'));
    expect(expired.polls()).toBe(1);
  });

  it('expiresIn이 지나면 더 묻지 않고 만료로 끝낸다', async () => {
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: { ...DEVICE, expiresIn: 6 } }),
      'POST /auth/github/poll': () => pendingReply,
    });
    await t.auth.login();
    await vi.waitFor(() => expect(t.auth.status).toBe('expired'));
    expect(t.polls()).toBe(1);
  });

  it('서버가 github.com이 아닌 주소를 주면 로그인을 시작하지 않고 열지도 않는다', async () => {
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: { ...DEVICE, verificationUri: 'https://evil.example/login/device' } }),
    });
    await expect(t.auth.login()).rejects.toThrow('github.com');
    await expect(t.auth.openVerification()).rejects.toThrow();
    expect(t.opened).toEqual([]);
    expect(t.polls()).toBe(0);
  });

  it('GitHub 페이지는 사용자가 요청할 때만 열고, 취소하면 더 묻지 않는다', async () => {
    const t = setup(
      { 'POST /auth/github/device': () => ({ status: 200, body: DEVICE }), 'POST /auth/github/poll': () => pendingReply },
      { sleep: never },
    );
    await t.auth.login();
    expect(t.opened).toEqual([]);
    await t.auth.openVerification();
    expect(t.opened).toEqual(['https://github.com/login/device']);
    t.auth.cancelLogin();
    expect(t.auth.status).toBe('logged_out');
    await expect(t.auth.openVerification()).rejects.toThrow('진행 중인 로그인');
  });

  it('서버가 꺼져 있거나 주소 설정이 잘못되면 알아볼 수 있는 오류를 낸다', async () => {
    const down = setup({ 'POST /auth/github/device': () => refused() });
    await expect(down.auth.login()).rejects.toMatchObject({ code: 'server_unreachable', message: expect.stringContaining('127.0.0.1:4000') });
    const bad = setup({}, { serverUrl: null });
    await expect(bad.auth.login()).rejects.toMatchObject({ code: 'config' });
    const none = new AuthService({
      server: () => ({ url: null, state: 'needs_client_id' }),
      loadRefreshToken: async () => null,
      saveRefreshToken: async () => undefined,
      openExternal: async () => undefined,
      onStatus: () => undefined,
    });
    expect(none.serverState).toBe('needs_client_id');
    await expect(none.login()).rejects.toMatchObject({ code: 'client_id_missing', message: expect.stringContaining('Client ID') });
    const provider = setup({
      'POST /auth/github/device': () => ({
        status: 503,
        body: { error: { code: 'provider_unavailable', message: 'Device Flow가 꺼져 있어요', details: { reason: 'not_configured' } } },
      }),
    });
    // 서버 원문(영어일 수 있음) 대신 할 일을 알려 준다: 관리자 설정을 기다리거나 로그인 없이 쓰기
    const err = await provider.auth.login().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'provider_unavailable', message: expect.stringContaining('로그인 없이 이 PC 기능만 쓰기') });
    expect((err as Error).message).not.toContain('provider_unavailable');
    expect((err as Error).message).not.toContain('Device Flow가 꺼져 있어요');
  });

  it('서버 계약의 오류를 안내 문구로 바꾼다(요청 제한·GitHub 연결 문제)', async () => {
    const limited = setup({ 'POST /auth/github/device': () => ({ status: 429, body: { error: { code: 'rate_limited', details: { retryAfterSeconds: 42 } } } }) });
    await expect(limited.auth.login()).rejects.toMatchObject({ code: 'rate_limited', message: '로그인 요청이 많아요. 42초 뒤에 다시 시도해 주세요.' });
    // 프록시가 돌려준 429(본문이 계약과 다름)도 같은 안내
    const proxy = setup({ 'POST /auth/github/device': () => ({ status: 429, body: '<html>Too Many Requests</html>' }) });
    await expect(proxy.auth.login()).rejects.toMatchObject({ code: 'rate_limited', message: '로그인 요청이 많아요. 잠시 후 다시 시도해 주세요.' });
    const github = setup({ 'POST /auth/github/device': () => ({ status: 503, body: { error: { code: 'provider_unavailable', message: 'GitHub 502' } } }) });
    await expect(github.auth.login()).rejects.toMatchObject({ code: 'provider_unavailable', message: 'GitHub에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    expect(guideFor('provider_unavailable', { reason: 'not_configured' })).toContain('아직 설정되지 않았어요');
    expect(guideFor('rate_limited', { retryAfterSeconds: 'x' })).toBe('로그인 요청이 많아요. 잠시 후 다시 시도해 주세요.');
    expect(guideFor('unknown_code')).toBeNull();
    for (const t of [limited, proxy, github]) expect(t.polls()).toBe(0);
  });

  it('팀 서버에 등록되지 않은 GitHub 계정(403 account_not_allowed)이면 안내하고 더 묻지 않는다', async () => {
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => ({ status: 403, body: { error: { code: 'account_not_allowed', message: 'not in allowlist' } } }),
    });
    await t.auth.login();
    await vi.waitFor(() => expect(t.auth.status).toBe('denied'));
    expect(t.statuses.at(-1)).toEqual(['denied', '이 팀 서버에 등록된 GitHub 계정이 아니에요. 팀장에게 추가를 요청하세요.']);
    expect(t.polls()).toBe(1);
    expect(t.saved).toEqual([]);
  });

  it('이름이 아주 길어도 로그인은 되고, 화면에는 100자(코드 포인트)까지만 보인다', async () => {
    const long = '가'.repeat(150) + '😀'.repeat(150);
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => ({ status: 200, body: { accessToken: 'at-1', refreshToken: 'rt-1', user: { ...USER, displayName: long } } }),
      'GET /me': (_b, a) => (a === 'Bearer at-1' ? { status: 200, body: { ...ME, displayName: long, workspaces: [{ id: 'w1', name: 'x'.repeat(500), role: 'MEMBER' }] } } : { status: 401 }),
    });
    await t.auth.login();
    await vi.waitFor(() => expect(t.auth.status).toBe('authenticated'));
    const me = await t.auth.me();
    expect(Array.from(me?.displayName ?? '')).toHaveLength(NAME_MAX);
    expect(me?.displayName).toBe('가'.repeat(100));
    expect(me?.workspaces[0]?.name).toHaveLength(200);
  });

  it('로그인되어 있는데 다시 로그인하면, 이전 로그인은 서버에서 끝낸다(best-effort)', async () => {
    const t = setup(
      {
        'POST /auth/refresh': (b) => (b?.['refreshToken'] === 'rt-old' ? { status: 200, body: { accessToken: 'at-old2', refreshToken: 'rt-old2' } } : { status: 401 }),
        'GET /me': (_b, a) => (a === 'Bearer at-old2' || a === 'Bearer at-new' ? { status: 200, body: ME } : { status: 401 }),
        'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
        'POST /auth/github/poll': () => loginDone('at-new', 'rt-new'),
        'POST /auth/logout': () => ({ status: 204 }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect(t.auth.status).toBe('authenticated');
    await t.auth.login();
    await vi.waitFor(() => expect(t.srv.calls.some((c) => c.path === '/auth/logout')).toBe(true));
    expect(t.srv.calls.find((c) => c.path === '/auth/logout')).toMatchObject({ body: { refreshToken: 'rt-old2' }, auth: 'Bearer at-old2' });
    await vi.waitFor(() => expect(t.auth.status).toBe('authenticated'));
    expect(t.saved.at(-1)).toBe('rt-new');
  });
});

describe('세션 유지와 갱신', () => {
  it('실시간 연결 토큰: 곧 만료되는 access token이면 먼저 갱신하고, 넉넉하면 그대로 쓴다', async () => {
    const jwt = (expSec: number) => `h.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')}.s`;
    let n = 0;
    const t = setup(
      {
        'POST /auth/refresh': () => ({ status: 200, body: { accessToken: n++ === 0 ? jwt(1030) : jwt(9000), refreshToken: `rt-${n}` } }),
        'GET /me': () => ({ status: 200, body: ME }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect(t.auth.status).toBe('authenticated');
    expect((await t.auth.socketToken())?.token).toBe(jwt(9000)); // 30초 남음 → 갱신
    expect((await t.auth.socketToken())?.token).toBe(jwt(9000)); // 넉넉함 → 그대로
    expect(t.srv.calls.filter((c) => c.path === '/auth/refresh')).toHaveLength(2);
  });

  it('앱을 다시 켜면 저장된 refresh token으로 세션을 되살리고 새 토큰을 저장한다', async () => {
    const t = setup(
      {
        'POST /auth/refresh': (b) => (b?.['refreshToken'] === 'rt-old' ? { status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } } : { status: 401 }),
        'GET /me': meFor('at-2'),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect(t.auth.status).toBe('authenticated');
    expect(t.saved).toEqual(['rt-2']);
    expect(await t.auth.me()).toEqual(ME_OUT);
  });

  it('폐기된 refresh token이면 지우고 만료를 알린다', async () => {
    const t = setup({ 'POST /auth/refresh': () => ({ status: 401, body: { error: { code: 'unauthenticated' } } }) }, { stored: 'rt-revoked' });
    await t.auth.init();
    expect(t.auth.status).toBe('expired');
    expect(t.saved).toEqual([null]);
    expect(await t.auth.me()).toBeNull();
  });

  it('서버가 꺼져 있으면 토큰을 지우지 않고, 서버가 돌아오면 다시 붙는다', async () => {
    let up = false;
    const t = setup(
      {
        'POST /auth/refresh': () => (up ? { status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } } : refused()),
        'GET /me': meFor('at-2'),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect(t.auth.status).toBe('logged_out');
    expect(t.saved).toEqual([]);
    await expect(t.auth.me()).rejects.toMatchObject({ code: 'server_unreachable' });
    up = true;
    expect(await t.auth.me()).toEqual(ME_OUT);
    expect(t.saved).toEqual(['rt-2']);
  });

  it('갱신 응답을 잃어도(시간 초과·인증서·알 수 없는 응답) 토큰을 지우지 않고, 서버가 401을 줄 때만 지운다', async () => {
    // 응답을 잃은 사이 서버가 이미 토큰을 바꿨다면: 다음 갱신에서 서버가 재사용을 알아채고 401을 준다(§6.3).
    const replies: Reply[] = [
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      new Error('net::ERR_CERT_AUTHORITY_INVALID'),
      { status: 200, body: '<html>wifi login</html>' },
      { status: 502, body: '<html>Bad Gateway</html>' },
      { status: 401, body: { error: { code: 'unauthenticated' } } },
    ];
    const t = setup({ 'POST /auth/refresh': () => replies.shift() ?? { status: 500 } }, { stored: 'rt-old' });
    await t.auth.init();
    expect(t.auth.status).toBe('logged_out');
    await expect(t.auth.me()).rejects.toMatchObject({ code: 'tls', message: expect.stringContaining('인증서') });
    await expect(t.auth.me()).rejects.toMatchObject({ code: 'invalid_response' });
    await expect(t.auth.me()).rejects.toMatchObject({ code: 'http_502' });
    expect(t.saved).toEqual([]);
    expect(t.statuses).toEqual([]);
    expect(await t.auth.me()).toBeNull();
    expect(t.auth.status).toBe('expired');
    expect(t.saved).toEqual([null]);
    for (const c of t.srv.calls) expect(c.body?.['refreshToken']).toBe('rt-old');
  });

  it('갱신이 403이면 토큰을 지우지 않고 이유를 알린다', async () => {
    const t = setup({ 'POST /auth/refresh': () => ({ status: 403, body: { error: { code: 'account_not_allowed' } } }) }, { stored: 'rt-old' });
    await t.auth.init();
    await expect(t.auth.me()).rejects.toMatchObject({ code: 'account_not_allowed', message: expect.stringContaining('팀장에게') });
    expect(t.saved).toEqual([]);
    expect(t.auth.status).toBe('logged_out');
  });

  it('Electron net.fetch 오류(net::ERR_…)도 연결 실패로 알아본다', () => {
    expect(networkError(BASE, new Error('net::ERR_CONNECTION_REFUSED'))).toMatchObject({ code: 'server_unreachable', message: expect.stringContaining('127.0.0.1:4000') });
    expect(networkError(BASE, new Error('net::ERR_NAME_NOT_RESOLVED'))).toMatchObject({ code: 'server_unreachable' });
    expect(networkError(BASE, new Error('net::ERR_INTERNET_DISCONNECTED'))).toMatchObject({ code: 'server_unreachable' });
    expect(networkError(BASE, new Error('net::ERR_CERT_DATE_INVALID'))).toMatchObject({ code: 'tls' });
    expect(networkError(BASE, new Error('net::ERR_CONNECTION_RESET'))).toMatchObject({ code: 'network' });
    expect(networkError(BASE, refused())).toMatchObject({ code: 'server_unreachable' });
  });

  it('로그인한 상태에서 access token이 거부되면(401) 한 번만 갱신하고, 갱신도 401이면 로그인 화면으로 보낸다', async () => {
    let refreshOk = true;
    const t = setup(
      {
        'POST /auth/refresh': () => (refreshOk ? { status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } } : { status: 401, body: { error: { code: 'unauthenticated' } } }),
        'GET /me': (_b, a) => (refreshOk && a === 'Bearer at-2' ? { status: 200, body: ME } : { status: 401, body: { error: { code: 'unauthenticated' } } }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect(t.auth.status).toBe('authenticated');
    refreshOk = false; // 다른 기기에서 로그아웃: 이 세션의 토큰이 모두 폐기됨
    const before = t.srv.calls.filter((c) => c.path === '/auth/refresh').length;
    expect(await t.auth.me()).toBeNull();
    expect(t.srv.calls.filter((c) => c.path === '/auth/refresh').length - before).toBe(1);
    expect(t.auth.status).toBe('expired');
    expect(t.saved.at(-1)).toBeNull();
  });

  it('갱신을 기다리는 사이 로그아웃하면, 늦게 온 새 토큰으로 로그인을 되살리지 않는다', async () => {
    let release: (r: Reply) => void = () => undefined;
    let hold = false;
    const t = setup(
      {
        'POST /auth/refresh': () => (hold ? new Promise<Reply>((r) => (release = r)) : { status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } }),
        'GET /me': (_b, a) => (!hold && a === 'Bearer at-2' ? { status: 200, body: ME } : { status: 401 }),
        'POST /auth/logout': () => ({ status: 204 }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    hold = true; // 서버가 at-2를 거부 → 앱이 갱신을 보내고, 그 응답이 로그아웃보다 늦게 온다
    const pendingMe = t.auth.me();
    await vi.waitFor(() => expect(t.srv.calls.filter((c) => c.path === '/auth/refresh')).toHaveLength(2));
    await t.auth.logout();
    expect(t.srv.calls.find((c) => c.path === '/auth/logout')).toMatchObject({ body: { refreshToken: 'rt-2' }, auth: 'Bearer at-2' });
    release({ status: 200, body: { accessToken: 'at-late', refreshToken: 'rt-late' } });
    expect(await pendingMe).toBeNull();
    expect(t.auth.status).toBe('logged_out');
    expect(t.saved).not.toContain('rt-late');
    expect(t.saved.at(-1)).toBeNull();
    expect(await t.auth.me()).toBeNull();
  });

  it('내 정보를 기다리는 사이 로그아웃하면, 늦게 온 응답으로 로그인 상태가 되지 않는다', async () => {
    let release: (r: Reply) => void = () => undefined;
    let slow = false;
    const t = setup(
      {
        'POST /auth/refresh': () => ({ status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } }),
        'GET /me': () => (slow ? new Promise<Reply>((r) => (release = r)) : { status: 200, body: ME }),
        'POST /auth/logout': () => ({ status: 204 }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    slow = true;
    const pendingMe = t.auth.me();
    await vi.waitFor(() => expect(t.srv.calls.filter((c) => c.path === '/me')).toHaveLength(2));
    await t.auth.logout();
    release({ status: 200, body: ME });
    expect(await pendingMe).toBeNull();
    expect(t.auth.status).toBe('logged_out');
    expect(t.statuses.at(-1)?.[0]).toBe('logged_out');
  });

  it('동시에 401을 받아도 갱신 요청은 하나만 보낸다', async () => {
    let valid = 'at-2';
    let n = 1;
    const t = setup(
      {
        'POST /auth/refresh': () => {
          n += 1;
          valid = `at-${n}`;
          return { status: 200, body: { accessToken: valid, refreshToken: `rt-${n}` } };
        },
        'GET /me': (_b, auth) => (auth === `Bearer ${valid}` ? { status: 200, body: ME } : { status: 401 }),
      },
      { stored: 'rt-1' },
    );
    await t.auth.init(); // 갱신 1번 → at-2
    valid = 'none'; // 서버가 at-2를 더는 받지 않는다
    const [a, b] = await Promise.all([t.auth.me(), t.auth.me()]);
    expect(a).toEqual(ME_OUT);
    expect(b).toEqual(ME_OUT);
    expect(t.srv.calls.filter((c) => c.path === '/auth/refresh')).toHaveLength(2);
  });

  it('로그아웃은 서버에 refresh token 폐기를 요청하고, 실패해도 이 PC의 로그인 정보를 지운다', async () => {
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => loginDone(),
      'GET /me': meFor('at-1'),
      'POST /auth/logout': () => ({ status: 204 }),
    });
    await t.auth.login();
    await vi.waitFor(() => expect(t.auth.status).toBe('authenticated'));
    await t.auth.logout();
    const call = t.srv.calls.find((c) => c.path === '/auth/logout');
    expect(call).toMatchObject({ method: 'POST', body: { refreshToken: 'rt-1' }, auth: 'Bearer at-1' });
    expect(t.saved.at(-1)).toBeNull();
    expect(t.auth.status).toBe('logged_out');
    expect(await t.auth.me()).toBeNull();

    const broken = setup(
      { 'POST /auth/refresh': () => ({ status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } }), 'GET /me': meFor('at-2'), 'POST /auth/logout': () => refused() },
      { stored: 'rt-old' },
    );
    await broken.auth.init();
    await broken.auth.logout();
    expect(broken.saved.at(-1)).toBeNull();
    expect(broken.auth.status).toBe('logged_out');
  });

  it('서버가 준 아바타가 GitHub 주소가 아니면 화면에 넘기지 않는다', async () => {
    const t = setup(
      {
        'POST /auth/refresh': () => ({ status: 200, body: { accessToken: 'at-2', refreshToken: 'rt-2' } }),
        'GET /me': () => ({ status: 200, body: { ...ME, avatarUrl: 'https://evil.example/pixel.png' } }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect((await t.auth.me())?.avatarUrl).toBeNull();
  });
});

describe('회원가입(첫 GitHub 로그인)', () => {
  it('처음 온 사람은 needsSignup이 붙고, 이름을 정하면 풀린다(PATCH /me)', async () => {
    let registered = false;
    let name = '건한';
    const me = () => ({ ...USER, displayName: name, workspaces: [], needsSignup: !registered });
    const t = setup({
      'POST /auth/github/device': () => ({ status: 200, body: DEVICE }),
      'POST /auth/github/poll': () => ({ status: 200, body: { accessToken: 'at-1', refreshToken: 'rt-1', user: USER, needsSignup: true } }),
      'GET /me': (_b, a) => (a === 'Bearer at-1' ? { status: 200, body: me() } : { status: 401 }),
      'PATCH /me': (b, a) => {
        if (a !== 'Bearer at-1') return { status: 401 };
        name = String(b?.['displayName']);
        registered = true;
        return { status: 200, body: me() };
      },
    });
    await t.auth.login();
    await vi.waitFor(() => expect(t.auth.status).toBe('authenticated'));
    expect((await t.auth.me())?.needsSignup).toBe(true);
    const done = await t.auth.updateProfile('김건한');
    expect(done).toMatchObject({ displayName: '김건한', needsSignup: false });
    expect(t.srv.calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/me', body: { displayName: '김건한' }, auth: 'Bearer at-1' });
    expect((await t.auth.me())?.needsSignup).toBe(false);
  });

  it('로그인 전에는 가입 마무리를 할 수 없다', async () => {
    const t = setup({});
    await expect(t.auth.updateProfile('누구')).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});

describe('팀 서버 API 호출(api)', () => {
  const tokens = (at: string, rt: string) => ({ status: 200, body: { accessToken: at, refreshToken: rt } });
  /** rt-old → at-2/rt-2, rt-2 → at-3/rt-3 로 차례로 갱신해 주는 서버 */
  const rotating = () => (b: Record<string, unknown> | undefined): Reply =>
    b?.['refreshToken'] === 'rt-old' ? tokens('at-2', 'rt-2') : b?.['refreshToken'] === 'rt-2' ? tokens('at-3', 'rt-3') : { status: 401 };

  it('로그인한 계정의 access token으로 보내고 응답 본문을 돌려준다(빈 본문은 null)', async () => {
    const t = setup(
      {
        'POST /auth/refresh': rotating(),
        'GET /me': meFor('at-2'),
        'GET /workspaces': (_b, a) => (a === 'Bearer at-2' ? { status: 200, body: [{ id: 'w1' }] } : { status: 401 }),
        'DELETE /invites/i1': (_b, a) => (a === 'Bearer at-2' ? { status: 204 } : { status: 401 }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    expect(await t.auth.api('GET', '/workspaces')).toEqual({ status: 200, data: [{ id: 'w1' }] });
    expect(await t.auth.api('DELETE', '/invites/i1')).toEqual({ status: 204, data: null });
    expect(t.auth.userId).toBe('c1');
    // 초대 코드가 주소에 들어가므로 응답을 디스크 캐시에 남기지 않는다(모든 요청).
    expect(t.srv.calls.length).toBeGreaterThan(0);
    expect(t.srv.calls.every((c) => c.cache === 'no-store')).toBe(true);
  });

  it('access token이 만료(401)되면 한 번만 갱신해 다시 보내고, 또 401이면 더 묻지 않는다', async () => {
    // 갱신은 언제나 된다: rt-N → at-(N+1)/rt-(N+1)
    let n = 1;
    const t = setup(
      {
        'POST /auth/refresh': () => (++n, tokens(`at-${n}`, `rt-${n}`)),
        'GET /me': meFor('at-2'),
        'GET /workspaces': (_b, a) => (a === 'Bearer at-3' ? { status: 200, body: [] } : { status: 401 }),
        'GET /workspaces/w9': () => ({ status: 401, body: { error: { code: 'unauthenticated' } } }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    const count = (from: number, key: string) => t.srv.calls.slice(from).filter((c) => `${c.method} ${c.path}` === key).length;
    let from = t.srv.calls.length;
    expect(await t.auth.api('GET', '/workspaces')).toEqual({ status: 200, data: [] });
    expect([count(from, 'GET /workspaces'), count(from, 'POST /auth/refresh')]).toEqual([2, 1]);
    expect(t.saved.at(-1)).toBe('rt-3');
    from = t.srv.calls.length;
    expect((await t.auth.api('GET', '/workspaces/w9')).status).toBe(401);
    expect([count(from, 'GET /workspaces/w9'), count(from, 'POST /auth/refresh')]).toEqual([2, 1]);
    expect(t.auth.status).toBe('authenticated');
  });

  it('갱신도 거절되면(401) 로그인이 끝나고 unauthenticated로 멈춘다', async () => {
    const t = setup(
      {
        'POST /auth/refresh': (b) => (b?.['refreshToken'] === 'rt-old' ? tokens('at-2', 'rt-2') : { status: 401 }),
        'GET /me': meFor('at-2'),
        'GET /workspaces': () => ({ status: 401 }),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    await expect(t.auth.api('GET', '/workspaces')).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(t.auth.status).toBe('expired');
    expect(t.saved.at(-1)).toBeNull();
    expect(t.auth.userId).toBeNull();
  });

  it('로그인하지 않았으면 보내지 않는다', async () => {
    const t = setup({});
    await t.auth.init();
    await expect(t.auth.api('GET', '/workspaces')).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(t.srv.calls.filter((c) => c.path === '/workspaces')).toEqual([]);
  });

  it('기다리는 사이 로그아웃하면 앞 계정의 응답을 버린다', async () => {
    let release: (() => void) | undefined;
    const t = setup(
      {
        'POST /auth/refresh': rotating(),
        'GET /me': meFor('at-2'),
        'POST /auth/logout': () => ({ status: 204 }),
        'GET /workspaces': () => new Promise<Reply>((res) => (release = () => res({ status: 200, body: [{ id: 'old-account-team' }] }))),
      },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    const pending = t.auth.api('GET', '/workspaces');
    await vi.waitFor(() => expect(release).toBeDefined());
    await t.auth.logout();
    release?.();
    await expect(pending).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('서버에 닿지 않으면 로그인을 지우지 않고 연결 오류로 알린다', async () => {
    const t = setup(
      { 'POST /auth/refresh': rotating(), 'GET /me': meFor('at-2'), 'GET /workspaces': () => refused() },
      { stored: 'rt-old' },
    );
    await t.auth.init();
    await expect(t.auth.api('GET', '/workspaces')).rejects.toMatchObject({ code: 'server_unreachable' });
    expect(t.auth.status).toBe('authenticated');
    expect(t.saved).not.toContain(null);
  });
});
