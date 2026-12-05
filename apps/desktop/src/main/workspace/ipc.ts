import { ipcMain, type BrowserWindow } from 'electron';
import { ZodError } from 'zod';
import { WorkspaceStore } from './store';

export function registerWorkspaceIpc(store: WorkspaceStore, getWindow: () => BrowserWindow | undefined, onChange: () => Promise<void> = async () => {}): void {
  const methods = {
    list: () => store.list(), create: (input: unknown) => store.create(input),
    update: (id: unknown, patch: unknown) => store.update(id, patch), remove: (id: unknown) => store.remove(id),
    activate: (id: unknown) => store.activate(id), setState: (id: unknown, state: unknown) => store.setState(id, state),
  };
  for (const [method, operation] of Object.entries(methods)) {
    ipcMain.handle(`workspace:${method}`, async (event, ...args: unknown[]) => {
      if (event.sender !== getWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) return { ok: false, error: { code: 'forbidden', message: '허용되지 않은 요청입니다.' } };
      try { const value = await (operation as (...args: unknown[]) => Promise<unknown>)(...args); if (method !== 'list') await onChange(); return { ok: true, value }; }
      catch (error) {
        const code = error instanceof ZodError ? 'invalid_input' : error instanceof Error && error.message === 'not_found' ? 'not_found' : error instanceof Error && error.message === 'active_workspace' ? 'active_workspace' : 'internal_error';
        return { ok: false, error: { code, message: code === 'invalid_input' ? '입력값을 확인해 주세요.' : code === 'not_found' ? '워크스페이스를 찾을 수 없습니다.' : code === 'active_workspace' ? '먼저 다른 워크스페이스로 전환해 주세요.' : '워크스페이스 저장소에 접근하지 못했습니다.' } };
      }
    });
  }
}
