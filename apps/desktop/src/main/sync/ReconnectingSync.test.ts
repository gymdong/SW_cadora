import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OfflineQueue } from './OfflineQueue';
import { ReconnectingSync, type SyncStateAdapter } from './ReconnectingSync';
import { AuthenticatedQueueSession } from './AuthenticatedQueueSession';
import { AtomicRecoveryStore } from './AtomicRecoveryStore';
import { SecureRefreshSession } from './SecureRefreshSession';
import { TeamIsolatedSync } from './TeamIsolatedSync';

const origin = 'http://127.0.0.1:18081';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function queue() { const dir = mkdtempSync(join(tmpdir(), 'cadora-reconnect-')); dirs.push(dir); return new OfflineQueue(join(dir, 'queue.json')); }
async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 30));
  expect(check()).toBe(true);
}
const emptyState: SyncStateAdapter = {
  cursors: async () => [], refreshSubscribed: async () => {}, historyTruncated: async () => {}, stageSnapshot: async () => {},
  stageRecoveryMessage: async () => {}, commitSnapshot: async () => {}, applyMessage: async () => {},
};

it('stops without requesting credentials after cancellation', async () => {
  let refreshes = 0; let expired = 0;
  const sync = new ReconnectingSync(origin, queue(), () => null, {
    current: async () => ({ accountId: 'account', accessToken: 'expired' }),
    refresh: async () => { refreshes++; throw new Error('network'); },
    expired: () => { expired++; },
  }, emptyState);
  sync.stop(); await sync.start(); expect(refreshes).toBe(0); expect(expired).toBe(0);
});

it('does not open team state when the authenticated account differs from the owner', async () => {
  let reads = 0; let expired = 0;
  const sync = new TeamIsolatedSync(origin, queue(), () => null, {
    current: async () => ({ accountId: 'other', accessToken: 'token' }),
    refresh: async () => { throw new Error('unexpected'); }, expired: () => { expired++; },
  }, { ...emptyState, cursors: async () => { reads++; return []; } }, 'owner', ['team']);
  await sync.start();
  expect(reads).toBe(0); expect(expired).toBe(0);
});

describe.skipIf(process.env['CADORA_SYNC_INTEGRATION'] !== 'true')('actual MySQL-backed server', () => {
  async function login() {
    const response = await fetch(`${origin}/v1/auth/dev-login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: 'recovery-test' }) });
    expect(response.status).toBe(200);
    return await response.json() as { accessToken: string; refreshToken: string; user: { id: string } };
  }
  async function workspace(accessToken: string) {
    const response = await fetch(`${origin}/v1/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ name: 'recovery-test', type: 'CUSTOM' }) });
    expect(response.status).toBe(201); return await response.json() as { id: string };
  }
  function enqueue(q: OfflineQueue, ws: string, user: string) {
    const id = randomUUID();
    q.enqueue({ id, v: 1, workspaceId: ws, userId: user, at: '2026-11-25T00:00:00Z', type: 'agent_activity', agentRunId: randomUUID(), activity: 'turn_end' }, 100);
    return id;
  }
  function shortToken(user: string) {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000); const header = encode({ alg: 'HS256', typ: 'JWT' });
    const payload = encode({ iss: 'cadora', sub: user, iat: now, exp: now + 3, jti: randomUUID() });
    const signature = createHmac('sha256', 'test-only-signing-key-at-least-32-bytes').update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${signature}`;
  }

  it('refreshes after the real 4001 close and reconnects with the rotated token', async () => {
    const auth = await login(); const ws = await workspace(auth.accessToken); const q = queue();
    let refreshes = 0; let expired = 0; let cursors = 0; let sentId = '';
    const sync = new ReconnectingSync(origin, q, () => 101, {
      current: async () => ({ accountId: auth.user.id, accessToken: shortToken(auth.user.id) }),
      refresh: async () => {
        refreshes++;
        const response = await fetch(`${origin}/v1/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: auth.refreshToken }) });
        expect(response.status).toBe(200); const rotated = await response.json() as { accessToken: string };
        sentId = enqueue(q, ws.id, auth.user.id);
        return { accountId: auth.user.id, accessToken: rotated.accessToken };
      }, expired: () => { expired++; },
    }, { ...emptyState, cursors: async () => { cursors++; return [{ id: ws.id, afterSeq: '0' }]; } });
    const running = sync.start();
    try { await until(() => refreshes === 1 && cursors >= 2 && !!sentId && q.next(auth.user.id, ws.id, 101) === null); expect(expired).toBe(0); }
    finally { sync.stop(); await running; }
  }, 20_000);

  it('applies a real expired-cursor snapshot before activating queued sends', async () => {
    const auth = await login(); const ws = await workspace(auth.accessToken); const q = queue(); enqueue(q, ws.id, auth.user.id);
    expect(ws.id).toMatch(/^[a-z0-9]+$/);
    execFileSync('docker', ['exec', 'cadora-task-1115-mysql', 'mysql', '-ucadora', '-plocal-test', 'cadora', '-e', `UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id='${ws.id}'`]);
    let staged = false; let committed = false; let truncated = false; let expired = false; let sequence = ''; const buffered: string[] = [];
    const sync = new ReconnectingSync(origin, q, () => 101, {
      current: async () => ({ accountId: auth.user.id, accessToken: auth.accessToken }),
      refresh: async () => { throw new Error('unexpected'); }, expired: () => { expired = true; },
    }, {
      ...emptyState,
      cursors: async () => [{ id: ws.id, afterSeq: '1' }],
      historyTruncated: async () => { truncated = true; },
      stageSnapshot: async (_account, snapshot) => {
        expect(truncated).toBe(true); sequence = snapshot.snapshotSeq; staged = true;
        const changed = await fetch(`${origin}/v1/workspaces/${ws.id}/members/me/sync`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.accessToken}` }, body: JSON.stringify({ appliedVersion: 0, onboarding: { steps: [], services: [] } }) });
        expect(changed.status).toBe(204);
      },
      stageRecoveryMessage: async (_account, _workspace, message) => { buffered.push((message as { t: string }).t); },
      commitSnapshot: async () => { expect(staged).toBe(true); expect(buffered).toContain('state.changed'); committed = true; },
    });
    const running = sync.start();
    try { await until(() => committed && q.next(auth.user.id, ws.id, 101) === null); expect(sequence).toBe('5'); expect(expired).toBe(false); }
    finally { sync.stop(); await running; }
  }, 20_000);

  it('persists real snapshot recovery and buffered changes across store restart', async () => {
    const auth = await login(); const ws = await workspace(auth.accessToken); const q = queue();
    const dir = mkdtempSync(join(tmpdir(), 'cadora-atomic-')); dirs.push(dir);
    const path = join(dir, 'state.json'); const store = new AtomicRecoveryStore(path, auth.user.id, ws.id);
    execFileSync('docker', ['exec', 'cadora-task-1115-mysql', 'mysql', '-ucadora', '-plocal-test', 'cadora', '-e', `UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id='${ws.id}'`]);
    let committed = false;
    const sync = new ReconnectingSync(origin, q, () => 101, {
      current: async () => ({ accountId: auth.user.id, accessToken: auth.accessToken }),
      refresh: async () => { throw new Error('unexpected'); }, expired: () => {},
    }, {
      ...emptyState,
      cursors: async () => [{ id: ws.id, afterSeq: store.read()?.cursor ?? '1' }],
      stageSnapshot: async (_account, snapshot) => {
        store.stageSnapshot(snapshot);
        const changed = await fetch(`${origin}/v1/workspaces/${ws.id}/members/me/sync`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.accessToken}` }, body: JSON.stringify({ appliedVersion: 0, onboarding: { steps: [], services: [] } }) });
        expect(changed.status).toBe(204);
        expect(store.read()).toBeNull();
      },
      stageRecoveryMessage: async (_account, _workspace, message) => { store.stageMessage(message); },
      commitSnapshot: async (_account, snapshot) => { store.commitSnapshot(snapshot); committed = true; },
    });
    const running = sync.start();
    try {
      await until(() => committed);
      const restored = new AtomicRecoveryStore(path, auth.user.id, ws.id).read();
      expect(restored?.cursor).toBe('5');
      expect(restored?.messages.map(message => message.t)).toContain('state.changed');
    } finally { sync.stop(); await running; }
  }, 20_000);

  it('recovers and publishes for one team while another team repeatedly fails recovery', async () => {
    const auth = await login(); const bad = await workspace(auth.accessToken); const good = await workspace(auth.accessToken); const q = queue();
    const badId = enqueue(q, bad.id, auth.user.id); enqueue(q, good.id, auth.user.id);
    for (const ws of [bad, good]) {
      expect(ws.id).toMatch(/^[a-z0-9]+$/);
      execFileSync('docker', ['exec', 'cadora-task-1115-mysql', 'mysql', '-ucadora', '-plocal-test', 'cadora', '-e', `UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id='${ws.id}'`]);
    }
    const dir = mkdtempSync(join(tmpdir(), 'cadora-isolation-')); dirs.push(dir);
    const store = new AtomicRecoveryStore(join(dir, 'good.json'), auth.user.id, good.id);
    let failed = 0; let committed = false;
    const sync = new TeamIsolatedSync(origin, q, () => 101, {
      current: async () => ({ accountId: auth.user.id, accessToken: auth.accessToken }),
      refresh: async () => { throw new Error('unexpected'); }, expired: () => {},
    }, {
      ...emptyState,
      cursors: async () => [{ id: bad.id, afterSeq: '1' }, { id: good.id, afterSeq: store.read()?.cursor ?? '1' }],
      stageSnapshot: async (_account, snapshot) => {
        if (snapshot.workspaceId === bad.id) { failed++; throw new Error('team_storage_failed'); }
        store.stageSnapshot(snapshot);
      },
      stageRecoveryMessage: async (_account, _id, message) => { store.stageMessage(message); },
      commitSnapshot: async (_account, snapshot) => { store.commitSnapshot(snapshot); committed = true; },
    }, auth.user.id, [bad.id, good.id]);
    const running = sync.start();
    try {
      await until(() => failed > 0 && committed && q.next(auth.user.id, good.id, 101) === null);
      expect(q.next(auth.user.id, bad.id, 101)?.id).toBe(badId);
      expect(new AtomicRecoveryStore(join(dir, 'good.json'), auth.user.id, good.id).read()?.cursor).toBe('5');
    } finally { sync.stop(); await running; }
  }, 20_000);

  it('rotates stored refresh credentials through the real server once for concurrent callers', async () => {
    const auth = await login();
    const dir = mkdtempSync(join(tmpdir(), 'cadora-auth-real-')); dirs.push(dir);
    const fakeEncryption = { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value.split('').reverse().join('')), decryptString: (value: Buffer) => value.toString().split('').reverse().join('') };
    const session = new SecureRefreshSession(join(dir, 'auth.json'), origin, fakeEncryption, () => {});
    session.install(auth.user.id, auth.accessToken, auth.refreshToken);
    const signal = new AbortController().signal;
    const [one, two] = await Promise.all([session.refresh(auth.user.id, signal), session.refresh(auth.user.id, signal)]);
    expect(one).toEqual(two);
    const me = await fetch(`${origin}/v1/me`, { headers: { Authorization: `Bearer ${one.accessToken}` } });
    expect(me.status).toBe(200);
    const resumed = new SecureRefreshSession(join(dir, 'auth.json'), origin, fakeEncryption, () => {});
    const again = await resumed.current(signal);
    expect(again.accountId).toBe(auth.user.id);
  }, 20_000);

  it('restarts recovery without advancing the cursor when staging fails', async () => {
    const auth = await login(); const ws = await workspace(auth.accessToken); const q = queue(); const id = enqueue(q, ws.id, auth.user.id);
    expect(ws.id).toMatch(/^[a-z0-9]+$/);
    execFileSync('docker', ['exec', 'cadora-task-1115-mysql', 'mysql', '-ucadora', '-plocal-test', 'cadora', '-e', `UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id='${ws.id}'`]);
    let attempts = 0; let committed = false;
    const sync = new ReconnectingSync(origin, q, () => 101, {
      current: async () => ({ accountId: auth.user.id, accessToken: auth.accessToken }),
      refresh: async () => { throw new Error('unexpected'); }, expired: () => {},
    }, {
      ...emptyState,
      cursors: async () => [{ id: ws.id, afterSeq: committed ? '5' : '1' }],
      stageSnapshot: async () => {
        attempts++;
        expect(q.next(auth.user.id, ws.id, 101)?.id).toBe(id);
        if (attempts === 1) throw new Error('local storage unavailable');
      },
      commitSnapshot: async () => { committed = true; },
    });
    const running = sync.start();
    try { await until(() => committed && q.next(auth.user.id, ws.id, 101) === null); expect(attempts).toBeGreaterThanOrEqual(2); }
    finally { sync.stop(); await running; }
  }, 20_000);

  it('treats a failed refresh as requiring login without rotating twice', async () => {
    let refreshes = 0; let expired = 0;
    const sync = new ReconnectingSync(origin, queue(), () => null, {
      current: async () => ({ accountId: 'account', accessToken: 'invalid' }),
      refresh: async () => { refreshes++; throw new Error('lost response'); },
      expired: () => { expired++; },
    }, emptyState);
    await sync.start(); expect(refreshes).toBe(1); expect(expired).toBe(1);
  }, 10_000);

  it('stops rather than sending another account queue when the token identity changes', async () => {
    const auth = await login(); const ws = await workspace(auth.accessToken); const q = queue();
    const id = enqueue(q, ws.id, auth.user.id); let expired = 0; let refreshes = 0;
    const sync = new ReconnectingSync(origin, q, () => 101, {
      current: async () => ({ accountId: 'different-account', accessToken: auth.accessToken }),
      refresh: async () => { refreshes++; throw new Error('unexpected'); }, expired: () => { expired++; },
    }, { ...emptyState, cursors: async () => [{ id: ws.id, afterSeq: '0' }] });
    await sync.start();
    expect(expired).toBe(1); expect(refreshes).toBe(0); expect(q.next(auth.user.id, ws.id, 101)?.id).toBe(id);
  }, 10_000);

  it('holds a revoked team queue and rechecks it after membership returns', async () => {
    const auth = await login(); const ws = await workspace(auth.accessToken); const q = queue();
    const id = enqueue(q, ws.id, auth.user.id); expect(ws.id).toMatch(/^[a-z0-9]+$/); expect(auth.user.id).toMatch(/^[a-z0-9]+$/);
    const sql = (role: string) => execFileSync('docker', ['exec', 'cadora-task-1115-mysql', 'mysql', '-ucadora', '-plocal-test', 'cadora', '-e', `UPDATE memberships SET role='${role}' WHERE workspace_id='${ws.id}' AND user_id='${auth.user.id}'`]);
    sql('VIEWER');
    const first = new AbortController();
    const viewer = await AuthenticatedQueueSession.connect({ origin, accessToken: auth.accessToken, expectedAccountId: auth.user.id, workspaces: [{ id: ws.id, afterSeq: '0' }], queue: q, trustedTime: () => 101, signal: first.signal, onMessage: () => {}, onClosed: () => {} });
    viewer.close(); expect(q.held(auth.user.id, ws.id)).toEqual([{ id, reason: 'permission' }]);
    sql('MEMBER');
    const second = new AbortController();
    const member = await AuthenticatedQueueSession.connect({ origin, accessToken: auth.accessToken, expectedAccountId: auth.user.id, workspaces: [{ id: ws.id, afterSeq: '0' }], queue: q, trustedTime: () => 101, signal: second.signal, onMessage: () => {}, onClosed: () => {} });
    try { await until(() => q.next(auth.user.id, ws.id, 101) === null); }
    finally { member.close(); }
  }, 15_000);
});
