import { describe, expect, it, vi } from 'vitest';
import { ConfigPlanner } from './config-plan';
import type { SharedConfig } from '@cadora/protocol';

const initial = (): SharedConfig => ({ repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } });
const changed = (): SharedConfig => ({ ...initial(), scripts: [{ id: 'dev', name: 'dev', command: 'npm run dev', autoStart: true, requiresApproval: true }], pinnedTabs: [{ id: 'docs', title: 'Docs', url: 'https://example.com' }] });

describe('shared configuration plans', () => {
  it('applies safe changes without running unapproved changes and retries only unfinished work', async () => {
    const adapter = { currentTargetVersion: vi.fn().mockResolvedValue(2), applySection: vi.fn().mockResolvedValue(undefined), markApplied: vi.fn().mockResolvedValue(undefined) };
    const planner = new ConfigPlanner(adapter);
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
    const planner = new ConfigPlanner(adapter);
    const old = planner.stage('one', 2, initial(), changed());
    const id = old.find((item) => item.requiresApproval)!.id;
    planner.stage('two', 2, initial(), changed());
    await expect(planner.apply('two', 2, [id])).rejects.toThrow('invalid_approval');
    await expect(planner.apply('one', 2, [id, id])).rejects.toThrow('invalid_approval');
    planner.stage('one', 2, initial(), changed());
    await expect(planner.apply('one', 2, [id])).rejects.toThrow('invalid_approval');
    await expect(planner.apply('one', 2, [])).rejects.toThrow('stale_plan');
    expect(adapter.applySection).not.toHaveBeenCalled();
    expect(adapter.markApplied).not.toHaveBeenCalled();
  });
  it('reports failed operations and never marks a partially applied version', async () => {
    const adapter = { currentTargetVersion: vi.fn().mockResolvedValue(2), applySection: vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined), markApplied: vi.fn() };
    const planner = new ConfigPlanner(adapter);
    const changes = planner.stage('local', 2, initial(), changed());
    const id = changes.find((item) => item.requiresApproval)!.id;
    expect(await planner.apply('local', 2, [id])).toEqual([{ path: 'scripts', status: 'failed' }, { path: 'pinnedTabs', status: 'done' }]);
    expect(adapter.markApplied).not.toHaveBeenCalled();
    await planner.apply('local', 2, [id]);
    expect(adapter.applySection).toHaveBeenCalledTimes(3);
    expect(adapter.markApplied).toHaveBeenCalledWith('local', 2);
  });
});
