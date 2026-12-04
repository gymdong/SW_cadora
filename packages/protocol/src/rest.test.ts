import { describe, expect, it } from 'vitest';
import { inviteRequestSchema, workspaceCreateSchema, workspacePatchSchema } from './index';

describe('REST 요청 계약', () => {
  it('팀 이름을 정리하고 비어 있거나 알 수 없는 유형을 거부한다', () => {
    expect(workspaceCreateSchema.parse({ name: '  팀  ', type: 'DEV_TEAM' }).name).toBe('팀');
    expect(workspaceCreateSchema.safeParse({ name: ' ', type: 'DEV_TEAM' }).success).toBe(false);
    expect(workspaceCreateSchema.safeParse({ name: '팀', type: 'PERSONAL' }).success).toBe(false);
    expect(workspacePatchSchema.safeParse({}).success).toBe(false);
    expect(workspacePatchSchema.safeParse({ discordUrl: 'https://discord.gg/abc' }).success).toBe(true);
    expect(workspacePatchSchema.safeParse({ discordUrl: 'javascript:alert(1)' }).success).toBe(false);
  });
  it('초대를 통한 팀장 역할 발급과 잘못된 만료시간을 거부한다', () => {
    expect(inviteRequestSchema.safeParse({ role: 'MEMBER', expiresInHours: 72 }).success).toBe(true);
    expect(inviteRequestSchema.safeParse({ role: 'LEADER', expiresInHours: 72 }).success).toBe(false);
    expect(inviteRequestSchema.safeParse({ role: 'VIEWER', expiresInHours: 0 }).success).toBe(false);
    expect(inviteRequestSchema.safeParse({ role: 'VIEWER', expiresInHours: 720 }).success).toBe(true);
    expect(inviteRequestSchema.safeParse({ role: 'VIEWER', expiresInHours: 721 }).success).toBe(false);
  });
});
