import { beforeEach, expect, it, vi } from 'vitest';
import type { BrowserManager } from './manager';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) } }));
import { registerBrowserIpc } from './ipc';

beforeEach(() => handlers.clear());
it('rejects untrusted frames and malformed browser requests', async () => {
  const frame = {}; const sender = { mainFrame: frame }; const manager = { openTab: vi.fn() };
  registerBrowserIpc(manager as unknown as BrowserManager, () => ({ webContents: sender }) as never);
  const open = handlers.get('browser:openTab')!;
  const id = '6a4fc9e0-a61b-4ff1-aa8e-c5e2c80774b1';
  expect(await open({ sender: {}, senderFrame: frame }, id, 'https://example.com')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await open({ sender, senderFrame: {} }, id, 'https://example.com')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await open({ sender, senderFrame: frame }, 'bad', 'https://example.com')).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(await open({ sender, senderFrame: frame }, id, 'https://example.com', { pinned: 'yes' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(manager.openTab).not.toHaveBeenCalled();
});
