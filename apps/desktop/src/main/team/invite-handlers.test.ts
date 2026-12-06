import { expect, it, vi } from 'vitest';
import { createInviteHandlers, registerInviteAcceptance } from './invite-handlers';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
    let listener!: (event: string, code: string, path: string) => Promise<import('@cadora/protocol').LocalWorkspace>;
    registerInviteAcceptance<string>((channel, fn) => { expect(channel).toBe('team:acceptInvite'); listener = fn; }, {
      trusted: event => { if (event !== 'app') throw new Error('untrusted'); }, chooseFolder: vi.fn(), accept, store,
    }, onLinked);
    await expect(listener('other', 'code', dir)).rejects.toThrow('untrusted');
    expect(accept).not.toHaveBeenCalled(); expect(onLinked).not.toHaveBeenCalled();
    await expect(listener('app', 'code', dir)).resolves.toBe(local);
    expect(accept).toHaveBeenCalledWith('code');
    expect(store.linkTeam).toHaveBeenCalledWith({ remoteId: 'remote', name: 'Team', type: 'DEV_TEAM', localPath: dir });
    expect(onLinked).toHaveBeenCalledWith(local);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
