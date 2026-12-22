import { z } from 'zod';
import { seqSchema } from './common';
import { agentRunInfoSchema, alertSchema, configSnapshotSchema, memberSchema } from './domain';

export const snapshotSchema = z.strictObject({
  workspaceId: z.string().min(1), snapshotSeq: seqSchema, stateRevision: z.string().regex(/^(0|[1-9][0-9]*)$/),
  config: configSnapshotSchema.nullable(), members: z.array(memberSchema), activeRuns: z.array(agentRunInfoSchema.refine((run) => run.runStatus === 'running')),
  alerts: z.array(alertSchema), generatedAt: z.iso.datetime({ offset: true }),
});
export type SyncSnapshot = z.infer<typeof snapshotSchema>;
