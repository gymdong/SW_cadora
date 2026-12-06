import { describe, expect, it, vi } from 'vitest';
import { ConfigPlanner } from './config-plan';
import type { SharedConfig } from '@cadora/protocol';

const initial = (): SharedConfig => ({ repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } });
const changed = (): SharedConfig => ({ ...initial(), scripts: [{ id: 'dev', name: 'dev', command: 'npm run dev', autoStart: true, requiresApproval: true }], pinnedTabs: [{ id: 'docs', title: 'Docs', url: 'https://example.com' }] });
const memoryStore = () => {
  const data = new Map<string, unknown>();
  const key = (account: string, workspace: string) => JSON.stringify([account, workspace]);
  return { load: (a: string, w: string) => data.get(key(a, w)) ?? null, save: (a: string, w: string, value: unknown) => { data.set(key(a, w), structuredClone(value)); }, remove: (a: string, w: string) => { data.delete(key(a, w)); } };
};

describe('shared configuration plans', () => {
  it('ignores object key order but detects reordered scripts', () => {
    const adapter = { currentTargetVersion: vi.fn(), applySection: vi.fn(), markApplied: vi.fn() };
    const planner = new ConfigPlanner(adapter, 'account', memoryStore());
    const first = changed();
    const reorderedKeys = { ...first, scripts: [{ requiresApproval: true, autoStart: true, command: 'npm run dev', name: 'dev', id: 'dev' }] };
    expect(planner.stage('one', 2, first, reorderedKeys)).toEqual([]);
    const secondScript = { id: 'test', name: 'test', command: 'npm test', autoStart: false, requiresApproval: true };
    expect(planner.stage('two', 2, { ...first, scripts: [...first.scripts, secondScript] }, { ...first, scripts: [secondScript, ...first.scripts] })).toEqual([expect.objectContaining({ path: 'scripts', requiresApproval: true })]);
  });
  it('applies safe changes without running unapproved changes and retries only unfinished work', async () => {
    const adapter = { currentTargetVersion: vi.fn().mockResolvedValue(2), applySection: vi.fn().mockResolvedValue(undefined), markApplied: vi.fn().mockResolvedValue(undefined) };
    const planner = new ConfigPlanner(adapter, 'account', memoryStore());
    const changes = planner.stage('local', 2, initial(), changed());
    const script = changes.find((item) => item.path === 'scripts')!;
    expect(script.requiresApproval).toBe(true);
    expect(await planner.apply('local', 2, [])).toEqual([{ path: 'scripts', status: 'skipped' }, { path: 'pinnedTabs', status: 'done' }]);
    expect(adapter.applySection).toHaveBeenCalledTimes(1);
    expect(adapter.markApplied).not.toHaveBeenCalled();
    expect(await planner.apply('local', 2, [script.id])).toEqual([{ path: 'scripts', status: 'done' }, { path: 'pinnedTabs', status: 'done' }]);
    expect(adapter.applySection).toHaveBeenCalledTimes(2);
    expect(adapter.markApplied).toHaveBeenCalledWith('local', 2);
  });
  it('rejects foreign, duplicate and stale approvals without touching the adapter', async () => {
    const adapter = { currentTargetVersion: vi.fn().mockResolvedValue(3), applySection: vi.fn(), markApplied: vi.fn() };
    const planner = new ConfigPlanner(adapter, 'account', memoryStore());
    const old = planner.stage('one', 2, initial(), changed());
    const id = old.find((item) => item.requiresApproval)!.id;
    planner.stage('two', 2, initial(), changed());
    await expect(planner.apply('two', 2, [id])).rejects.toThrow('invalid_approval');
    await expect(planner.apply('one', 2, [id, id])).rejects.toThrow('invalid_approval');
    expect(() => planner.stage('one', 2, initial(), changed())).toThrow('pending_plan_exists');
    await expect(planner.apply('one', 2, [])).rejects.toThrow('stale_plan');
    expect(adapter.applySection).not.toHaveBeenCalled();
    expect(adapter.markApplied).not.toHaveBeenCalled();
  });
  it('reports failed operations and never marks a partially applied version', async () => {
    const adapter = { currentTargetVersion: vi.fn().mockResolvedValue(2), applySection: vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined), markApplied: vi.fn() };
    const store = memoryStore();
    const planner = new ConfigPlanner(adapter, 'account', store);
    const changes = planner.stage('local', 2, initial(), changed());
    const id = changes.find((item) => item.requiresApproval)!.id;
    expect(await planner.apply('local', 2, [id])).toEqual([{ path: 'scripts', status: 'failed' }]);
    expect(adapter.markApplied).not.toHaveBeenCalled();
    await expect(planner.apply('local', 2, [id])).rejects.toThrow('recovery_required');
    expect(() => new ConfigPlanner(adapter, 'account', store).restore('local')).toThrow('recovery_required');
    expect(adapter.applySection).toHaveBeenCalledTimes(1);
  });
  it('restores pending approvals for the same account and workspace only', async () => {
    const adapter = { currentTargetVersion: vi.fn().mockResolvedValue(2), applySection: vi.fn().mockResolvedValue(undefined), markApplied: vi.fn() };
    const store = memoryStore();
    const changes = new ConfigPlanner(adapter, 'a', store).stage('local', 2, initial(), changed());
    expect(new ConfigPlanner(adapter, 'b', store).restore('local')).toEqual([]);
    const resumed = new ConfigPlanner(adapter, 'a', store);
    expect(resumed.restore('other')).toEqual([]);
    expect(resumed.restore('local')).toEqual(changes);
    await resumed.apply('local', 2, []);
    const resumedAgain = new ConfigPlanner(adapter, 'a', store);
    resumedAgain.restore('local');
    await resumedAgain.apply('local', 2, [changes.find((item) => item.requiresApproval)!.id]);
    expect(adapter.applySection).toHaveBeenCalledTimes(2);
    expect(adapter.markApplied).toHaveBeenCalledWith('local', 2);
  });
});
