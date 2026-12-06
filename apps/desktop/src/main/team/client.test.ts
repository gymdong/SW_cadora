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
  it('accepts an invite without sending local data and rejects malformed responses', async () => {
    const workspace = { id: 'team', name: 'Team', type: 'DEV_TEAM', configVersion: 0, discordUrl: null };
    const authorized = vi.fn().mockResolvedValueOnce(response({ workspace, config: null })).mockResolvedValueOnce(response({ workspace: {} })).mockResolvedValueOnce(response({}, 410));
    const team = new TeamClient({ authorized } as unknown as TeamAuth);
    await expect(team.acceptInvite('code')).resolves.toEqual(workspace);
    expect(authorized.mock.calls[0]).toEqual(['/invites/code/accept', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }]);
    await expect(team.acceptInvite('code')).rejects.toThrow();
    await expect(team.acceptInvite('code')).rejects.toThrow('초대가 만료');
    await expect(team.acceptInvite('../bad')).rejects.toThrow();
    expect(authorized).toHaveBeenCalledTimes(3);
  });
  it('validates shared and viewer snapshots and sends versioned updates', async () => {
    const config = { repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } };
    const viewer = { repo: null, pinnedTabs: [], materials: [], services: [] };
    const authorized = vi.fn().mockResolvedValueOnce(response({ version: 2, config, authorId: 'a', createdAt: 'now' })).mockResolvedValueOnce(response({ version: 2, config: viewer })).mockResolvedValueOnce(response({ version: 3 })).mockResolvedValueOnce(response({}, 409));
    const team = new TeamClient({ authorized } as unknown as TeamAuth);
    await expect(team.getConfig('team')).resolves.toEqual({ version: 2, config });
    await expect(team.getConfig('team')).resolves.toEqual({ version: 2, config: viewer });
    await expect(team.putConfig('team', 2, config, 'update')).resolves.toEqual({ version: 3 });
    expect(JSON.parse(authorized.mock.calls[2][1].body)).toEqual({ baseVersion: 2, config, summary: 'update' });
    await expect(team.putConfig('team', 2, config, 'stale')).rejects.toThrow('현재 상태와 충돌');
    await expect(team.putConfig('team', -1, config, '')).rejects.toThrow();
    await expect(team.putConfig('team', 2, { ...config, secrets: [{ name: 'token', value: 'private' }] } as never, '')).rejects.toThrow();
    expect(authorized).toHaveBeenCalledTimes(4);
  });
});
