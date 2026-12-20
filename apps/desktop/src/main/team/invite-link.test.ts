import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { LocalWorkspace } from '@cadora/protocol';
import { acceptAndLinkInvite } from './invite-link';

it('validates the folder before acceptance and retries local linking after a write failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cadora-invite-'));
  try {
    const file = join(dir, 'file'); await writeFile(file, '');
    const remote = { id: 'remote', name: 'Team', type: 'DEV_TEAM' as const, configVersion: 0, discordUrl: null };
    const local = { id: 'local' } as LocalWorkspace;
    const accept = vi.fn().mockResolvedValue(remote);
    const store = { findTeam: vi.fn().mockResolvedValue(undefined), linkTeam: vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(local) };
    await expect(acceptAndLinkInvite('code', 'relative', accept, store)).rejects.toThrow('invalid_path');
    await expect(acceptAndLinkInvite('code', file, accept, store)).rejects.toThrow('invalid_path');
    expect(accept).not.toHaveBeenCalled();
    await expect(acceptAndLinkInvite('code', dir, accept, store)).rejects.toThrow('disk');
    await expect(acceptAndLinkInvite('code', dir, accept, store)).resolves.toBe(local);
    expect(store.linkTeam).toHaveBeenLastCalledWith({ remoteId: 'remote', name: 'Team', type: 'DEV_TEAM', localPath: dir });
    store.findTeam.mockResolvedValue(local);
    await expect(acceptAndLinkInvite('code', dir, accept, store)).resolves.toBe(local);
    expect(store.linkTeam).toHaveBeenCalledTimes(2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
