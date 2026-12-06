import { expect, it, vi } from 'vitest';
import { createInviteHandlers } from './invite-handlers';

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
