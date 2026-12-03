import { randomUUID } from 'node:crypto';
import { ackSchema, serverErrorSchema, type TeamEvent } from '@cadora/protocol';
import { OfflineQueue } from './OfflineQueue';

type Publish = { t: 'event.publish'; rid: string; event: TeamEvent };
type Flight = { rid: string; eventId: string };

/** Created only after authentication and team subscription have succeeded.
 * The caller must discard it on logout, account change, disconnect or loss of authorization. */
export class QueuePublisher {
  private active = true;
  private readonly flights = new Map<string, Flight>();
  private readonly stopped = new Set<string>();
  private readonly teams: Set<string>;

  constructor(
    private readonly queue: OfflineQueue,
    private readonly accountId: string,
    subscribedTeamIds: readonly string[],
    private readonly trustedTime: () => number | null,
    private readonly send: (message: Publish) => void,
  ) {
    if (!accountId || subscribedTeamIds.some(id => !id)) throw new Error('invalid session');
    this.teams = new Set(subscribedTeamIds);
  }

  /** One outstanding event per team; retries require a fresh session after a failure. */
  pump(teamId: string): void {
    if (!this.active || !this.teams.has(teamId) || this.flights.has(teamId) || this.stopped.has(teamId)) return;
    this.queue.resumePermission(this.accountId, teamId);
    const event = this.queue.next(this.accountId, teamId, this.trustedTime());
    if (!event) return;
    const flight = { rid: randomUUID(), eventId: event.id };
    this.flights.set(teamId, flight);
    try {
      this.send({ t: 'event.publish', rid: flight.rid, event });
    } catch {
      this.flights.delete(teamId);
      this.stopped.add(teamId);
    }
  }

  /** Accept only a validated ACK for the exact outstanding request on this session. */
  receive(message: unknown): void {
    if (!this.active) return;
    const ack = ackSchema.safeParse(message);
    if (ack.success) {
      const found = [...this.flights].find(([, flight]) => flight.rid === ack.data.rid && flight.eventId.toLowerCase() === ack.data.eventId.toLowerCase());
      if (!found) return;
      const [teamId, flight] = found;
      if (!this.queue.acknowledge(this.accountId, teamId, flight.eventId)) {
        this.stopped.add(teamId);
        this.flights.delete(teamId);
        return;
      }
      this.flights.delete(teamId);
      this.pump(teamId);
      return;
    }
    const error = serverErrorSchema.safeParse(message);
    if (!error.success) return;
    if (error.data.code === 'forbidden' && error.data.workspaceId) {
      this.revoke(error.data.workspaceId);
      return;
    }
    if (!error.data.rid) return;
    const found = [...this.flights].find(([, flight]) => flight.rid === error.data.rid);
    if (!found) return;
    const [teamId, flight] = found;
    this.flights.delete(teamId);
    this.stopped.add(teamId);
    if (error.data.code === 'forbidden') this.queue.suspendPermission(this.accountId, teamId);
    if (['event_id_conflict', 'privacy_violation'].includes(error.data.code)) {
      this.queue.reject(this.accountId, teamId, flight.eventId);
    }
  }

  revoke(teamId: string): void {
    if (!this.active || !this.teams.has(teamId)) return;
    this.flights.delete(teamId);
    this.stopped.add(teamId);
    this.queue.suspendPermission(this.accountId, teamId);
  }

  /** Called only after snapshot.ready has completed for this authenticated team. */
  activateTeam(teamId: string): void {
    if (!this.active || !teamId) return;
    this.teams.add(teamId);
    this.stopped.delete(teamId);
    this.pump(teamId);
  }

  close(): void {
    this.active = false;
    this.flights.clear();
  }
}
