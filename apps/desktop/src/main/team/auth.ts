import type { Me, CadoraEvents } from '@cadora/protocol';
import type { SessionStore, Tokens } from './session-store';

type Status = CadoraEvents['team:authChanged']['status'] | 'storage_error';
type Device = { deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number };

/** All token operations remain in the main process. */
export class TeamAuth {
  private tokens: Tokens | null = null;
  private loaded = false;
  private generation = 0;
  private refreshRequest: Promise<boolean> | null = null;
  private logoutRequest: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private baseUrl: string;
  constructor(baseUrl: string, private notify: (status: Status) => void, private store: SessionStore, private request = fetch) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('팀 서버는 HTTPS 또는 로컬 주소여야 합니다.');
    this.baseUrl = `${url.origin}/v1`;
  }
  private load(): void {
    if (!this.loaded) { this.tokens = this.store.load(); this.loaded = true; }
  }
  private async post(path: string, body: object, accessToken?: string): Promise<Response> {
    return this.request(`${this.baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) }, body: JSON.stringify(body), redirect: 'error' });
  }
  async login(): Promise<{ userCode: string; verificationUri: string }> {
    if (this.logoutRequest) throw new Error('로그아웃이 진행 중입니다.');
    this.load();
    if (this.tokens) throw new Error('이미 로그인되어 있습니다.');
    this.store.check();
    const generation = ++this.generation;
    clearTimeout(this.timer);
    const response = await this.post('/auth/github/device', {});
    if (!response.ok) throw new Error('로그인을 시작할 수 없습니다.');
    const device = await response.json() as Device;
    if (generation !== this.generation) throw new Error('로그인이 취소되었습니다.');
    if (!device.deviceCode || !device.userCode || !Number.isFinite(device.interval) || device.interval <= 0 || !Number.isFinite(device.expiresIn) || device.expiresIn <= 0 || new URL(device.verificationUri).protocol !== 'https:') throw new Error('로그인 응답을 확인할 수 없습니다.');
    const deadline = Date.now() + device.expiresIn * 1000;
    this.notify('pending');
    const poll = async (interval: number): Promise<void> => {
      if (generation !== this.generation) return;
      if (Date.now() >= deadline) { this.notify('expired'); return; }
      try {
        const result = await this.post('/auth/github/poll', { deviceCode: device.deviceCode });
        if (result.status === 200) {
          const tokens = await result.json() as Tokens;
          if (!tokens.accessToken || !tokens.refreshToken) throw new Error('invalid response');
          if (generation !== this.generation || this.logoutRequest || Date.now() >= deadline) {
            await this.revoke(tokens);
            if (generation === this.generation && !this.logoutRequest) this.notify('expired');
            return;
          }
          try { this.store.save(tokens); } catch { await this.revoke(tokens); if (generation === this.generation) this.notify('storage_error'); return; }
          this.tokens = tokens; this.notify('authenticated'); return;
        }
        if (generation !== this.generation) return;
        if (Date.now() >= deadline) { this.notify('expired'); return; }
        if (result.status === 403) { this.notify('denied'); return; }
        if (result.status === 410) { this.notify('expired'); return; }
        if (result.status === 429) {
          const error = await result.json() as { error?: { details?: { retryAfterSeconds?: number } } };
          const retry = error.error?.details?.retryAfterSeconds;
          interval = Math.max(interval, typeof retry === 'number' && Number.isFinite(retry) ? retry : interval + 5);
        } else if (result.status !== 202) throw new Error('poll failed');
        if (generation === this.generation) this.timer = setTimeout(() => void poll(interval), interval * 1000);
      } catch { if (generation === this.generation) this.notify('expired'); }
    };
    this.timer = setTimeout(() => void poll(device.interval), device.interval * 1000);
    return { userCode: device.userCode, verificationUri: device.verificationUri };
  }
  private async revoke(tokens: Tokens): Promise<void> {
    try { await this.post('/auth/logout', { refreshToken: tokens.refreshToken }, tokens.accessToken); } catch { /* Best effort for a cancelled or unsaved session. */ }
  }
  private refresh(): Promise<boolean> {
    if (this.refreshRequest) return this.refreshRequest;
    const generation = this.generation;
    const tokens = this.tokens;
    const run = (async () => {
      if (!tokens) return false;
      const response = await this.post('/auth/refresh', { refreshToken: tokens.refreshToken });
      if (!response.ok) {
        if (this.logoutRequest) throw new Error('로그아웃이 진행 중입니다.');
    if (response.status === 401 && generation === this.generation) { this.store.clear(); this.tokens = null; this.notify('logged_out'); }
        if (response.status !== 401) throw new Error('인증 세션을 갱신하지 못했습니다.');
        return false;
      }
      const rotated = await response.json() as Tokens;
      if (!rotated.accessToken || !rotated.refreshToken) throw new Error('인증 세션 응답을 확인할 수 없습니다.');
      if (generation !== this.generation) { await this.revoke(rotated); return false; }
      try { this.store.save(rotated); } catch {
        this.tokens = null;
        let clearFailed = false;
        try { this.store.clear(); } catch { clearFailed = true; }
        await this.revoke(rotated);
        this.notify('storage_error');
        throw new Error(clearFailed ? '저장된 인증 세션을 삭제하지 못했습니다.' : '인증 세션을 안전하게 저장하지 못했습니다.');
      }
      this.tokens = rotated;
      return true;
    })();
    this.refreshRequest = run;
    void run.finally(() => { if (this.refreshRequest === run) this.refreshRequest = null; }).catch(() => {});
    return run;
  }
  async authorized(path: string, init: RequestInit = {}): Promise<Response> {
    if (this.logoutRequest) throw new Error('로그아웃이 진행 중입니다.');
    this.load();
    if (!this.tokens) throw new Error('로그인이 필요합니다.');
    const generation = this.generation;
    const send = (token: string) => this.request(`${this.baseUrl}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` }, redirect: 'error' });
    const token = this.tokens.accessToken;
    let response = await send(token);
    if (this.logoutRequest) throw new Error('로그아웃이 진행 중입니다.');
    if (response.status === 401 && generation === this.generation) {
      if (this.tokens?.accessToken !== token || await this.refresh()) {
        if (generation !== this.generation || !this.tokens) throw new Error('로그인이 취소되었습니다.');
        response = await send(this.tokens.accessToken);
      }
    }
    if (generation !== this.generation || this.logoutRequest) throw new Error('로그인이 취소되었습니다.');
    return response;
  }
  async me(): Promise<Me | null> {
    this.load();
    if (!this.tokens) return null;
    const response = await this.authorized('/me');
    if (response.status === 401 && !this.tokens) return null;
    if (!response.ok) throw new Error('로그인 정보를 가져올 수 없습니다.');
    return await response.json() as Me;
  }
  logout(): Promise<void> {
    if (this.logoutRequest) return this.logoutRequest;
    const run = this.performLogout();
    this.logoutRequest = run;
    void run.finally(() => { if (this.logoutRequest === run) this.logoutRequest = null; }).catch(() => {});
    return run;
  }
  private async performLogout(): Promise<void> {
    this.load();
    clearTimeout(this.timer);
    // Invalidate pending Device Flow responses without invalidating an in-flight refresh.
    if (!this.refreshRequest) ++this.generation;
    let failure = false;
    try {
      // A rotating token must settle before its current descendant can be revoked.
      if (this.refreshRequest) {
        try { await this.refreshRequest; } catch { failure = true; }
      }
      if (this.tokens) {
        let response = await this.post('/auth/logout', { refreshToken: this.tokens.refreshToken }, this.tokens.accessToken);
        if (response.status === 401 && await this.refresh() && this.tokens) {
          response = await this.post('/auth/logout', { refreshToken: this.tokens.refreshToken }, this.tokens.accessToken);
        }
        if (!response.ok) failure = true;
      }
    } catch { failure = true; }
    ++this.generation;
    this.tokens = null;
    try { this.store.clear(); } catch {
      this.notify('storage_error');
      throw new Error('저장된 인증 세션을 삭제하지 못했습니다.');
    }
    this.notify('logged_out');
    if (failure) throw new Error('서버 세션을 폐기하지 못했습니다.');
  }
}
