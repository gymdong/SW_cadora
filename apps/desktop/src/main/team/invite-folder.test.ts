import { expect, it, vi } from 'vitest';
import { chooseInviteFolder } from './invite-folder';

it('returns one selected folder and treats cancellation separately from invalid results', async () => {
  const open = vi.fn().mockResolvedValueOnce({ canceled: true, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: ['/local/team'] }).mockResolvedValueOnce({ canceled: false, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: ['one', 'two'] });
  await expect(chooseInviteFolder(open)).resolves.toBeNull();
  await expect(chooseInviteFolder(open)).resolves.toBe('/local/team');
  await expect(chooseInviteFolder(open)).rejects.toThrow();
  await expect(chooseInviteFolder(open)).rejects.toThrow();
});
