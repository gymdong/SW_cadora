import { z } from 'zod';
import { seqSchema } from './common';
import { teamEventSchema } from './events';
import { alertSchema } from './domain';

const id = z.string().min(1);
const rid = z.string().min(1);
const revision = z.string().regex(/^(0|[1-9][0-9]*)$/);
const teamCursor = z.strictObject({ id, afterSeq: seqSchema });
export const helloSchema = z.strictObject({
  t: z.literal('hello'), rid,
  client: z.strictObject({ app: z.literal('desktop'), version: id, os: id }),
  workspaces: z.array(teamCursor).max(50).refine((items) => new Set(items.map((item) => item.id)).size === items.length),
});
export const helloOkSchema = z.strictObject({
  t: z.literal('hello.ok'), rid, serverTime: z.iso.datetime({ offset: true }),
  subscriptions: z.array(z.strictObject({ workspaceId: id, status: z.enum(['subscribed', 'recovery_required', 'forbidden', 'not_found']) })),
});
export const publishSchema = z.strictObject({ t: z.literal('event.publish'), rid, event: teamEventSchema });
export const presenceUpdateSchema = z.strictObject({ t: z.literal('presence.update'), rid, workspaceId: id, state: z.enum(['active', 'background', 'sleep', 'elsewhere', 'offline']) });
export const pingSchema = z.strictObject({ t: z.literal('ping'), rid });
export const ackSchema = z.strictObject({ t: z.literal('ack'), rid, eventId: z.uuidv4(), seq: seqSchema });
export const snapshotSubscribeSchema = z.strictObject({ t: z.literal('snapshot.subscribe'), rid, workspaceId: id });
export const snapshotSubscribedSchema = z.strictObject({ t: z.literal('snapshot.subscribed'), rid, workspaceId: id, snapshotToken: id });
export const snapshotApplySchema = z.strictObject({ t: z.literal('snapshot.apply'), rid, workspaceId: id, snapshotToken: id, snapshotSeq: seqSchema, stateRevision: revision });
export const snapshotReadySchema = z.strictObject({ t: z.literal('snapshot.ready'), rid, workspaceId: id, snapshotSeq: seqSchema, stateRevision: revision });
export const stateChangedSchema = z.strictObject({ t: z.literal('state.changed'), workspaceId: id, stateRevision: revision, resources: z.array(z.enum(['config', 'members', 'alerts'])) });
export const serverEventSchema = z.strictObject({ t: z.literal('event'), seq: seqSchema, stateRevision: revision, event: teamEventSchema });
export const serverErrorSchema = z.strictObject({ t: z.literal('error'), rid: rid.optional(), workspaceId: id.optional(), code: id, message: z.string() });
export const memberUpdatedSchema = z.strictObject({ t: z.literal('member.updated'), workspaceId: id, userId: id });
export const configUpdatedSchema = z.union([
  z.strictObject({ t: z.literal('config.updated'), workspaceId: id, version: z.number().int().nonnegative() }),
  z.strictObject({ t: z.literal('config.updated'), workspaceId: id, version: z.number().int().nonnegative(), authorId: id, summary: z.string() }),
]);
export const presenceSchema = z.strictObject({ t: z.literal('presence'), workspaceId: id, userId: id, state: z.enum(['active', 'background', 'sleep', 'elsewhere', 'offline']) });
export const alertMessageSchema = z.strictObject({ t: z.literal('alert'), alert: alertSchema });
export const alertCausedSchema = z.strictObject({ t: z.literal('alert.caused'), alertId: id, recipientId: id, type: z.enum(['db', 'dep', 'env', 'sim']) });
export const pongSchema = z.strictObject({ t: z.literal('pong'), rid: rid.optional() });
export const clientWsMessageSchema = z.union([helloSchema, publishSchema, presenceUpdateSchema, pingSchema, snapshotSubscribeSchema, snapshotApplySchema]);
export const serverWsMessageSchema = z.union([helloOkSchema, ackSchema, snapshotSubscribedSchema, snapshotReadySchema, stateChangedSchema, serverEventSchema, serverErrorSchema, memberUpdatedSchema, configUpdatedSchema, presenceSchema, alertMessageSchema, alertCausedSchema, pongSchema]);
