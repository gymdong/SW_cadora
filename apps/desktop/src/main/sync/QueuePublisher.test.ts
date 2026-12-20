import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { OfflineQueue } from './OfflineQueue';
import { QueuePublisher } from './QueuePublisher';

const dirs: string[] = [];
const ids = ['6c1e4f7a-2b0d-4d8e-9a51-0f3b2c7d9e10', '6c1e4f7a-2b0d-4d8e-9a51-0f3b2c7d9e11'];
function setup(upper = false) {
  const dir = mkdtempSync(join(tmpdir(), 'cadora-publisher-')); dirs.push(dir);
  const file = join(dir, 'queue.json');
  const queue = new OfflineQueue(file);
  for (const id of ids) queue.enqueue({ id: upper ? id.toUpperCase() : id, v: 1, type: 'agent_activity', workspaceId: 'team', userId: 'alice', at: '2026-01-01T00:00:00Z', agentRunId: '8f9a0c2e-1234-4123-8123-123456789abc', activity: 'turn_end' }, 100);
  return { queue, file };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('correlates ACKs to a session and sends the next event only after an exact ACK', () => {
  const { queue } = setup();
  const sent: { rid: string; event: { id: string } }[] = [];
  const publisher = new QueuePublisher(queue, 'alice', ['team'], () => 101, message => sent.push(message));
  publisher.pump('other'); publisher.pump('team'); publisher.pump('team');
  expect(sent.map(item => item.event.id)).toEqual([ids[0]]);
  publisher.receive({ t: 'ack', rid: sent[0].rid, eventId: ids[1], seq: '1' });
  publisher.receive({ t: 'ack', rid: 'wrong', eventId: ids[0], seq: '1' });
  expect(sent).toHaveLength(1);
  publisher.receive({ t: 'ack', rid: sent[0].rid, eventId: ids[0], seq: '1' });
  expect(sent.map(item => item.event.id)).toEqual(ids);
});

it('accepts a normalized UUID while preserving the queued identity', () => {
  const { queue } = setup(true);
  const sent: { rid: string }[] = [];
  const publisher = new QueuePublisher(queue, 'alice', ['team'], () => 101, message => sent.push(message));
  publisher.pump('team');
  publisher.receive({ t: 'ack', rid: sent[0].rid, eventId: ids[0], seq: '1' });
  expect(sent).toHaveLength(2);
  expect(queue.next('alice', 'team', 102)?.id).toBe(ids[1].toUpperCase());
});

it('retains the same event through disconnect and restart and ignores old-session ACKs', () => {
  const { queue, file } = setup();
  const first: { rid: string; event: { id: string } }[] = [];
  const old = new QueuePublisher(queue, 'alice', ['team'], () => 101, message => first.push(message));
  old.pump('team'); old.close();
  old.receive({ t: 'ack', rid: first[0].rid, eventId: ids[0], seq: '1' });
  const second: { rid: string; event: { id: string } }[] = [];
  const resumed = new QueuePublisher(new OfflineQueue(file), 'alice', ['team'], () => 102, message => second.push(message));
  resumed.pump('team');
  resumed.receive({ t: 'ack', rid: first[0].rid, eventId: ids[0], seq: '1' });
  expect(second.map(item => item.event.id)).toEqual([ids[0]]);
  resumed.receive({ t: 'ack', rid: second[0].rid, eventId: ids[0], seq: '1' });
  expect(second.map(item => item.event.id)).toEqual(ids);
});

it('does not send another account, unsubscribed team, expired event, or uncertain event', () => {
  const { queue } = setup(); const sent: unknown[] = [];
  new QueuePublisher(queue, 'bob', ['team'], () => 101, message => sent.push(message)).pump('team');
  new QueuePublisher(queue, 'alice', [], () => 101, message => sent.push(message)).pump('team');
  new QueuePublisher(queue, 'alice', ['team'], () => null, message => sent.push(message)).pump('team');
  expect(sent).toEqual([]);
  expect(queue.held('alice', 'team')[0].reason).toBe('clock_uncertain');
});

it('stops on send failure and holds authorization loss until a new session', () => {
  const { queue } = setup(); let attempts = 0;
  const failed = new QueuePublisher(queue, 'alice', ['team'], () => 101, () => { attempts++; throw new Error('disconnected'); });
  failed.pump('team'); failed.pump('team'); expect(attempts).toBe(1);
  const sent: { rid: string }[] = [];
  const next = new QueuePublisher(queue, 'alice', ['team'], () => 102, message => sent.push(message));
  next.pump('team');
  next.receive({ t: 'error', rid: sent[0].rid, code: 'forbidden', message: 'denied' });
  next.pump('team');
  expect(sent).toHaveLength(1);
  expect(queue.held('alice', 'team')).toEqual([{ id: ids[0], reason: 'permission' }]);
  const resumed: { event: { id: string } }[] = [];
  new QueuePublisher(queue, 'alice', ['team'], () => 103, message => resumed.push(message)).pump('team');
  expect(resumed.map(item => item.event.id)).toEqual([ids[0]]);
});

it('stops a team on an unsolicited authorization loss and ignores late ACKs', () => {
  const { queue } = setup(); const sent: { rid: string }[] = [];
  const publisher = new QueuePublisher(queue, 'alice', ['team'], () => 101, message => sent.push(message));
  publisher.pump('team');
  publisher.receive({ t: 'error', code: 'forbidden', message: 'denied', workspaceId: 'team' });
  publisher.receive({ t: 'ack', rid: sent[0].rid, eventId: ids[0], seq: '1' });
  publisher.pump('team');
  expect(sent).toHaveLength(1);
  expect(queue.held('alice', 'team')).toEqual([{ id: ids[0], reason: 'permission' }]);
});

it('keeps permanent content rejection held in a later session', () => {
  const { queue } = setup(); const sent: { rid: string }[] = [];
  const publisher = new QueuePublisher(queue, 'alice', ['team'], () => 101, message => sent.push(message));
  publisher.pump('team');
  publisher.receive({ t: 'error', rid: sent[0].rid, code: 'event_id_conflict', message: 'conflict' });
  const later: unknown[] = [];
  new QueuePublisher(queue, 'alice', ['team'], () => 102, message => later.push(message)).pump('team');
  expect(later).toEqual([]);
  expect(queue.held('alice', 'team')).toEqual([{ id: ids[0], reason: 'rejected' }]);
});

it('rechecks expiry after permission is restored on a later process', () => {
  const { queue, file } = setup();
  const publisher = new QueuePublisher(queue, 'alice', ['team'], () => 101, () => {});
  publisher.revoke('team');
  const reopened = new OfflineQueue(file); const sent: unknown[] = [];
  new QueuePublisher(reopened, 'alice', ['team'], () => 100 + 30 * 86400000 + 1, message => sent.push(message)).pump('team');
  expect(sent).toEqual([]);
  expect(reopened.held('alice', 'team')).toEqual([{ id: ids[0], reason: 'expired' }]);
});
