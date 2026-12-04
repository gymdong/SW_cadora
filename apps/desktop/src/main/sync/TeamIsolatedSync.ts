import { serverWsMessageSchema, type SyncSnapshot } from '@cadora/protocol';
import { OfflineQueue } from './OfflineQueue';
import { ReconnectingSync, type SyncAuthAdapter, type SyncStateAdapter } from './ReconnectingSync';

/**
 * Each team owns its own transport and recovery lifecycle. The caller must stop
 * this instance on account changes, and supply one shared, coalescing auth owner.
 * Creating one connection per team trades connection cost for failure isolation.
 */
export class TeamIsolatedSync {
  private readonly supervisors: ReconnectingSync[];
  private running: Promise<void> | null = null;

  constructor(origin: string, queue: OfflineQueue, trustedTime: () => number | null,
    auth: SyncAuthAdapter, state: SyncStateAdapter, accountId: string, workspaceIds: readonly string[]) {
    if (!accountId || workspaceIds.length > 50 || workspaceIds.some(id => !id) || new Set(workspaceIds).size !== workspaceIds.length) throw new Error('invalid_teams');
    this.supervisors = workspaceIds.map(workspaceId => {
      let identityChanged = false;
      const guardAccount = (id: string) => { if (id !== accountId) { identityChanged = true; throw new Error('sync_identity_changed'); } };
      const guardTeam = (id: string) => { if (id !== workspaceId) throw new Error('invalid_workspace'); };
      const checkedMessage = (raw: unknown) => {
        const message = serverWsMessageSchema.parse(raw);
        const id = message.t === 'event' ? message.event.workspaceId : message.t === 'alert' ? message.alert.workspaceId : 'workspaceId' in message ? message.workspaceId : undefined;
        if (id) guardTeam(id);
        if (message.t === 'alert' && message.alert.recipientId !== accountId) throw new Error('invalid_recipient');
        return message;
      };
      const scopedAuth: SyncAuthAdapter = {
        current: async signal => { const value = await auth.current(signal); guardAccount(value.accountId); return value; },
        refresh: async (account, signal) => { guardAccount(account); const value = await auth.refresh(account, signal); guardAccount(value.accountId); return value; },
        expired: () => { if (!identityChanged) auth.expired(); },
      };
      const scopedState: SyncStateAdapter = {
        cursors: async (account, signal) => {
          guardAccount(account);
          const matches = (await state.cursors(account, signal)).filter(item => item.id === workspaceId);
          if (matches.length !== 1) throw new Error('invalid_workspace');
          return matches;
        },
        refreshSubscribed: async (account, ids, signal) => { guardAccount(account); ids.forEach(guardTeam); await state.refreshSubscribed(account, ids, signal); },
        historyTruncated: async (account, id, signal) => { guardAccount(account); guardTeam(id); await state.historyTruncated(account, id, signal); },
        stageSnapshot: async (account, snapshot: SyncSnapshot, signal) => { guardAccount(account); guardTeam(snapshot.workspaceId); await state.stageSnapshot(account, snapshot, signal); },
        stageRecoveryMessage: async (account, id, message, signal) => { guardAccount(account); guardTeam(id); await state.stageRecoveryMessage(account, id, checkedMessage(message), signal); },
        commitSnapshot: async (account, snapshot, signal) => { guardAccount(account); guardTeam(snapshot.workspaceId); await state.commitSnapshot(account, snapshot, signal); },
        applyMessage: async (account, raw, signal) => {
          guardAccount(account);
          await state.applyMessage(account, checkedMessage(raw), signal);
        },
      };
      return new ReconnectingSync(origin, queue, trustedTime, scopedAuth, scopedState);
    });
  }

  start(): Promise<void> {
    if (!this.running) this.running = Promise.all(this.supervisors.map(supervisor => supervisor.start())).then(() => {});
    return this.running;
  }

  stop(): void { this.supervisors.forEach(supervisor => supervisor.stop()); }
}
