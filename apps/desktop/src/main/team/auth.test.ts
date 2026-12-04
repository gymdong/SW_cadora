import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamAuth } from './auth';

const device = { deviceCode: 'secret-device', userCode: 'ABCD', verificationUri: 'https://github.com/login/device', interval: 5, expiresIn: 60 };
const memory = () => {
  let tokens: import('./session-store').Tokens | null = null;
  return { check: () => {}, load: () => tokens, save: (value: import('./session-store').Tokens) => { tokens = value; }, clear: () => { tokens = null; } };
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
afterEach(() => vi.useRealTimers());

describe('team device authentication', () => {
  it('keeps secrets in main, respects polling interval and fetches the profile', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ status: 'pending' }, 202)).mockResolvedValueOnce(response({ accessToken: 'access', refreshToken: 'refresh' })).mockResolvedValueOnce(response({ id: 'u', displayName: 'User', avatarUrl: null, workspaces: [] }));
    const notify = vi.fn();
    const auth = new TeamAuth('http://localhost:8080', notify, memory(), fetcher);
    expect(await auth.login()).toEqual({ userCode: 'ABCD', verificationUri: device.verificationUri });
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5001);
    expect(notify.mock.calls.map(([status]) => status)).toEqual(['pending', 'authenticated']);
    expect((await auth.me())?.displayName).toBe('User');
    expect(fetcher.mock.calls[3][1].headers.Authorization).toBe('Bearer access');
  });
  it('honors slow down and cancels an in-flight poll on logout', async () => {
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ error: { details: { retryAfterSeconds: 9 } } }, 429)).mockReturnValueOnce(pending).mockResolvedValue(response({}, 200));
    const notify = vi.fn();
    const auth = new TeamAuth('https://server.example', notify, memory(), fetcher);
    await auth.login();
    await vi.advanceTimersByTimeAsync(13999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await auth.logout();
    finish(response({ accessToken: 'access', refreshToken: 'refresh' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(await auth.me()).toBeNull();
    expect(notify.mock.calls.map(([status]) => status)).toEqual(['pending', 'logged_out']);
  });
  it('refreshes and persists a rotated token before retrying', async () => {
    vi.useFakeTimers();
    const store = memory();
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ accessToken: 'old', refreshToken: 'refresh' })).mockResolvedValueOnce(response({}, 401)).mockResolvedValueOnce(response({ accessToken: 'new', refreshToken: 'rotated' })).mockResolvedValueOnce(response({ id: 'u', displayName: 'User', avatarUrl: null, workspaces: [] }));
    const auth = new TeamAuth('https://server.example', vi.fn(), store, fetcher);
    await auth.login();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await auth.me())?.displayName).toBe('User');
    expect(store.load()?.refreshToken).toBe('rotated');
    expect(fetcher.mock.calls[4][1].headers.Authorization).toBe('Bearer new');
    expect(fetcher.mock.calls[0][0]).toBe('https://server.example/v1/auth/github/device');
  });
  it('restores a session and logs out with rotated credentials when access expired', async () => {
    const store = memory();
    store.save({ accessToken: 'old', refreshToken: 'original' });
    const fetcher = vi.fn().mockResolvedValueOnce(response({}, 401)).mockResolvedValueOnce(response({ accessToken: 'new', refreshToken: 'rotated' })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const auth = new TeamAuth('https://server.example', vi.fn(), store, fetcher);
    await auth.logout();
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ refreshToken: 'rotated' });
    expect(fetcher.mock.calls[2][1].headers.Authorization).toBe('Bearer new');
    expect(store.load()).toBeNull();
  });
  it('fails before contacting the server when secure storage is unavailable', async () => {
    const store = { ...memory(), load: () => { throw new Error('안전한 저장소'); } };
    const fetcher = vi.fn();
    const auth = new TeamAuth('https://server.example', vi.fn(), store, fetcher);
    await expect(auth.login()).rejects.toThrow('안전한 저장소');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('coalesces concurrent refresh and uses the rotated token for logout', async () => {
    const store = memory();
    store.save({ accessToken: 'old', refreshToken: 'old-refresh' });
    let release!: (response: Response) => void;
    let started!: () => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const refreshStarted = new Promise<void>((resolve) => { started = resolve; });
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      void init;
      if (url.endsWith('/auth/refresh')) { started(); return pending; }
      if (url.endsWith('/auth/logout')) return new Response(null, { status: 204 });
      return response({}, 401);
    });
    const auth = new TeamAuth('https://server.example', vi.fn(), store, fetcher as unknown as typeof fetch);
    const first = auth.authorized('/one').catch(() => null);
    const second = auth.authorized('/two').catch(() => null);
    await refreshStarted;
    const logout = auth.logout();
    await expect(auth.authorized('/three')).rejects.toThrow();
    release(response({ accessToken: 'new', refreshToken: 'rotated' }));
    await Promise.all([first, second, logout]);
    const refreshCalls = fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'));
    const logoutCalls = fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/logout'));
    expect(refreshCalls).toHaveLength(1);
    expect(logoutCalls).toHaveLength(1);
    const logoutInit = logoutCalls[0][1] as RequestInit;
    expect(JSON.parse(logoutInit.body as string)).toEqual({ refreshToken: 'rotated' });
    expect(store.load()).toBeNull();
  });
  it('deletes the local session and reports server logout failure', async () => {
    const store = memory();
    store.save({ accessToken: 'old', refreshToken: 'original' });
    const notify = vi.fn();
    const auth = new TeamAuth('https://server.example', notify, store, vi.fn().mockRejectedValue(new Error('offline')));
    await expect(auth.logout()).rejects.toThrow('서버 세션');
    expect(store.load()).toBeNull();
    expect(notify).toHaveBeenLastCalledWith('logged_out');
  });
  it('reports a local deletion failure and stops using the in-memory session', async () => {
    const store = memory();
    store.save({ accessToken: 'old', refreshToken: 'original' });
    const notify = vi.fn();
    const auth = new TeamAuth('https://server.example', notify, { ...store, clear: () => { throw new Error('disk'); } }, vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(auth.logout()).rejects.toThrow('삭제하지 못했습니다');
    expect(notify).toHaveBeenLastCalledWith('storage_error');
    expect(await auth.me()).toBeNull();
  });
  it('revokes a token returned after the device code expires', async () => {
    vi.useFakeTimers();
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fetcher = vi.fn().mockResolvedValueOnce(response({ ...device, expiresIn: 6 })).mockReturnValueOnce(pending).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const notify = vi.fn();
    const store = memory();
    const auth = new TeamAuth('https://server.example', notify, store, fetcher);
    await auth.login();
    await vi.advanceTimersByTimeAsync(7000);
    release(response({ accessToken: 'a', refreshToken: 'r' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.load()).toBeNull();
    expect(notify).toHaveBeenLastCalledWith('expired');
    expect(fetcher.mock.calls[2][0]).toContain('/auth/logout');
  });
  it('revokes a newly issued session if secure storage fails', async () => {
    vi.useFakeTimers();
    const store = { ...memory(), save: () => { throw new Error('disk'); } };
    const notify = vi.fn();
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ accessToken: 'a', refreshToken: 'r' })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const auth = new TeamAuth('https://server.example', notify, store, fetcher);
    await auth.login();
    await vi.advanceTimersByTimeAsync(5000);
    expect(notify).toHaveBeenLastCalledWith('storage_error');
    expect(await auth.me()).toBeNull();
    expect(fetcher.mock.calls[2][0]).toContain('/auth/logout');
  });
  it('revokes a rotated token even when both saving and deleting fail', async () => {
    const store = memory();
    store.save({ accessToken: 'old', refreshToken: 'original' });
    const notify = vi.fn();
    const fetcher = vi.fn().mockResolvedValueOnce(response({}, 401)).mockResolvedValueOnce(response({ accessToken: 'new', refreshToken: 'rotated' })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const auth = new TeamAuth('https://server.example', notify, { ...store, save: () => { throw new Error('disk'); }, clear: () => { throw new Error('disk'); } }, fetcher);
    await expect(auth.me()).rejects.toThrow('삭제하지 못했습니다');
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ refreshToken: 'rotated' });
    expect(notify).toHaveBeenLastCalledWith('storage_error');
    expect(await auth.me()).toBeNull();
  });
  it('reports denial and refuses insecure remote servers', async () => {
    vi.useFakeTimers();
    expect(() => new TeamAuth('http://server.example', vi.fn(), memory())).toThrow();
    const notify = vi.fn();
    const auth = new TeamAuth('https://server.example', notify, memory(), vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({}, 403)));
    await auth.login();
    await vi.advanceTimersByTimeAsync(5000);
    expect(notify).toHaveBeenLastCalledWith('denied');
  });
});
