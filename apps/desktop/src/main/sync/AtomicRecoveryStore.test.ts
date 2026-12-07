import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AtomicRecoveryStore } from './AtomicRecoveryStore';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function file() { const dir = mkdtempSync(join(tmpdir(), 'cadora-state-')); dirs.push(dir); return join(dir, 'state.json'); }
const snapshot = (workspaceId = 'team', snapshotSeq = '5') => ({ workspaceId, snapshotSeq, stateRevision: '1', config: null, members: [], activeRuns: [], alerts: [], generatedAt: '2026-11-25T09:00:00Z' });
const event = (seq: string, id = 'd5db31c1-f092-4827-aef0-38302ec3f7cc') => ({ t: 'event', seq, stateRevision: '2', event: { id, v: 1, workspaceId: 'team', userId: 'user', at: '2026-11-25T09:00:00Z', type: 'agent_activity', agentRunId: 'a4977e78-137c-41ca-a12d-7c1eec21d25b', activity: 'turn_end' } });

it('persists a snapshot and its buffered event atomically, leaving abandoned staging invisible', () => {
  const path = file(); const store = new AtomicRecoveryStore(path, 'account', 'team');
  store.stageSnapshot(snapshot()); store.commitSnapshot(snapshot());
  store.stageSnapshot(snapshot('team', '20')); store.stageMessage(event('21'));
  expect(() => store.applyMessage(event('6'))).toThrow('recovery_in_progress');
  expect(new AtomicRecoveryStore(path, 'account', 'team').read()?.cursor).toBe('5');
  store.commitSnapshot(snapshot('team', '20'));
  const restored = new AtomicRecoveryStore(path, 'account', 'team').read();
  expect(restored?.cursor).toBe('21'); expect(restored?.messages).toEqual([event('21')]);
});

it('rejects wrong owners, out-of-order or conflicting events without moving the cursor', () => {
  const path = file(); const store = new AtomicRecoveryStore(path, 'account', 'team');
  store.stageSnapshot(snapshot()); store.commitSnapshot(snapshot()); store.applyMessage(event('6'));
  store.applyMessage(event('6'));
  expect(() => store.applyMessage(event('7'))).toThrow('event_conflict');
  expect(() => store.applyMessage(event('4', '3e637794-7f44-4cca-8ad8-b331ef6adddd'))).toThrow('invalid_event_order');
  expect(new AtomicRecoveryStore(path, 'account', 'team').read()?.cursor).toBe('6');
  expect(() => new AtomicRecoveryStore(path, 'other', 'team')).toThrow('invalid_recovery_store');
});

it('fails closed on a corrupted cursor and does not mutate the stored bytes', () => {
  const path = file(); const store = new AtomicRecoveryStore(path, 'account', 'team');
  store.stageSnapshot(snapshot()); store.commitSnapshot(snapshot());
  const value = JSON.parse(readFileSync(path, 'utf8')); value.cursor = '999'; writeFileSync(path, JSON.stringify(value));
  const corrupted = readFileSync(path, 'utf8');
  expect(() => new AtomicRecoveryStore(path, 'account', 'team')).toThrow('invalid_recovery_store');
  expect(readFileSync(path, 'utf8')).toBe(corrupted);
});

it('discards interrupted recovery and permits the previously committed team to resume', () => {
  const store = new AtomicRecoveryStore(file(), 'account', 'team');
  store.stageSnapshot(snapshot()); store.commitSnapshot(snapshot());
  store.stageSnapshot(snapshot('team', '20')); store.stageMessage(event('21'));
  store.discardStaged(); store.applyMessage(event('6'));
  expect(store.read()?.cursor).toBe('6');
});
