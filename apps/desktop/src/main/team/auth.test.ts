import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamAuth } from './auth';

const device = { deviceCode: 'secret-device', userCode: 'ABCD', verificationUri: 'https://github.com/login/device', interval: 5, expiresIn: 60 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
afterEach(() => vi.useRealTimers());

describe('team device authentication', () => {
  it('keeps secrets in main, respects polling interval and fetches the profile', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ status: 'pending' }, 202)).mockResolvedValueOnce(response({ accessToken: 'access', refreshToken: 'refresh' })).mockResolvedValueOnce(response({ id: 'u', displayName: 'User', avatarUrl: null, workspaces: [] }));
    const notify = vi.fn();
    const auth = new TeamAuth('http://localhost:8080', notify, fetcher);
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
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ error: { details: { retryAfterSeconds: 9 } } }, 429)).mockReturnValueOnce(pending);
    const notify = vi.fn();
    const auth = new TeamAuth('https://server.example', notify, fetcher);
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
  it('shares one refresh across concurrent profile requests', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({ accessToken: 'old', refreshToken: 'refresh' })).mockResolvedValueOnce(response({}, 401)).mockResolvedValueOnce(response({ accessToken: 'new', refreshToken: 'rotated' })).mockResolvedValueOnce(response({ id: 'u', displayName: 'User', avatarUrl: null, workspaces: [] }));
    const auth = new TeamAuth('https://server.example', vi.fn(), fetcher);
    await auth.login();
    await vi.advanceTimersByTimeAsync(5000);
    const [first, second] = await Promise.all([auth.me(), auth.me()]);
    expect(first).toEqual(second);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(fetcher.mock.calls[4][1].headers.Authorization).toBe('Bearer new');
  });
  it('reports denial and refuses insecure remote servers', async () => {
    vi.useFakeTimers();
    expect(() => new TeamAuth('http://server.example', vi.fn())).toThrow();
    const notify = vi.fn();
    const auth = new TeamAuth('https://server.example', notify, vi.fn().mockResolvedValueOnce(response(device)).mockResolvedValueOnce(response({}, 403)));
    await auth.login();
    await vi.advanceTimersByTimeAsync(5000);
    expect(notify).toHaveBeenLastCalledWith('denied');
  });
});
