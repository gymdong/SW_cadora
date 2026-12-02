import { z } from 'zod';
import { classify } from '@cadora/core';

const id = z.string().min(1);
const uuid = z.uuidv4();
const tool = z.enum(['claude-code', 'codex', 'other']);
const base = {
  id: uuid,
  v: z.literal(1),
  workspaceId: id,
  userId: id,
  at: z.iso.datetime({ offset: true }),
};
const agentRun = z.strictObject({
  ...base, type: z.literal('agent_run'), agentRunId: uuid, tool, taskTitle: z.string().nullable(),
  branch: z.string(), status: z.enum(['running', 'stopped', 'exited', 'error']),
  observe: z.enum(['hooks', 'herdr', 'process']),
});
const agentStatus = z.strictObject({
  ...base, type: z.literal('agent_status'), agentRunId: uuid,
  status: z.enum(['working', 'waiting', 'idle', 'done', 'unknown']), source: z.enum(['herdr', 'hook', 'process']),
});
const agentActivity = z.strictObject({
  ...base, type: z.literal('agent_activity'), agentRunId: uuid, activity: z.enum(['user_input', 'tool_use', 'turn_end']),
});
const relativePath = z.string().min(1).refine((path) => !('excluded' in classify(path)));
const fileChange = z.strictObject({
  ...base, type: z.literal('file_change'), agentRunId: uuid.nullable(), tool: tool.nullable(), taskTitle: z.string().nullable(),
  branch: z.string(), relativePath, changeType: z.enum(['added', 'modified', 'deleted']),
  category: z.enum(['db-schema', 'dependency', 'infra', 'test', 'api', 'ui', 'docs', 'code']),
  source: z.enum(['hook:PostToolUse', 'watcher', 'git']),
});
export const teamEventSchema = z.discriminatedUnion('type', [agentRun, agentStatus, agentActivity, fileChange]).refine((event) => {
  if (event.type !== 'file_change') return true;
  const result = classify(event.relativePath);
  return 'cat' in result && result.cat === event.category;
});
export type TeamEvent = z.infer<typeof teamEventSchema>;
