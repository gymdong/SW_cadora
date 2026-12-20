import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OfflineQueue } from './OfflineQueue';

const dirs: string[] = [];
function path() { const dir = mkdtempSync(join(tmpdir(), 'cadora-queue-')); dirs.push(dir); return join(dir, 'queue.json'); }
const event = (id: string, userId = 'alice', workspaceId = 'team') => ({ id, v: 1, type: 'agent_activity', workspaceId, userId, at: '2026-01-01T00:00:00Z', agentRunId: '8f9a0c2e-1234-4123-8123-123456789abc', activity: 'turn_end' });
const a = '6c1e4f7a-2b0d-4d8e-9a51-0f3b2c7d9e10';
const b = '6c1e4f7a-2b0d-4d8e-9a51-0f3b2c7d9e11';
const c = '6c1e4f7a-2b0d-4d8e-9a51-0f3b2c7d9e12';
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('OfflineQueue', () => {
  it('persists order and identity, isolates accounts and teams, and removes only acknowledged heads', () => {
    const file = path(); let queue = new OfflineQueue(file);
    queue.enqueue(event(a), 1000); queue.enqueue(event(b), 1001); queue.enqueue(event(c, 'bob', 'other'), 1002);
    queue = new OfflineQueue(file);
    expect(queue.next('alice', 'other', 1003)).toBeNull();
    expect(queue.next('bob', 'other', 1003)).toEqual(event(c, 'bob', 'other'));
    expect(queue.next('alice', 'team', 1003)).toEqual(event(a));
    expect(queue.acknowledge('alice', 'team', b)).toBe(false);
    expect(queue.acknowledge('bob', 'team', a)).toBe(false);
    expect(queue.next('alice', 'team', 1004)).toEqual(event(a));
    expect(queue.acknowledge('alice', 'team', a)).toBe(true);
    expect(new OfflineQueue(file).next('alice', 'team', 1005)).toEqual(event(b));
  });
  it('holds expired, backward and uncertain clocks permanently until confirmed deletion', () => {
    const file = path(); let queue = new OfflineQueue(file);
    queue.enqueue(event(a), 1000); queue.enqueue(event(b), 1001);
    expect(queue.next('alice', 'team', 1000 + 30 * 86400000 + 1)).toBeNull();
    expect(queue.held('alice', 'team')).toEqual([{ id: a, reason: 'expired' }]);
    expect(queue.next('alice', 'team', 1000 + 30 * 86400000 + 2)).toBeNull();
    expect(queue.deleteHeld('alice', 'team', a)).toBe(true);
    expect(queue.next('alice', 'team', null)).toBeNull();
    queue = new OfflineQueue(file);
    expect(queue.held('alice', 'team')).toEqual([{ id: b, reason: 'clock_uncertain' }]);
    expect(queue.next('alice', 'team', 1000 + 30 * 86400000 + 3)).toBeNull();
    queue.enqueue(event(c), 3);
    expect(queue.held('alice', 'team')).toContainEqual({ id: c, reason: 'clock_uncertain' });
  });
  it('rejects unsafe payloads and duplicate IDs without storing them', () => {
    const file = path(); const queue = new OfflineQueue(file);
    expect(() => queue.enqueue({ ...event(a), prompt: 'secret' }, 1)).toThrow();
    expect(() => readFileSync(file)).toThrow();
    queue.enqueue(event(a), 1);
    expect(() => queue.enqueue(event(a.toUpperCase()), 2)).toThrow('duplicate_event_id');
    expect(() => queue.enqueue(event(a, 'bob'), 2)).toThrow('duplicate_event_id');
    expect(readFileSync(file, 'utf8')).not.toContain('secret');
    expect(queue.deleteHeld('alice', 'team', a)).toBe(false);
    expect(queue.reject('alice', 'team', a)).toBe(true);
    expect(queue.held('alice', 'team')).toEqual([{ id: a, reason: 'rejected' }]);
  });
  it('fails closed on corrupted storage', () => {
    const file = path(); writeFileSync(file, '{bad');
    expect(() => new OfflineQueue(file)).toThrow('Invalid or unreadable offline queue');
    expect(readFileSync(file, 'utf8')).toBe('{bad');
  });
});
