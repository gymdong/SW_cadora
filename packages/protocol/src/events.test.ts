import { describe, expect, it } from 'vitest';
import { teamEventSchema } from './index';

const base = { id: '6c1e4f7a-2b0d-4d8e-9a51-0f3b2c7d9e10', v: 1, workspaceId: 'ws1', userId: 'u1', at: '2026-11-23T05:10:00Z' };
const runId = '1f9a0c2e-1234-4123-8123-123456789abc';
describe('팀 이벤트 계약', () => {
  it('네 가지 이벤트를 검증한다', () => {
    const cases = [
      { ...base, type: 'agent_run', agentRunId: runId, tool: 'claude-code', taskTitle: null, branch: 'feature/a', status: 'running', observe: 'hooks' },
      { ...base, type: 'agent_status', agentRunId: runId, status: 'done', source: 'hook' },
      { ...base, type: 'agent_activity', agentRunId: runId, activity: 'turn_end' },
      { ...base, type: 'file_change', agentRunId: null, tool: null, taskTitle: null, branch: 'a', relativePath: 'src/a.ts', changeType: 'modified', category: 'code', source: 'watcher' },
    ];
    for (const input of cases) expect(teamEventSchema.safeParse(input).success).toBe(true);
  });
  it('원문 필드와 절대경로·상위경로·잘못된 UUID를 거부한다', () => {
    const event = { ...base, type: 'file_change', agentRunId: null, tool: null, taskTitle: null, branch: 'a', relativePath: 'src/a.ts', changeType: 'modified', category: 'code', source: 'watcher' };
    for (const input of [{ ...event, prompt: 'private' }, { ...event, relativePath: '../secret' }, { ...event, relativePath: 'C:/a' }, { ...event, relativePath: '.env' }, { ...event, id: 'bad' }]) {
      expect(teamEventSchema.safeParse(input).success).toBe(false);
    }
  });
});
