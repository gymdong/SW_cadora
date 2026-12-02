import { describe, expect, it } from 'vitest';
import { memberSchema, roleSchema, workspaceSchema } from './index';

describe('팀 공통 타입', () => {
  it('역할과 팀 상태를 검증한다', () => {
    expect(roleSchema.safeParse('VIEWER').success).toBe(true);
    expect(roleSchema.safeParse('ADMIN').success).toBe(false);
    expect(workspaceSchema.safeParse({ id: 'ws', name: 'team', type: 'DEV_TEAM', configVersion: 0, discordUrl: null }).success).toBe(true);
    expect(workspaceSchema.safeParse({ id: 'ws', name: 'team', type: 'DEV_TEAM', configVersion: -1, discordUrl: null }).success).toBe(false);
    expect(memberSchema.safeParse({ userId: 'u', displayName: 'member', role: 'MEMBER', appliedVersion: 0, onboarding: null, online: false }).success).toBe(true);
  });
});

it('공유 설정에는 비밀값 자체를 넣지 않는다', async () => {
  const { sharedConfigSchema, viewerConfigSchema } = await import('./index');
  const base = { repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [{ name: 'DB_PASSWORD' }], watch: { extraIgnore: [] } };
  expect(sharedConfigSchema.safeParse(base).success).toBe(true);
  expect(sharedConfigSchema.safeParse({ ...base, secrets: [{ name: 'DB_PASSWORD', value: 'private' }] }).success).toBe(false);
  expect(viewerConfigSchema.safeParse({ repo: null, pinnedTabs: [], materials: [], services: [] }).success).toBe(true);
  expect(viewerConfigSchema.safeParse(base).success).toBe(false);
});
