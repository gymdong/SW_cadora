import { describe, expect, it } from 'vitest';
import { snapshotSchema } from './index';

describe('복구 스냅샷 계약', () => {
  it('서버 기준점과 현재 팀 상태를 검증한다', () => {
    const snapshot = { workspaceId: 'ws', snapshotSeq: '1201', stateRevision: '45', config: null, members: [], activeRuns: [], alerts: [], generatedAt: '2026-11-25T09:00:00Z' };
    expect(snapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshotSchema.safeParse({ ...snapshot, snapshotSeq: 1201 }).success).toBe(false);
    expect(snapshotSchema.safeParse({ ...snapshot, stateRevision: '-1' }).success).toBe(false);
    expect(snapshotSchema.safeParse({ ...snapshot, accessToken: 'private' }).success).toBe(false);
  });
});
