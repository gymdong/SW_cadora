import { randomUUID } from 'node:crypto';
import { sharedConfigSchema, type SharedConfig } from '@cadora/protocol';

type Section = keyof SharedConfig;
export type Change = { id: string; path: Section; requiresApproval: boolean };
type Plan = { version: number; target: SharedConfig; changes: Change[]; completed: Set<string> };
type Outcome = { path: Section; status: 'done' | 'skipped' | 'failed' };

/** Adapters must persist only shared data; execution and local workspace storage belong to their respective integrations. */
export interface ConfigPlanAdapter {
  currentTargetVersion(workspaceId: string): Promise<number>;
  applySection(workspaceId: string, section: Section, target: SharedConfig): Promise<void>;
  markApplied(workspaceId: string, version: number): Promise<void>;
}

const sections: Section[] = ['repo', 'scripts', 'pinnedTabs', 'materials', 'services', 'aiRules', 'secrets', 'watch'];

/** Compare validated shared snapshots only. Each new plan invalidates older approval IDs. */
export class ConfigPlanner {
  private plans = new Map<string, Plan>();
  private busy = new Set<string>();
  constructor(private readonly adapter: ConfigPlanAdapter) {}

  stage(workspaceId: string, version: number, previous: unknown, next: unknown): Change[] {
    if (!workspaceId || !Number.isSafeInteger(version) || version < 1 || this.busy.has(workspaceId)) throw new Error('invalid_plan');
    const oldConfig = sharedConfigSchema.parse(previous);
    const target = structuredClone(sharedConfigSchema.parse(next));
    const changes = sections.filter((key) => JSON.stringify(oldConfig[key]) !== JSON.stringify(target[key])).map((path) => ({ id: randomUUID(), path, requiresApproval: path === 'repo' || path === 'scripts' }));
    this.plans.set(workspaceId, { version, target, changes, completed: new Set() });
    return structuredClone(changes);
  }

  async apply(workspaceId: string, version: number, approvals: string[]): Promise<Outcome[]> {
    const plan = this.plans.get(workspaceId);
    if (!plan || plan.version !== version || this.busy.has(workspaceId) || !Array.isArray(approvals)) throw new Error('invalid_plan');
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
        try { await this.adapter.applySection(workspaceId, change.path, structuredClone(plan.target)); plan.completed.add(change.id); outcomes.push({ path: change.path, status: 'done' }); }
        catch { outcomes.push({ path: change.path, status: 'failed' }); }
      }
      if (outcomes.every((item) => item.status === 'done')) {
        if (await this.adapter.currentTargetVersion(workspaceId) !== version) throw new Error('stale_plan');
        await this.adapter.markApplied(workspaceId, version);
        this.plans.delete(workspaceId);
      }
      return outcomes;
    } finally { this.busy.delete(workspaceId); }
  }
}
