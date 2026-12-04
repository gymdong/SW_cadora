import type { Me, CadoraEvents } from '@cadora/protocol';

type Status = CadoraEvents['team:authChanged']['status'];
type Device = { deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number };
type Tokens = { accessToken: string; refreshToken: string };

/** Device codes and tokens stay in the main process and only for this app session. */
export class TeamAuth {
  private tokens: Tokens | null = null;
  private generation = 0;
  private meRequest: Promise<Me | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private baseUrl: string, private notify: (status: Status) => void, private request = fetch) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('팀 서버는 HTTPS 또는 로컬 주소여야 합니다.');
    this.baseUrl = url.origin;
  }
  private async post(path: string, body: object, accessToken?: string): Promise<Response> {
    return this.request(`${this.baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) }, body: JSON.stringify(body), redirect: 'error' });
  }
  async login(): Promise<{ userCode: string; verificationUri: string }> {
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
        if (generation !== this.generation) return;
        if (result.status === 200) {
          const tokens = await result.json() as Tokens;
          if (generation !== this.generation) return;
          if (!tokens.accessToken || !tokens.refreshToken) throw new Error('invalid response');
          this.tokens = tokens; this.notify('authenticated'); return;
        }
        if (result.status === 403) { this.notify('denied'); return; }
        if (result.status === 410) { this.notify('expired'); return; }
        if (result.status === 429) {
          const error = await result.json() as { error?: { details?: { retryAfterSeconds?: number } } };
          const retry = error.error?.details?.retryAfterSeconds;
          interval = Math.max(interval, typeof retry === 'number' && Number.isFinite(retry) ? retry : interval + 5);
        } else if (result.status !== 202) throw new Error('poll failed');
        if (generation === this.generation) this.timer = setTimeout(() => void poll(interval), interval * 1000);
      } catch {
        if (generation === this.generation) this.notify('expired');
      }
    };
    this.timer = setTimeout(() => void poll(device.interval), device.interval * 1000);
    return { userCode: device.userCode, verificationUri: device.verificationUri };
  }
  me(): Promise<Me | null> {
    if (this.meRequest) return this.meRequest;
    const request = this.loadMe();
    this.meRequest = request;
    void request.finally(() => { if (this.meRequest === request) this.meRequest = null; }).catch(() => {});
    return request;
  }
  private async loadMe(): Promise<Me | null> {
    if (!this.tokens) return null;
    const generation = this.generation;
    let response = await this.request(`${this.baseUrl}/me`, { headers: { Authorization: `Bearer ${this.tokens.accessToken}` }, redirect: 'error' });
    if (response.status === 401 && generation === this.generation && this.tokens) {
      const refresh = await this.post('/auth/refresh', { refreshToken: this.tokens.refreshToken });
      if (!refresh.ok) {
        if (generation === this.generation) { this.tokens = null; this.notify('logged_out'); }
        return null;
      }
      const rotated = await refresh.json() as Tokens;
      if (generation !== this.generation) {
        await this.post('/auth/logout', { refreshToken: rotated.refreshToken }, rotated.accessToken).catch(() => {});
        return null;
      }
      this.tokens = rotated;
      response = await this.request(`${this.baseUrl}/me`, { headers: { Authorization: `Bearer ${this.tokens.accessToken}` }, redirect: 'error' });
    }
    if (!response.ok) throw new Error('로그인 정보를 가져올 수 없습니다.');
    const me = await response.json() as Me;
    return generation === this.generation ? me : null;
  }
  async logout(): Promise<void> {
    ++this.generation; clearTimeout(this.timer);
    const tokens = this.tokens; this.tokens = null; this.notify('logged_out');
    if (tokens) {
      const response = await this.post('/auth/logout', { refreshToken: tokens.refreshToken }, tokens.accessToken);
      if (!response.ok) throw new Error('서버 세션을 폐기하지 못했습니다.');
    }
  }
}
