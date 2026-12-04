import { describe, expect, it, vi } from 'vitest';
import { TeamClient } from './client';
import type { TeamAuth } from './auth';

const response = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });
describe('team server IPC client', () => {
  it('creates a server team and limits invite payloads to the contract', async () => {
    const authorized = vi.fn().mockResolvedValueOnce(response({ id: 'team', name: 'Team', type: 'DEV_TEAM', configVersion: 0, discordUrl: null }, 201)).mockResolvedValueOnce(response({ id: 'invite', code: 'abc', url: 'cadora://invite/abc', expiresAt: 'later' }, 201));
    const team = new TeamClient({ authorized } as unknown as TeamAuth);
    await expect(team.createRemoteWorkspace({ name: 'Team', type: 'DEV_TEAM' })).resolves.toMatchObject({ id: 'team' });
    await expect(team.invite('team', 'MEMBER')).resolves.toEqual({ url: 'cadora://invite/abc', expiresAt: 'later' });
    expect(JSON.parse(authorized.mock.calls[0][1].body)).toEqual({ name: 'Team', type: 'DEV_TEAM' });
    expect(JSON.parse(authorized.mock.calls[1][1].body)).toEqual({ role: 'MEMBER', expiresInHours: 24 });
    await expect(team.invite('team', 'LEADER')).rejects.toThrow();
    await expect(team.listMembers('../other')).rejects.toThrow();
    expect(authorized).toHaveBeenCalledTimes(2);
  });
  it('rejects extra team data and malformed invite or member input before network access', async () => {
    const authorized = vi.fn();
    const team = new TeamClient({ authorized } as unknown as TeamAuth);
    await expect(team.createRemoteWorkspace({ name: 'Team', type: 'DEV_TEAM', config: { localPath: '/private' } } as never)).rejects.toThrow();
    await expect(team.previewInvite('../private')).rejects.toThrow();
    await expect(team.updateMemberRole('team', 'member', 'OWNER' as never)).rejects.toThrow();
    await expect(team.setShareTaskTitle('team', 'yes' as never)).rejects.toThrow();
    expect(authorized).not.toHaveBeenCalled();
  });
  it('maps expired invites and denied access without exposing server response contents', async () => {
    const authorized = vi.fn().mockResolvedValueOnce(response({ error: { message: 'secret' } }, 410)).mockResolvedValueOnce(response({}, 403));
    const team = new TeamClient({ authorized } as unknown as TeamAuth);
    await expect(team.previewInvite('code')).rejects.toThrow('초대가 만료');
    await expect(team.listMembers('team')).rejects.toThrow('권한이 없습니다');
  });
});
