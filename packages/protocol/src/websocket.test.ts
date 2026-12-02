import { describe, expect, it } from 'vitest';
import { helloSchema, helloOkSchema, snapshotApplySchema, stateChangedSchema } from './index';

describe('WebSocket 구독과 복구 계약', () => {
  it('팀별 커서를 검증하고 중복 팀을 거부한다', () => {
    const hello = { t: 'hello', rid: 'r1', client: { app: 'desktop', version: '0.1.0', os: 'win32' }, workspaces: [{ id: 'ws', afterSeq: '0' }] };
    expect(helloSchema.safeParse(hello).success).toBe(true);
    expect(helloSchema.safeParse({ ...hello, workspaces: [...hello.workspaces, ...hello.workspaces] }).success).toBe(false);
    expect(helloSchema.safeParse({ ...hello, workspaces: Array.from({ length: 51 }, (_, i) => ({ id: `ws${i}`, afterSeq: '0' })) }).success).toBe(false);
    expect(helloSchema.safeParse({ ...hello, workspaces: [{ id: 'ws', afterSeq: '01' }] }).success).toBe(false);
  });
  it('팀별 구독 결과 및 스냅샷 복구 기준점을 확인한다', () => {
    expect(helloOkSchema.safeParse({ t: 'hello.ok', rid: 'r1', serverTime: '2026-11-23T05:10:00Z', subscriptions: [{ workspaceId: 'ws', status: 'recovery_required' }] }).success).toBe(true);
    expect(snapshotApplySchema.safeParse({ t: 'snapshot.apply', rid: 's1', workspaceId: 'ws', snapshotToken: 'secret', snapshotSeq: '1', stateRevision: '2' }).success).toBe(true);
    expect(stateChangedSchema.safeParse({ t: 'state.changed', workspaceId: 'ws', stateRevision: '2', resources: ['config', 'alerts'] }).success).toBe(true);
    expect(stateChangedSchema.safeParse({ t: 'state.changed', workspaceId: 'ws', stateRevision: '2', resources: ['unknown'] }).success).toBe(false);
  });
});

it('설정 알림의 VIEWER 및 일반 멤버 공개 범위를 구분한다', async () => {
  const { configUpdatedSchema } = await import('./index');
  expect(configUpdatedSchema.safeParse({ t: 'config.updated', workspaceId: 'ws', version: 1 }).success).toBe(true);
  expect(configUpdatedSchema.safeParse({ t: 'config.updated', workspaceId: 'ws', version: 1, authorId: 'u', summary: 'update' }).success).toBe(true);
  expect(configUpdatedSchema.safeParse({ t: 'config.updated', workspaceId: 'ws', version: 1, summary: 'private' }).success).toBe(false);
});
