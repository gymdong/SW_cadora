import { expect, it, vi } from 'vitest';
import { createInviteHandlers, registerInviteAcceptance } from './invite-handlers';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamRequestError } from './client';
import { unwrapIpcEnvelope } from '@cadora/protocol';
import { z } from 'zod';

it('rejects untrusted senders before opening a dialog or accepting an invite', async () => {
  const chooseFolder = vi.fn(); const accept = vi.fn();
  const store = { findTeam: vi.fn(), linkTeam: vi.fn() };
  const handlers = createInviteHandlers({ trusted: (sender: string) => { if (sender !== 'app') throw new Error('untrusted'); }, chooseFolder, accept, store });
  await expect(handlers.chooseFolder('other')).rejects.toThrow('untrusted');
  await expect(handlers.acceptInvite('other', 'code', '/private')).rejects.toThrow('untrusted');
  expect(chooseFolder).not.toHaveBeenCalled();
  expect(accept).not.toHaveBeenCalled();
  expect(store.findTeam).not.toHaveBeenCalled();
  chooseFolder.mockResolvedValue(null);
  await expect(handlers.chooseFolder('app')).resolves.toBeNull();
});

it('registers acceptance with the injected store and refreshes only after linking', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cadora-ipc-invite-'));
  try {
    const workspace = { id: 'remote', name: 'Team', type: 'DEV_TEAM' as const, configVersion: 0, discordUrl: null };
    const local = { id: 'local' } as import('@cadora/protocol').LocalWorkspace;
    const store = { findTeam: vi.fn().mockResolvedValue(undefined), linkTeam: vi.fn().mockResolvedValue(local) };
    const accept = vi.fn().mockResolvedValue(workspace); const onLinked = vi.fn().mockResolvedValue(undefined);
    let listener!: (event: string, code: string, path: string) => Promise<import('@cadora/protocol').IpcEnvelope<import('@cadora/protocol').LocalWorkspace>>;
    const trusted = (event: string) => { if (event !== 'app') throw new Error('untrusted'); };
    registerInviteAcceptance<string>((channel, fn) => { expect(channel).toBe('team:acceptInvite'); listener = fn; }, trusted, { accept, store }, onLinked);
    await expect(listener('other', 'code', dir)).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(accept).not.toHaveBeenCalled(); expect(onLinked).not.toHaveBeenCalled();
    accept.mockRejectedValueOnce(new TeamRequestError(410, '초대가 만료되었거나 회수되었습니다.'));
    const expired = await listener('app', 'code', dir);
    expect(() => unwrapIpcEnvelope(expired, z.unknown())).toThrowError();
    expect(expired).toMatchObject({ ok: false, error: { code: 'invite_expired' } });
    store.linkTeam.mockRejectedValueOnce(new Error('private disk path'));
    await expect(listener('app', 'code', dir)).resolves.toEqual({ ok: false, error: { code: 'internal_error', message: '초대를 연결하지 못했습니다. 다시 시도하세요.' } });
    await expect(listener('app', 'code', dir)).resolves.toEqual({ ok: true, value: local });
    expect(accept).toHaveBeenCalledWith('code');
    expect(store.linkTeam).toHaveBeenCalledWith({ remoteId: 'remote', name: 'Team', type: 'DEV_TEAM', localPath: dir });
    expect(onLinked).toHaveBeenCalledWith(local);
    expect(unwrapIpcEnvelope(await listener('app', 'code', dir), z.unknown())).toBe(local);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('fails closed when the workspace integration is unavailable', async () => {
  let listener!: (event: string, code: string, path: string) => Promise<import('@cadora/protocol').IpcEnvelope<import('@cadora/protocol').LocalWorkspace>>;
  registerInviteAcceptance<string>((_channel, fn) => { listener = fn; }, () => {}, null, vi.fn());
  await expect(listener('app', 'code', '/private')).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
});
