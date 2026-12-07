import { createServer, type RequestListener, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SecureRefreshSession } from './SecureRefreshSession';

// Test double only: this is not encryption and must never be used by the app.
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s.split('').reverse().join('')),
  decryptString: (b: Buffer) => b.toString().split('').reverse().join(''),
};
const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function file(): string { const dir = mkdtempSync(join(tmpdir(), 'cadora-auth-')); dirs.push(dir); return join(dir, 'credentials'); }
async function server(handler: RequestListener): Promise<string> {
  const instance = createServer(handler); servers.push(instance);
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve));
  const address = instance.address();
  if (!address || typeof address === 'string') throw new Error('address');
  return `http://127.0.0.1:${address.port}`;
}
const signal = () => new AbortController().signal;

describe('SecureRefreshSession', () => {
  it('serializes concurrent rotation and persists the replacement before returning it', async () => {
    let requests = 0;
    const origin = await server((_req, res) => { requests++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ accessToken: 'new-access', refreshToken: 'new-refresh' })); });
    const path = file();
    const session = new SecureRefreshSession(path, origin, encryption, () => {});
    session.install('account', 'old-access', 'old-refresh');
    const [one, two] = await Promise.all([session.refresh('account', signal()), session.refresh('account', signal())]);
    expect(requests).toBe(1);
    expect(one).toEqual(two);
    expect(one.accessToken).toBe('new-access');
    expect(readFileSync(path, 'utf8')).not.toContain('new-refresh');
    expect(JSON.parse(readFileSync(path, 'utf8')).rotating).toBe(false);
  });

  it('refuses to reuse a token after the rotation response is lost or after expiry', async () => {
    const origin = await server((req) => req.socket.destroy());
    const path = file();
    const session = new SecureRefreshSession(path, origin, encryption, () => {});
    session.install('account', 'access', 'refresh');
    await expect(session.refresh('account', signal())).rejects.toThrow('auth_expired');
    await expect(new SecureRefreshSession(path, origin, encryption, () => {}).current(signal())).rejects.toThrow('auth_expired');
    session.install('account', 'access', 'another');
    session.expired();
    await expect(new SecureRefreshSession(path, origin, encryption, () => {}).current(signal())).rejects.toThrow('auth_expired');
  });

  it('does not install credentials when encryption is unavailable', () => {
    const path = file();
    const session = new SecureRefreshSession(path, 'http://localhost:1234', { ...encryption, isEncryptionAvailable: () => false }, () => {});
    expect(() => session.install('account', 'access', 'refresh')).toThrow('secure_storage_unavailable');
    expect(() => readFileSync(path)).toThrow();
  });

  it('does not let a failing notification observer change a committed session', async () => {
    const session = new SecureRefreshSession(file(), 'http://localhost:1234', encryption, () => { throw new Error('observer'); });
    session.install('account', 'access', 'refresh');
    expect(await session.current(signal())).toEqual({ accountId: 'account', accessToken: 'access' });
    expect(() => session.expired()).not.toThrow();
    await expect(session.current(signal())).rejects.toThrow('auth_expired');
  });

  it('does not return the previous account refresh after an account switch', async () => {
    let release!: () => void;
    const received = new Promise<void>((resolve) => { release = resolve; });
    let respond!: () => void;
    const origin = await server((_req, res) => {
      respond = () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ accessToken: 'old-result', refreshToken: 'old-result-refresh' })); };
      release();
    });
    const session = new SecureRefreshSession(file(), origin, encryption, () => {});
    session.install('first', 'access', 'refresh');
    const pending = session.refresh('first', signal());
    await received;
    session.install('second', 'second-access', 'second-refresh');
    respond();
    await expect(pending).rejects.toThrow('auth_expired');
    expect(await session.current(signal())).toEqual({ accountId: 'second', accessToken: 'second-access' });
  });

  it('does not deliver a shared refresh to a caller that cancelled', async () => {
    let respond!: () => void;
    let received!: () => void;
    const started = new Promise<void>(resolve => { received = resolve; });
    const origin = await server((_req, res) => {
      respond = () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ accessToken: 'new-access', refreshToken: 'new-refresh' })); };
      received();
    });
    const session = new SecureRefreshSession(file(), origin, encryption, () => {});
    session.install('account', 'access', 'refresh');
    const owner = session.refresh('account', signal());
    await started;
    const cancellation = new AbortController();
    const joining = session.current(cancellation.signal);
    cancellation.abort();
    await expect(joining).rejects.toThrow('auth_expired');
    respond();
    expect((await owner).accessToken).toBe('new-access');
  });
});
