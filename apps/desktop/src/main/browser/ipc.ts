import { ipcMain, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { BrowserManager } from './manager';

const id = z.string().uuid();
const url = z.string().max(8192);
const rect = z.strictObject({ x: z.number().int(), y: z.number().int(), width: z.number().int(), height: z.number().int() });
export function registerBrowserIpc(manager: BrowserManager, getWindow: () => BrowserWindow | undefined): void {
  const methods = {
    openTab: (ws: unknown, address: unknown, options: unknown) => manager.openTab(id.parse(ws), url.parse(address), z.strictObject({ pinned: z.boolean().optional() }).optional().parse(options)),
    closeTab: (ws: unknown, tab: unknown) => manager.closeTab(id.parse(ws), id.parse(tab)),
    listTabs: (ws: unknown) => manager.listTabs(id.parse(ws)),
    showView: (ws: unknown, tab: unknown, bounds: unknown) => manager.showView(id.parse(ws), id.parse(tab), rect.parse(bounds)),
    openDownloadFolder: (ws: unknown) => manager.openDownloadFolder(id.parse(ws)),
    openExternal: (ws: unknown, address: unknown) => manager.openExternal(id.parse(ws), url.parse(address)),
  };
  for (const [method, operation] of Object.entries(methods)) ipcMain.handle(`browser:${method}`, async (event, ...args: unknown[]) => {
    if (event.sender !== getWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) return { ok: false, error: { code: 'forbidden', message: '허용되지 않은 요청입니다.' } };
    try { return { ok: true, value: await (operation as (...args: unknown[]) => Promise<unknown>)(...args) }; }
    catch (error) {
      const code = error instanceof z.ZodError || (error instanceof Error && error.message === 'invalid_input') ? 'invalid_input' : error instanceof Error && error.message === 'not_found' ? 'not_found' : 'internal_error';
      return { ok: false, error: { code, message: code === 'invalid_input' ? '입력값을 확인해 주세요.' : code === 'not_found' ? '대상을 찾을 수 없습니다.' : '브라우저 요청을 처리하지 못했습니다.' } };
    }
  });
}
