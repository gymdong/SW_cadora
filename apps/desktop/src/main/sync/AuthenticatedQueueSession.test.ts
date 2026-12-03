import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { OfflineQueue } from './OfflineQueue';
import { AuthenticatedQueueSession } from './AuthenticatedQueueSession';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const origin = 'http://127.0.0.1:18081';

it('aborts an in-flight identity request without opening a session', async () => {
  let received!: () => void;
  const arrived = new Promise<void>(resolve => { received = resolve; });
  const server = createServer(() => { received(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'cadora-session-')); dirs.push(dir);
  const controller = new AbortController(); let closed = 0;
  try {
    const opening = AuthenticatedQueueSession.connect({ origin: `http://127.0.0.1:${address.port}`, accessToken: 'test-token', workspaces: [], queue: new OfflineQueue(join(dir, 'queue.json')), trustedTime: () => null, signal: controller.signal, onMessage: () => {}, onClosed: () => { closed++; } });
    await arrived; controller.abort();
    await expect(opening).rejects.toThrow('sync_unavailable');
    expect(closed).toBe(1);
  } finally { server.closeAllConnections(); server.close(); }
});

it('rejects plaintext remote origins before transmitting a token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cadora-session-')); dirs.push(dir);
  await expect(AuthenticatedQueueSession.connect({ origin: 'http://example.test', accessToken: 'test-token', workspaces: [], queue: new OfflineQueue(join(dir, 'queue.json')), trustedTime: () => null, signal: new AbortController().signal, onMessage: () => {}, onClosed: () => {} })).rejects.toThrow('sync_unavailable');
});

describe.skipIf(process.env['CADORA_SYNC_INTEGRATION'] !== 'true')('actual authenticated server session', () => {
  it('verifies the account and subscription, sends the queue and deletes only after the real ACK', async () => {
    const login = await fetch(`${origin}/v1/auth/dev-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: 'session-test' }) });
    expect(login.status).toBe(200);
    const auth = await login.json() as { accessToken: string; user: { id: string } };
    const created = await fetch(`${origin}/v1/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.accessToken}` }, body: JSON.stringify({ name: 'session-test', type: 'CUSTOM' }) });
    expect(created.status).toBe(201);
    const workspace = await created.json() as { id: string };
    const dir = mkdtempSync(join(tmpdir(), 'cadora-session-')); dirs.push(dir);
    const queue = new OfflineQueue(join(dir, 'queue.json'));
    const id = randomUUID();
    queue.enqueue({ id, v: 1, workspaceId: workspace.id, userId: auth.user.id, at: '2026-11-25T00:00:00Z', type: 'agent_activity', agentRunId: randomUUID(), activity: 'turn_end' }, 100);
    const abort = new AbortController();
    let acked!: () => void;
    const ack = new Promise<void>(resolve => { acked = resolve; });
    const session = await AuthenticatedQueueSession.connect({ origin, accessToken: auth.accessToken, workspaces: [{ id: workspace.id, afterSeq: '0' }], queue, trustedTime: () => 101, signal: abort.signal, onMessage: message => {
      if (message && typeof message === 'object' && 't' in message && message.t === 'ack') acked();
    }, onClosed: () => {} });
    try {
      await Promise.race([ack, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('ack timeout')), 5000))]);
      expect(queue.next(auth.user.id, workspace.id, 102)).toBeNull();
      const other = randomUUID();
      queue.enqueue({ id: other, v: 1, workspaceId: workspace.id, userId: auth.user.id, at: '2026-11-25T00:00:00Z', type: 'agent_activity', agentRunId: randomUUID(), activity: 'turn_end' }, 103);
      abort.abort(); session.pump(workspace.id);
      expect(queue.next(auth.user.id, workspace.id, 104)?.id).toBe(other);
    } finally { session.close(); }
  }, 15_000);

  it('rejects an invalid access token without opening a queue session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadora-session-')); dirs.push(dir);
    const controller = new AbortController();
    await expect(AuthenticatedQueueSession.connect({ origin, accessToken: 'invalid', workspaces: [], queue: new OfflineQueue(join(dir, 'queue.json')), trustedTime: () => null, signal: controller.signal, onMessage: () => {}, onClosed: () => {} })).rejects.toThrow('sync_unauthenticated');
  });

  it('does not return a live session if logout happens during hello', async () => {
    const login = await fetch(`${origin}/v1/auth/dev-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: 'abort-test' }) });
    const auth = await login.json() as { accessToken: string };
    const dir = mkdtempSync(join(tmpdir(), 'cadora-session-')); dirs.push(dir);
    const controller = new AbortController(); let closed = 0;
    await expect(AuthenticatedQueueSession.connect({ origin, accessToken: auth.accessToken, workspaces: [], queue: new OfflineQueue(join(dir, 'queue.json')), trustedTime: () => null, signal: controller.signal, onMessage: () => controller.abort(), onClosed: () => { closed++; } })).rejects.toThrow('sync_unavailable');
    expect(closed).toBe(1);
  });

  it('does not send another account queue or send when time is uncertain', async () => {
    async function login(name: string) {
      const response = await fetch(`${origin}/v1/auth/dev-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: name }) });
      expect(response.status).toBe(200);
      return await response.json() as { accessToken: string; user: { id: string } };
    }
    const owner = await login('owner'); const other = await login('other');
    const created = await fetch(`${origin}/v1/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.accessToken}` }, body: JSON.stringify({ name: 'isolated', type: 'CUSTOM' }) });
    const workspace = await created.json() as { id: string };
    const dir = mkdtempSync(join(tmpdir(), 'cadora-session-')); dirs.push(dir);
    const queue = new OfflineQueue(join(dir, 'queue.json')); const id = randomUUID();
    queue.enqueue({ id, v: 1, workspaceId: workspace.id, userId: owner.user.id, at: '2026-11-25T00:00:00Z', type: 'agent_activity', agentRunId: randomUUID(), activity: 'turn_end' }, 100);
    const first = new AbortController();
    const wrongAccount = await AuthenticatedQueueSession.connect({ origin, accessToken: other.accessToken, workspaces: [{ id: workspace.id, afterSeq: '0' }], queue, trustedTime: () => 101, signal: first.signal, onMessage: () => {}, onClosed: () => {} });
    wrongAccount.pump(workspace.id); wrongAccount.close();
    expect(queue.next(owner.user.id, workspace.id, 102)?.id).toBe(id);
    const second = new AbortController();
    const uncertain = await AuthenticatedQueueSession.connect({ origin, accessToken: owner.accessToken, workspaces: [{ id: workspace.id, afterSeq: '0' }], queue, trustedTime: () => null, signal: second.signal, onMessage: () => {}, onClosed: () => {} });
    try { expect(queue.held(owner.user.id, workspace.id)).toEqual([{ id, reason: 'clock_uncertain' }]); }
    finally { uncertain.close(); }
  }, 15_000);
});
