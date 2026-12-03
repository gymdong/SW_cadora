import { randomUUID } from 'node:crypto';
import { helloOkSchema, serverWsMessageSchema, type SyncSnapshot } from '@cadora/protocol';
import { AuthenticatedQueueSession } from './AuthenticatedQueueSession';
import { OfflineQueue } from './OfflineQueue';

type Access = { accountId: string; accessToken: string };
type Cursor = { id: string; afterSeq: string };

/** The caller owns secure token storage, global refresh coalescing, and aborts on account switch. */
export interface SyncAuthAdapter {
  current(signal: AbortSignal): Promise<Access>;
  refresh(accountId: string, signal: AbortSignal): Promise<Access>;
  expired(): void;
}

/** Implementations must keep recovery staging separate from committed cursors and honor abort. */
export interface SyncStateAdapter {
  cursors(accountId: string, signal: AbortSignal): Promise<Cursor[]>;
  /** Re-read authorized REST resources while this supervisor buffers subsequent messages. */
  refreshSubscribed(accountId: string, workspaceIds: string[], signal: AbortSignal): Promise<void>;
  historyTruncated(accountId: string, workspaceId: string, signal: AbortSignal): Promise<void>;
  stageSnapshot(accountId: string, snapshot: SyncSnapshot, signal: AbortSignal): Promise<void>;
  stageRecoveryMessage(accountId: string, workspaceId: string, message: unknown, signal: AbortSignal): Promise<void>;
  commitSnapshot(accountId: string, snapshot: SyncSnapshot, signal: AbortSignal): Promise<void>;
  /** Atomically apply each event and its cursor; incomplete staging must not advance cursors. */
  applyMessage(accountId: string, message: unknown, signal: AbortSignal): Promise<void>;
}

type Recovery = { subscribeRid: string; timer: ReturnType<typeof setTimeout>; applyRid?: string; snapshot?: SyncSnapshot };

/** Main-only supervisor; no production adapter is installed until authentication and storage exist. */
export class ReconnectingSync {
  private readonly stopSignal = new AbortController();
  private currentSession: AuthenticatedQueueSession | null = null;
  private running: Promise<void> | null = null;
  private refreshFlight: Promise<Access> | null = null;
  private refreshFailed = false;

  constructor(private readonly origin: string, private readonly queue: OfflineQueue,
    private readonly trustedTime: () => number | null, private readonly auth: SyncAuthAdapter,
    private readonly state: SyncStateAdapter) {}

  start(): Promise<void> {
    if (!this.running) this.running = this.run();
    return this.running;
  }

  stop(): void { this.stopSignal.abort(); this.currentSession?.close(); }

  private refresh(accountId: string): Promise<Access> {
    if (this.refreshFailed) return Promise.reject(new Error('auth_expired'));
    if (!this.refreshFlight) {
      this.refreshFlight = this.auth.refresh(accountId, this.stopSignal.signal).then(value => {
        if (value.accountId !== accountId || !value.accessToken) throw new Error('auth_expired');
        return value;
      }).catch(() => { this.refreshFailed = true; if (!this.stopSignal.signal.aborted) this.auth.expired(); throw new Error('auth_expired'); })
        .finally(() => { this.refreshFlight = null; });
    }
    return this.refreshFlight;
  }

  private async run(): Promise<void> {
    if (this.stopSignal.signal.aborted) return;
    let access: Access;
    try { access = await this.auth.current(this.stopSignal.signal); }
    catch { if (!this.stopSignal.signal.aborted) this.auth.expired(); return; }
    if (!access.accountId || !access.accessToken) { this.auth.expired(); return; }
    while (!this.stopSignal.signal.aborted) {
      try {
        const code = await this.connectOnce(access);
        if (this.stopSignal.signal.aborted) return;
        if (code === 4001) access = await this.refresh(access.accountId);
        else await this.delay();
      } catch (error) {
        if (this.stopSignal.signal.aborted || this.refreshFailed) return;
        if (error instanceof Error && error.message === 'sync_identity_changed') { this.auth.expired(); return; }
        if (error instanceof Error && error.message === 'sync_unauthenticated') {
          try { access = await this.refresh(access.accountId); } catch { return; }
        } else await this.delay();
      }
    }
  }

  private delay(): Promise<void> {
    return new Promise(resolve => {
      const signal = this.stopSignal.signal;
      if (signal.aborted) { resolve(); return; }
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, 1000);
      signal.addEventListener('abort', done, { once: true });
    });
  }

  private async connectOnce(access: Access): Promise<number | undefined> {
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    this.stopSignal.signal.addEventListener('abort', stop, { once: true });
    if (this.stopSignal.signal.aborted) attempt.abort();
    let finish!: (code?: number) => void;
    const closed = new Promise<number | undefined>(resolve => { finish = resolve; });
    const buffered: unknown[] = [];
    const recoveries = new Map<string, Recovery>();
    let deliver: ((message: unknown) => void) | null = null;
    try {
      const workspaces = await this.state.cursors(access.accountId, attempt.signal);
      const session = await AuthenticatedQueueSession.connect({ origin: this.origin, accessToken: access.accessToken,
        expectedAccountId: access.accountId, workspaces, queue: this.queue, trustedTime: this.trustedTime,
        signal: attempt.signal, onClosed: code => finish(code), onMessage: message => {
          if (deliver) deliver(message);
          else if (buffered.length < 500) buffered.push(message);
          else attempt.abort();
        } });
      this.currentSession = session;
      let pending = 0;
      let chain = Promise.resolve();
      deliver = message => {
        if (++pending > 500) { attempt.abort(); return; }
        chain = chain.then(async () => {
          if (attempt.signal.aborted) return;
          const hello = helloOkSchema.safeParse(message);
          if (hello.success) {
            await this.state.refreshSubscribed(access.accountId, hello.data.subscriptions.filter(item => item.status === 'subscribed').map(item => item.workspaceId), attempt.signal);
            if (attempt.signal.aborted) return;
            for (const item of hello.data.subscriptions) if (item.status === 'recovery_required') {
              const rid = randomUUID();
              recoveries.set(item.workspaceId, { subscribeRid: rid, timer: setTimeout(() => attempt.abort(), 60_000) });
              session.subscribeSnapshot(item.workspaceId, rid);
            }
            return;
          }
          const parsed = serverWsMessageSchema.parse(message);
          if (parsed.t === 'snapshot.subscribed') {
            const recovery = recoveries.get(parsed.workspaceId);
            if (!recovery || recovery.subscribeRid !== parsed.rid || recovery.applyRid) throw new Error('snapshot_invalid');
            const snapshot = await session.readSnapshot(parsed.workspaceId, parsed.snapshotToken);
            await this.state.historyTruncated(access.accountId, parsed.workspaceId, attempt.signal);
            await this.state.stageSnapshot(access.accountId, snapshot, attempt.signal);
            if (attempt.signal.aborted) return;
            recovery.snapshot = snapshot; recovery.applyRid = randomUUID();
            session.applySnapshot(snapshot, parsed.snapshotToken, recovery.applyRid);
            return;
          }
          if (parsed.t === 'snapshot.ready') {
            const recovery = recoveries.get(parsed.workspaceId);
            if (!recovery?.snapshot || parsed.rid !== recovery.applyRid || parsed.snapshotSeq !== recovery.snapshot.snapshotSeq || parsed.stateRevision !== recovery.snapshot.stateRevision) throw new Error('snapshot_invalid');
            await this.state.commitSnapshot(access.accountId, recovery.snapshot, attempt.signal);
            if (attempt.signal.aborted) return;
            clearTimeout(recovery.timer); recoveries.delete(parsed.workspaceId); session.activateRecoveredTeam(parsed.workspaceId); return;
          }
          if (parsed.t === 'error' && parsed.code === 'forbidden' && parsed.workspaceId && recoveries.has(parsed.workspaceId)) {
            clearTimeout(recoveries.get(parsed.workspaceId)!.timer);
            recoveries.delete(parsed.workspaceId);
            this.queue.suspendPermission(access.accountId, parsed.workspaceId);
            await this.state.applyMessage(access.accountId, parsed, attempt.signal);
            return;
          }
          if (parsed.t === 'error' && (parsed.code === 'resync_required' || parsed.code === 'snapshot_invalid')) throw new Error('snapshot_invalid');
          if (parsed.t !== 'ack' && parsed.t !== 'pong') {
            const workspaceId = parsed.t === 'event' ? parsed.event.workspaceId :
              parsed.t === 'alert' ? parsed.alert.workspaceId : 'workspaceId' in parsed ? parsed.workspaceId : undefined;
            if (workspaceId && recoveries.get(workspaceId)?.applyRid)
              await this.state.stageRecoveryMessage(access.accountId, workspaceId, parsed, attempt.signal);
            else await this.state.applyMessage(access.accountId, parsed, attempt.signal);
          }
        }).catch(() => { attempt.abort(); }).finally(() => { pending--; });
      };
      for (const message of buffered) deliver(message);
      const code = await closed;
      attempt.abort();
      await chain;
      return code;
    } finally {
      for (const recovery of recoveries.values()) clearTimeout(recovery.timer);
      attempt.abort(); this.currentSession = null;
      this.stopSignal.signal.removeEventListener('abort', stop);
    }
  }
}
