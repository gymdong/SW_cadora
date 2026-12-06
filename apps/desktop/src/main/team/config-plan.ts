import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { sharedConfigSchema, type SharedConfig } from '@cadora/protocol';

type Section = keyof SharedConfig;
export type Change = { id: string; path: Section; requiresApproval: boolean };
type Plan = { version: number; target: SharedConfig; changes: Change[]; completed: Set<string>; inFlight: string | null };
type Outcome = { path: Section; status: 'done' | 'skipped' | 'failed' };

/** Adapters must persist only shared data; execution and local workspace storage belong to their respective integrations. */
export interface ConfigPlanAdapter {
  currentTargetVersion(workspaceId: string): Promise<number>;
  applySection(workspaceId: string, section: Section, target: SharedConfig): Promise<void>;
  markApplied(workspaceId: string, version: number): Promise<void>;
}
export interface ConfigPlanStore {
  load(accountId: string, workspaceId: string): unknown | null;
  save(accountId: string, workspaceId: string, plan: unknown): void;
  remove(accountId: string, workspaceId: string): void;
}

const sections: Section[] = ['repo', 'scripts', 'pinnedTabs', 'materials', 'services', 'aiRules', 'secrets', 'watch'];

/** Compare validated shared snapshots only. Each new plan invalidates older approval IDs. */
export class ConfigPlanner {
  private plans = new Map<string, Plan>();
  private busy = new Set<string>();
  constructor(private readonly adapter: ConfigPlanAdapter, private readonly accountId: string, private readonly store: ConfigPlanStore) {
    if (!accountId) throw new Error('invalid_account');
  }

  private persist(workspaceId: string, plan: Plan): void {
    this.store.save(this.accountId, workspaceId, { version: plan.version, target: plan.target, changes: plan.changes, completed: [...plan.completed], inFlight: plan.inFlight });
  }

  restore(workspaceId: string): Change[] {
    if (!workspaceId || this.busy.has(workspaceId)) throw new Error('invalid_plan');
    const raw = this.store.load(this.accountId, workspaceId) as Record<string, unknown> | null;
    if (!raw) return [];
    const target = sharedConfigSchema.parse(raw.target);
    if (!Number.isSafeInteger(raw.version) || (raw.version as number) < 1 || !Array.isArray(raw.changes) || !Array.isArray(raw.completed) || (raw.inFlight !== null && typeof raw.inFlight !== 'string')) throw new Error('invalid_plan');
    const changes = raw.changes as Change[];
    if (changes.some((c) => !c || typeof c.id !== 'string' || !c.id || !sections.includes(c.path) || c.requiresApproval !== (c.path === 'repo' || c.path === 'scripts')) || new Set(changes.map(c => c.id)).size !== changes.length || new Set(changes.map(c => c.path)).size !== changes.length || raw.completed.some((id) => typeof id !== 'string' || !changes.some(c => c.id === id)) || (raw.inFlight !== null && raw.inFlight !== 'markApplied' && !changes.some(c => c.id === raw.inFlight))) throw new Error('invalid_plan');
    const plan: Plan = { version: raw.version as number, target, changes, completed: new Set(raw.completed as string[]), inFlight: raw.inFlight as string | null };
    this.plans.set(workspaceId, plan);
    if (plan.inFlight) throw new Error('recovery_required');
    return structuredClone(changes);
  }

  stage(workspaceId: string, version: number, previous: unknown, next: unknown): Change[] {
    if (!workspaceId || !Number.isSafeInteger(version) || version < 1 || this.busy.has(workspaceId)) throw new Error('invalid_plan');
    const stored = this.store.load(this.accountId, workspaceId) as { inFlight?: unknown } | null;
    if (stored) throw new Error(stored.inFlight !== null ? 'recovery_required' : 'pending_plan_exists');
    const oldConfig = sharedConfigSchema.parse(previous);
    const target = structuredClone(sharedConfigSchema.parse(next));
    const changes = sections.filter((key) => !isDeepStrictEqual(oldConfig[key], target[key])).map((path) => ({ id: randomUUID(), path, requiresApproval: path === 'repo' || path === 'scripts' }));
    const plan = { version, target, changes, completed: new Set<string>(), inFlight: null };
    this.persist(workspaceId, plan);
    this.plans.set(workspaceId, plan);
    return structuredClone(changes);
  }

  async apply(workspaceId: string, version: number, approvals: string[]): Promise<Outcome[]> {
    const plan = this.plans.get(workspaceId);
    if (!plan || plan.version !== version || this.busy.has(workspaceId) || !Array.isArray(approvals)) throw new Error('invalid_plan');
    if (plan.inFlight) throw new Error('recovery_required');
    const approved = new Set(approvals);
    if (approved.size !== approvals.length || approvals.some((id) => !plan.changes.some((change) => change.id === id && change.requiresApproval))) throw new Error('invalid_approval');
    this.busy.add(workspaceId);
    try {
      if (await this.adapter.currentTargetVersion(workspaceId) !== version) throw new Error('stale_plan');
      const outcomes: Outcome[] = [];
      for (const change of plan.changes) {
        if (plan.completed.has(change.id)) { outcomes.push({ path: change.path, status: 'done' }); continue; }
        if (change.requiresApproval && !approved.has(change.id)) { outcomes.push({ path: change.path, status: 'skipped' }); continue; }
        // Recheck before every operation: a newer fetched version invalidates this plan.
        if (await this.adapter.currentTargetVersion(workspaceId) !== version) throw new Error('stale_plan');
        plan.inFlight = change.id;
        this.persist(workspaceId, plan);
        try { await this.adapter.applySection(workspaceId, change.path, structuredClone(plan.target)); }
        catch { outcomes.push({ path: change.path, status: 'failed' }); return outcomes; }
        plan.completed.add(change.id); plan.inFlight = null;
        try { this.persist(workspaceId, plan); } catch (error) { plan.inFlight = change.id; throw error; }
        outcomes.push({ path: change.path, status: 'done' });
      }
      if (outcomes.every((item) => item.status === 'done')) {
        if (await this.adapter.currentTargetVersion(workspaceId) !== version) throw new Error('stale_plan');
        plan.inFlight = 'markApplied'; this.persist(workspaceId, plan);
        await this.adapter.markApplied(workspaceId, version);
        this.store.remove(this.accountId, workspaceId);
        this.plans.delete(workspaceId);
      }
      return outcomes;
    } finally { this.busy.delete(workspaceId); }
  }
}
