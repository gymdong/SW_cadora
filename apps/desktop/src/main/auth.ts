/**
 * Cadora 계정 로그인(API.md §1.1·§1.2·§6.3·§7.1). Cadora 서버를 거치는 GitHub Device Flow다.
 *
 * - 화면(renderer)에는 userCode·verificationUri·Me만 넘긴다. deviceCode와 토큰은 main 밖으로 나가지 않는다.
 * - access token은 메모리에만 둔다. refresh token은 saveRefreshToken으로 넘겨 safeStorage로 암호화해 둔다(§6.3).
 * - 기기 코드·토큰은 로그와 오류 메시지에 넣지 않는다(§7.1).
 * - 서버 주소는 https만 쓴다. 개발용 http는 이 PC(loopback)만 허용한다.
 * - 서버가 준 로그인 주소는 https://github.com 일 때만 연다(서버가 아무 주소나 열게 하지 않는다).
 * - electron을 import하지 않는다. safeStorage·shell·net.fetch는 index.ts가 넣어 주고, 단위 테스트는 가짜를 넣는다.
 *   net.fetch는 Chromium 네트워크를 써서 시스템 프록시와 Windows 인증서 저장소를 따른다(학교·회사 네트워크).
 * - 저장한 refresh token은 서버가 401로 "더는 쓸 수 없다"고 답할 때만 지운다. 연결 실패·시간 초과·인증서 오류·
 *   알 수 없는 응답이면 그대로 두고 다음에 다시 시도한다. 응답만 잃어서 서버가 이미 토큰을 바꿨다면,
 *   다음 갱신에서 서버가 재사용을 알아채고 401을 주므로 그때 지운다(§6.3).
 * - 기다리는 사이 로그아웃했거나 다른 계정으로 로그인했으면, 늦게 온 응답은 버린다(지운 로그인을 되살리지 않게).
 */
import { z } from 'zod';
import type { AuthStatus, LoginStart, Me } from '../shared/bridge';

/** API.md §0의 개발 서버 주소. CADORA_SERVER_URL로 바꾼다. */
export const DEFAULT_SERVER_URL = 'http://localhost:4000/v1';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** 서버 주소를 검사한다. https, 또는 이 PC의 http만 받는다. 올바르지 않으면 null. 끝의 /는 뗀다. */
export function parseServerUrl(raw: string | undefined): string | null {
  try {
    const u = new URL(raw === undefined || raw === '' ? DEFAULT_SERVER_URL : raw);
    if (u.username || u.password || u.search || u.hash) return null;
    const ok = u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
    return ok ? u.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

/** GitHub 기기 인증 페이지(https://github.com/…)인지. */
export function isGithubVerificationUri(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'github.com' && !u.port && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** GitHub 아바타 주소만 화면에 넘긴다(서버가 준 임의 주소의 이미지를 불러오지 않게). */
export function safeAvatarUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'avatars.githubusercontent.com' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

const NOT_CONFIGURED = '팀 서버에 GitHub 로그인이 아직 설정되지 않았어요. 설정될 때까지는 아래 "로그인 없이 이 PC 기능만 쓰기"로 사용할 수 있어요.';
const ACCOUNT_NOT_ALLOWED = '이 팀 서버에 등록된 GitHub 계정이 아니에요. 팀장에게 추가를 요청하세요.';

/**
 * 사용자가 할 일이 정해진 서버 오류(API.md §1.1): 서버 원문(영어일 수 있음) 대신 이 안내를 보여 준다. 없으면 null.
 * - rate_limited(429): details.retryAfterSeconds초 뒤에 다시
 * - provider_unavailable(503): details.reason이 not_configured면 아직 설정 전, 아니면 GitHub 연결 문제
 * - account_not_allowed(403): 팀 서버 허용 목록에 없는 GitHub 계정
 */
export function guideFor(code: string, details?: Record<string, unknown>): string | null {
  if (code === 'rate_limited') {
    const s = Number(details?.['retryAfterSeconds']);
    return Number.isFinite(s) && s > 0
      ? `로그인 요청이 많아요. ${Math.ceil(Math.min(s, 86_400))}초 뒤에 다시 시도해 주세요.`
      : '로그인 요청이 많아요. 잠시 후 다시 시도해 주세요.';
  }
  if (code === 'provider_unavailable') return details?.['reason'] === 'not_configured' ? NOT_CONFIGURED : 'GitHub에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.';
  if (code === 'account_not_allowed') return ACCOUNT_NOT_ALLOWED;
  return null;
}

/** 서버는 이름을 100자(코드 포인트)로 자른다. 더 긴 값이 와도 로그인을 실패시키지 않고 화면용으로 자른다. */
export const NAME_MAX = 100;
const clip = (s: string, max: number) => {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') : s;
};

export class AuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

const Str = (max: number) => z.string().min(1).max(max);
const UserSchema = z.object({ id: Str(128), displayName: z.string().transform((s) => clip(s, NAME_MAX)), avatarUrl: z.string().max(2048).nullable() });
const MeSchema = UserSchema.extend({
  workspaces: z.array(z.object({ id: Str(128), name: z.string().transform((s) => clip(s, 200)), role: z.enum(['LEADER', 'MEMBER', 'VIEWER']) })).max(500),
  /** 데모 확장: 첫 로그인 뒤 가입 마무리(이름 확인·공유 범위 동의)가 남았는지. 없으면 false로 본다. */
  needsSignup: z.boolean().optional(),
});
const DeviceSchema = z.object({
  deviceCode: Str(1024),
  userCode: Str(64),
  verificationUri: Str(2048),
  interval: z.number().int().min(0).max(600),
  expiresIn: z.number().int().min(1).max(7200),
});
const TokensSchema = z.object({ accessToken: Str(8192), refreshToken: Str(8192) });

/** access token(JWT)의 만료 시각(ms). 서명은 보지 않고 미리 갱신할지 정하는 데만 쓴다. 읽지 못하면 null. */
export function jwtExpMs(token: string): number | null {
  const part = token.split('.')[1];
  if (!part || part.length > 4096) return null;
  try {
    const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof v.exp === 'number' && Number.isFinite(v.exp) ? v.exp * 1000 : null;
  } catch {
    return null;
  }
}
const LoginDoneSchema = TokensSchema.extend({ user: UserSchema, needsSignup: z.boolean().optional() });
const ErrorSchema = z.object({
  error: z.object({ code: z.string().max(100), message: z.string().max(500).optional(), details: z.record(z.string(), z.unknown()).optional() }),
});

interface Reply {
  status: number;
  data: unknown;
}

/** 팀 서버 API 호출(api) 결과. 본문은 JSON으로 읽은 값이고, 비었으면(204 등) null이다. */
export type ApiReply = Reply;
export type ApiMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

function errorOf(data: unknown): { code?: string; message?: string; details?: Record<string, unknown> } {
  const p = ErrorSchema.safeParse(data);
  return p.success ? p.data.error : {};
}

/** 요청이 서버에 닿지 않은 연결 오류. Node fetch는 cause.code로, Electron net.fetch는 "net::ERR_…" 메시지로 알려 준다. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
const NOT_SENT_NET =
  /^net::ERR_(CONNECTION_REFUSED|CONNECTION_TIMED_OUT|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_UNREACHABLE|ADDRESS_INVALID|INTERNET_DISCONNECTED|NETWORK_ACCESS_DENIED|PROXY_CONNECTION_FAILED)\b/;
const TLS_NET = /^net::ERR_(CERT_|SSL_|BAD_SSL_)/;

/** fetch 실패를 화면에 보여 줄 오류로 바꾼다. 어느 경우든 저장한 로그인은 지우지 않는다. */
export function networkError(base: string, err: unknown): AuthError {
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  const msg = err instanceof Error ? err.message : '';
  let host = '';
  try {
    host = new URL(base).host;
  } catch {
    /* 주소는 parseServerUrl로 검사한 값이다 */
  }
  if ((typeof code === 'string' && NOT_SENT.has(code)) || NOT_SENT_NET.test(msg)) {
    return new AuthError('server_unreachable', `Cadora 서버(${host})에 연결할 수 없어요. 서버가 켜져 있는지 확인해 주세요.`);
  }
  if (TLS_NET.test(msg) || (typeof code === 'string' && /CERT|SSL|TLS/.test(code))) {
    return new AuthError('tls', `Cadora 서버(${host})의 보안 연결(인증서)을 확인하지 못했어요. 학교·회사 네트워크라면 프록시·백신의 HTTPS 검사 설정을 확인해 주세요.`);
  }
  return new AuthError('network', 'Cadora 서버와 통신하지 못했어요. 잠시 후 다시 시도해 주세요.');
}

/** remote: 팀 서버. local: 앱 안 임시 서버. invalid: 서버 주소 설정 오류. needs_client_id: 임시 서버에 쓸 GitHub Client ID가 없음. */
export type ServerState = 'remote' | 'local' | 'invalid' | 'needs_client_id' | 'unavailable';

export interface AuthDeps {
  /** 지금 쓸 서버. 앱 안 임시 서버는 Client ID를 넣은 뒤에 생기므로 매번 묻는다. */
  server(): { url: string | null; state: ServerState };
  loadRefreshToken(): Promise<string | null>;
  /** null이면 지운다. 암호화를 쓸 수 없으면 throw한다(그러면 앱이 켜져 있는 동안만 로그인이 유지된다). */
  saveRefreshToken(token: string | null): Promise<void>;
  openExternal(url: string): Promise<void>;
  onStatus(status: AuthStatus, message?: string): void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
}

export class AuthService {
  private statusValue: AuthStatus = 'logged_out';
  private meValue: Me | null = null;
  private access: string | null = null;
  private refreshToken: string | null = null;
  private pending: { userCode: string; verificationUri: string; expiresAt: number } | null = null;
  private loginGen = 0;
  /** 로그인 정보가 지워지거나 다른 로그인으로 바뀔 때마다 늘어난다(늦게 온 응답을 버릴 때 쓴다). */
  private sessionGen = 0;
  private refreshing: Promise<'ok' | 'invalid'> | null = null;
  private restoring: Promise<void> | null = null;
  private restoreError: AuthError | null = null;
  private quiet = false;
  private disposed = false;
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: AuthDeps) {
    this.f = deps.fetch ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = deps.now ?? Date.now;
  }

  get status(): AuthStatus {
    return this.statusValue;
  }

  get server(): string | null {
    return this.deps.server().url;
  }

  /** 앱 시작 때: 저장된 refresh token이 있으면 세션을 되살린다. 서버가 꺼져 있으면 토큰은 두고 다음 me()에서 다시 시도한다. */
  async init(): Promise<void> {
    let token: string | null;
    try {
      token = await this.deps.loadRefreshToken();
    } catch {
      token = null;
    }
    if (!token || this.disposed) return;
    this.refreshToken = token;
    await this.restore();
  }

  /** Device Flow를 시작한다(§1.1). 승인은 백그라운드에서 interval마다 묻고, 결과는 onStatus로 알린다. */
  async login(): Promise<LoginStart> {
    const base = this.requireServer();
    this.cancelLogin(false);
    const r = await this.call(base, 'POST', '/auth/github/device', {});
    if (r.status !== 200) throw this.replyError(r, 'GitHub 로그인을 시작하지 못했어요.');
    const p = DeviceSchema.safeParse(r.data);
    if (!p.success) throw new AuthError('invalid_response', '서버 응답 형식이 API 계약(§7.1)과 달라요.');
    if (!isGithubVerificationUri(p.data.verificationUri)) {
      throw new AuthError('invalid_response', '서버가 준 로그인 주소가 github.com이 아니어서 열지 않았어요.');
    }
    const expiresAt = this.now() + p.data.expiresIn * 1000;
    const gen = ++this.loginGen;
    this.pending = { userCode: p.data.userCode, verificationUri: p.data.verificationUri, expiresAt };
    this.setStatus('pending');
    void this.poll(gen, base, p.data.deviceCode, Math.max(1, p.data.interval), expiresAt);
    return { userCode: p.data.userCode, verificationUri: p.data.verificationUri, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** 진행 중인 로그인을 멈춘다. 서버의 기기 코드는 만료되면 사라진다. */
  cancelLogin(emit = true): void {
    this.loginGen++;
    if (!this.pending) return;
    this.pending = null;
    if (emit) this.setStatus(this.meValue && this.access ? 'authenticated' : 'logged_out');
  }

  /** 사용자가 버튼을 눌렀을 때만 GitHub 인증 페이지를 기본 브라우저로 연다. */
  async openVerification(): Promise<void> {
    const p = this.pending;
    if (!p) throw new AuthError('no_login', '진행 중인 로그인이 없어요.');
    if (!isGithubVerificationUri(p.verificationUri)) throw new AuthError('invalid_response', '로그인 주소가 github.com이 아니어서 열지 않았어요.');
    await this.deps.openExternal(p.verificationUri);
  }

  /** 로그인되어 있으면 내 정보(§1.2), 아니면 null. 저장된 로그인이 있는데 서버에 닿지 못하면 throw한다. */
  async me(): Promise<Me | null> {
    if (this.restoring) await this.restoring;
    if (this.statusValue === 'authenticated' && this.access) {
      try {
        await this.loadMe();
      } catch {
        /* 서버에 잠깐 닿지 못하면 마지막으로 받은 정보를 쓴다 */
      }
      return this.statusValue === 'authenticated' ? this.meValue : null;
    }
    if (this.statusValue !== 'pending' && this.refreshToken && !this.access) {
      await this.restore();
      if (this.restoreError) throw this.restoreError;
    }
    return this.statusValue === 'authenticated' ? this.meValue : null;
  }

  /** 서버에 refresh token 폐기를 요청하고(§7.1), 서버에 닿지 못해도 이 PC의 로그인 정보는 지운다. */
  async logout(): Promise<void> {
    this.cancelLogin(false);
    const base = this.deps.server().url;
    this.quiet = true;
    try {
      if (base && this.refreshToken) {
        if (!this.access) await this.refresh();
        if (this.access && this.refreshToken) {
          let r = await this.call(base, 'POST', '/auth/logout', { refreshToken: this.refreshToken }, this.access);
          if (r.status === 401 && (await this.refresh()) === 'ok' && this.access && this.refreshToken) {
            r = await this.call(base, 'POST', '/auth/logout', { refreshToken: this.refreshToken }, this.access);
          }
        }
      }
    } catch {
      /* 서버에 알리지 못해도 이 PC의 로그인 정보는 지운다 */
    } finally {
      this.quiet = false;
    }
    await this.clearLocal();
    this.setStatus('logged_out');
  }

  /** 가입 마무리(데모 확장 PATCH /me): 팀에 보일 이름을 정하면 needsSignup이 풀린다. */
  async updateProfile(displayName: string): Promise<Me> {
    const base = this.requireServer();
    if (this.statusValue !== 'authenticated' || (!this.access && (await this.refresh()) !== 'ok')) throw new AuthError('unauthenticated', '로그인이 필요해요.');
    const session = this.sessionGen;
    let r = await this.call(base, 'PATCH', '/me', { displayName }, this.access ?? undefined);
    if (r.status === 401) {
      if ((await this.refresh()) !== 'ok') throw new AuthError('unauthenticated', '로그인이 만료됐어요. 다시 로그인해 주세요.');
      r = await this.call(base, 'PATCH', '/me', { displayName }, this.access ?? undefined);
    }
    if (r.status !== 200) throw this.replyError(r, '가입 정보를 저장하지 못했어요.');
    const m = MeSchema.safeParse(r.data);
    if (!m.success) throw new AuthError('invalid_response', '서버 응답 형식이 올바르지 않아요.');
    const me: Me = { ...this.toUser(m.data), workspaces: m.data.workspaces, needsSignup: m.data.needsSignup === true };
    if (session === this.sessionGen) this.meValue = me;
    return me;
  }

  /** 로그인한 내 계정 id(팀 나가기 등에 쓴다). 로그인하지 않았으면 null. */
  /** 로그인 세션 번호(로그아웃 · 다른 계정으로 로그인하면 바뀐다). */
  get session(): number {
    return this.sessionGen;
  }

  /**
   * 실시간 연결(team-live)에 쓸 access token. stale을 주면 그 토큰이 아직 쓰이는 중일 때만 갱신한다(4001로 끊긴 뒤).
   * 로그인하지 않았거나 갱신하지 못하면 null. 토큰은 메모리에만 있다(기록하지 않는다).
   */
  async socketToken(stale?: string): Promise<{ token: string; session: number; base: string } | null> {
    if (this.restoring) await this.restoring;
    const base = this.deps.server().url;
    if (this.statusValue !== 'authenticated' || !base) return null;
    const session = this.sessionGen;
    // 절전에서 깨어난 뒤처럼 이미 만료됐거나 곧 만료될 토큰이면 먼저 갱신한다. 연결 시 401은 웹소켓에서 4001이 아니라
    // 그냥 끊김(1006)으로만 보여서, 만료된 토큰으로 다시 붙는 일을 되풀이하지 않게 한다.
    const exp = this.access ? jwtExpMs(this.access) : null;
    const expiring = exp !== null && exp - this.now() < 60_000;
    if (!this.access || expiring || (stale !== undefined && this.access === stale)) {
      const r = await this.refresh().catch(() => 'invalid' as const);
      if (r !== 'ok') return null;
    }
    if (session !== this.sessionGen || !this.access || this.statusValue !== 'authenticated') return null;
    return { token: this.access, session, base };
  }

  get userId(): string | null {
    return this.statusValue === 'authenticated' && this.meValue ? this.meValue.id : null;
  }

  /**
   * 로그인한 계정으로 팀 서버 API를 부른다(API.md §1.3·§1.5). 토큰은 돌려주지 않는다.
   * - access token이 만료됐으면(401) 한 번만 갱신해 다시 보낸다. 갱신도 401이면 로그인이 끝난다(sessionLost).
   * - 기다리는 사이 로그아웃했거나 다른 계정으로 로그인했으면 응답을 버리고 unauthenticated로 끝낸다
   *   (앞 계정의 응답이 새 계정 화면에 섞이지 않게).
   * - 연결 실패·시간 초과는 networkError로 throw한다(저장한 로그인은 지우지 않는다).
   */
  async api(method: ApiMethod, path: string, body?: unknown): Promise<ApiReply> {
    if (this.restoring) await this.restoring;
    const base = this.requireServer();
    if (this.statusValue !== 'authenticated') throw new AuthError('unauthenticated', '로그인이 필요해요.');
    const session = this.sessionGen;
    const expired = () => new AuthError('unauthenticated', '로그인이 만료됐어요. 다시 로그인해 주세요.');
    const stale = () => new AuthError('unauthenticated', '계정이 바뀌어서 요청을 멈췄어요.');
    if (!this.access && (await this.refresh()) !== 'ok') throw expired();
    if (session !== this.sessionGen || !this.access) throw stale();
    const used = this.access;
    let r = await this.call(base, method, path, body, used);
    if (r.status === 401) {
      if (session !== this.sessionGen) throw stale();
      // 그사이 다른 호출이 이미 갱신했으면 새 토큰으로 바로 다시 보낸다(refresh token을 한 번 더 돌리지 않게).
      if (this.access === used && (await this.refresh()) !== 'ok') throw expired();
      if (session !== this.sessionGen || !this.access) throw stale();
      r = await this.call(base, method, path, body, this.access);
    }
    if (session !== this.sessionGen) throw stale();
    return r;
  }

  dispose(): void {
    this.disposed = true;
    this.loginGen++;
  }

  // ───────────── 내부 ─────────────

  private async poll(gen: number, base: string, deviceCode: string, intervalSec: number, expiresAt: number): Promise<void> {
    let interval = intervalSec;
    while (gen === this.loginGen && !this.disposed) {
      await this.sleep(interval * 1000);
      if (gen !== this.loginGen || this.disposed) return;
      if (this.now() >= expiresAt) return this.endLogin(gen, 'expired', '코드 유효 시간이 지났어요. 다시 시도해 주세요.');
      let r: Reply;
      try {
        r = await this.call(base, 'POST', '/auth/github/poll', { deviceCode });
      } catch {
        continue; // 잠깐 끊겨도 만료 전까지 계속 묻는다
      }
      if (gen !== this.loginGen || this.disposed) return;
      if (r.status === 202) continue;
      if (r.status === 200) {
        const done = LoginDoneSchema.safeParse(r.data);
        if (!done.success) return this.endLogin(gen, 'logged_out', '서버 응답 형식이 API 계약(§7.1)과 달라요.');
        // 다른 로그인이 남아 있었으면(계정 바꾸기·저장된 로그인을 되살리지 못한 채 새로 로그인) 서버에서도 끝내 둔다.
        const old = this.refreshToken && this.refreshToken !== done.data.refreshToken ? { refreshToken: this.refreshToken, access: this.access } : null;
        this.sessionGen++;
        this.access = done.data.accessToken;
        this.refreshToken = done.data.refreshToken;
        this.meValue = { ...this.toUser(done.data.user), workspaces: [], needsSignup: done.data.needsSignup === true };
        await this.persist(done.data.refreshToken);
        if (old) void this.revoke(base, old.refreshToken, old.access);
        try {
          await this.loadMe();
        } catch {
          /* /me가 실패해도 로그인 응답의 user로 시작한다 */
        }
        if (gen !== this.loginGen) return;
        this.pending = null;
        this.setStatus('authenticated');
        return;
      }
      const e = errorOf(r.data);
      if (r.status === 429 || e.code === 'slow_down') {
        const retry = Number(e.details?.['retryAfterSeconds']);
        interval = Math.max(interval + 5, Number.isFinite(retry) ? Math.min(retry, 600) : 0);
        continue;
      }
      if (r.status === 403 && e.code === 'device_denied') return this.endLogin(gen, 'denied', 'GitHub에서 로그인을 거부했어요. 다시 시도할 수 있어요.');
      if (e.code === 'account_not_allowed') return this.endLogin(gen, 'denied', ACCOUNT_NOT_ALLOWED);
      if (r.status === 410 || e.code === 'device_expired') return this.endLogin(gen, 'expired', '코드 유효 시간이 지났어요. 다시 시도해 주세요.');
      if (r.status >= 500) continue;
      return this.endLogin(gen, 'logged_out', e.message ? `로그인하지 못했어요: ${e.message}` : `로그인하지 못했어요 (HTTP ${r.status}).`);
    }
  }

  private endLogin(gen: number, status: AuthStatus, message: string): void {
    if (gen !== this.loginGen) return;
    this.pending = null;
    this.setStatus(status, message);
  }

  private restore(): Promise<void> {
    this.restoring ??= (async () => {
      this.restoreError = null;
      try {
        if ((await this.refresh()) === 'ok') await this.loadMe();
      } catch (err) {
        this.restoreError = err instanceof AuthError ? err : new AuthError('network', 'Cadora 서버와 통신하지 못했어요.');
      }
    })().finally(() => {
      this.restoring = null;
    });
    return this.restoring;
  }

  /** refresh token으로 새 토큰 쌍을 받는다. 동시에 여러 번 불려도 요청은 하나만 보낸다(§6.3). */
  private refresh(): Promise<'ok' | 'invalid'> {
    if (!this.refreshToken) return Promise.resolve('invalid');
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<'ok' | 'invalid'> {
    const base = this.requireServer();
    const token = this.refreshToken;
    if (!token) return 'invalid';
    // 연결 실패·시간 초과·인증서 오류는 그대로 throw한다(토큰은 지우지 않는다. 맨 위 설명 참고).
    const r = await this.call(base, 'POST', '/auth/refresh', { refreshToken: token });
    // 기다리는 사이 로그아웃했거나 다른 계정으로 로그인했으면 이 결과는 버린다.
    if (this.refreshToken !== token) return 'invalid';
    if (r.status === 200) {
      const t = TokensSchema.safeParse(r.data);
      // 프록시·포털 페이지 같은 알 수 없는 200도 토큰을 지우지 않는다.
      if (!t.success) throw new AuthError('invalid_response', '서버 응답 형식이 API 계약(§6.3)과 달라요. 잠시 후 다시 시도해 주세요.');
      this.access = t.data.accessToken;
      this.refreshToken = t.data.refreshToken;
      await this.persist(t.data.refreshToken);
      return 'ok';
    }
    if (r.status === 401) {
      await this.sessionLost('로그인이 만료됐어요. 다시 로그인해 주세요.');
      return 'invalid';
    }
    throw this.replyError(r, '로그인 상태를 갱신하지 못했어요.');
  }

  /** 이전 로그인을 서버에서 끝낸다(best-effort). access token이 없으면 한 번 갱신해서 받는다. 실패해도 무시한다. */
  private async revoke(base: string, refreshToken: string, access: string | null): Promise<void> {
    try {
      let rt = refreshToken;
      let at = access;
      if (!at) {
        const r = await this.call(base, 'POST', '/auth/refresh', { refreshToken: rt });
        const t = TokensSchema.safeParse(r.data);
        if (r.status !== 200 || !t.success) return;
        rt = t.data.refreshToken;
        at = t.data.accessToken;
      }
      await this.call(base, 'POST', '/auth/logout', { refreshToken: rt }, at);
    } catch {
      /* 이전 로그인을 끝내지 못해도 새 로그인은 그대로 쓴다 */
    }
  }

  private async loadMe(): Promise<void> {
    const base = this.requireServer();
    const session = this.sessionGen;
    if (!this.access && (await this.refresh()) !== 'ok') return;
    let r = await this.call(base, 'GET', '/me', undefined, this.access ?? undefined);
    // access token이 만료·폐기되면(401) 한 번만 갱신해 다시 묻는다. 갱신도 401이면 sessionLost가 로그인 화면으로 보낸다.
    if (r.status === 401 && session === this.sessionGen) {
      if ((await this.refresh()) !== 'ok') return;
      r = await this.call(base, 'GET', '/me', undefined, this.access ?? undefined);
    }
    // 기다리는 사이 로그아웃했거나 다른 계정으로 로그인했으면 이 응답은 버린다.
    if (session !== this.sessionGen || !this.access) return;
    if (r.status !== 200) throw this.replyError(r, '내 정보를 받지 못했어요.');
    const m = MeSchema.safeParse(r.data);
    if (!m.success) throw new AuthError('invalid_response', '서버 응답 형식이 API 계약(§1.2)과 달라요.');
    this.meValue = { ...this.toUser(m.data), workspaces: m.data.workspaces, needsSignup: m.data.needsSignup === true };
    if (this.statusValue !== 'pending') this.setStatus('authenticated');
  }

  private toUser(u: { id: string; displayName: string; avatarUrl: string | null }): Omit<Me, 'workspaces' | 'needsSignup'> {
    return { id: u.id, displayName: u.displayName.trim() || 'GitHub 사용자', avatarUrl: safeAvatarUrl(u.avatarUrl) };
  }

  private async sessionLost(message: string): Promise<void> {
    const wasIn = this.statusValue === 'authenticated';
    await this.clearLocal();
    if (!this.quiet && (wasIn || this.statusValue !== 'pending')) this.setStatus('expired', message);
  }

  private async clearLocal(): Promise<void> {
    this.sessionGen++;
    this.access = null;
    this.refreshToken = null;
    this.meValue = null;
    await this.persist(null);
  }

  private async persist(token: string | null): Promise<void> {
    try {
      await this.deps.saveRefreshToken(token);
    } catch {
      /* 암호화를 쓸 수 없으면 저장하지 않는다. 로그인은 앱이 켜져 있는 동안만 유지된다. */
    }
  }

  private setStatus(s: AuthStatus, message?: string): void {
    if (s === this.statusValue && !message) return;
    this.statusValue = s;
    if (!this.disposed) this.deps.onStatus(s, message);
  }

  get serverState(): ServerState {
    return this.deps.server().state;
  }

  private requireServer(): string {
    const s = this.deps.server();
    if (s.url) return s.url;
    if (s.state === 'needs_client_id') throw new AuthError('client_id_missing', 'GitHub 연결(OAuth App Client ID)이 아직 설정되지 않았어요.');
    if (s.state === 'unavailable') throw new AuthError('server_unavailable', '로그인 서버를 켜지 못했어요. GitHub 연결 설정을 확인해 주세요.');
    throw new AuthError('config', 'CADORA_SERVER_URL이 올바르지 않아요. https 주소나 이 PC(localhost)의 http 주소만 쓸 수 있어요.');
  }

  private replyError(r: Reply, fallback: string): AuthError {
    const e = errorOf(r.data);
    // 프록시가 돌려준 429처럼 본문이 계약과 달라도 요청 제한으로 안내한다.
    const code = e.code ?? (r.status === 429 ? 'rate_limited' : `http_${r.status}`);
    const guide = guideFor(code, e.details);
    if (guide) return new AuthError(code, guide);
    return new AuthError(code, e.message ? `${fallback} (${e.message})` : `${fallback} (HTTP ${r.status})`);
  }

  private async call(base: string, method: ApiMethod, path: string, body?: unknown, bearer?: string): Promise<Reply> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (bearer) headers['authorization'] = `Bearer ${bearer}`;
    let res: Response;
    try {
      res = await this.f(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        credentials: 'omit',
        // 응답을 디스크 캐시에 남기지 않는다. 초대 코드는 주소에 들어가고(§1.5), 팀·내 정보도 이 PC에 따로 쌓을 이유가 없다.
        cache: 'no-store',
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? 10_000),
      });
    } catch (err) {
      throw networkError(base, err);
    }
    const text = await res.text().catch(() => '');
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status: res.status, data };
  }
}
