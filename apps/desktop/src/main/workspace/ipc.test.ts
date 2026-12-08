import { beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceStore } from './store';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, fn) } }));
import { registerWorkspaceIpc } from './ipc';

beforeEach(() => { handlers.clear(); });
it('checks the sender and returns sanitized validation and storage errors', async () => {
  const frame = {}; const sender = { mainFrame: frame }; const window = { webContents: sender };
  const store = { create: vi.fn().mockRejectedValueOnce(new Error('private path')), activate: vi.fn().mockRejectedValue(new Error('not_found')), setState: vi.fn().mockRejectedValue(new Error('active_workspace')) };
  registerWorkspaceIpc(store as unknown as WorkspaceStore, () => window as never);
  const create = handlers.get('workspace:create')!;
  expect(await create({ sender: {}, senderFrame: frame }, {})).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await create({ sender, senderFrame: {} }, {})).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await create({ sender, senderFrame: frame }, {})).toEqual({ ok: false, error: { code: 'internal_error', message: '워크스페이스 저장소에 접근하지 못했습니다.' } });
  expect(await handlers.get('workspace:activate')!({ sender, senderFrame: frame }, 'x')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  expect(await handlers.get('workspace:setState')!({ sender, senderFrame: frame }, 'x', 'sleep')).toMatchObject({ ok: false, error: { code: 'active_workspace' } });
});
