import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import { TerminalController, type TerminalStream } from './terminal-controller';
import type { TerminalTarget } from './terminal-input';

type SenderEvent = IpcMainEvent | IpcMainInvokeEvent;

/** Only registered application main frames can use this boundary. */
export function registerTerminalIpc(ipc: IpcMain, openStream: (owner: string, target: TerminalTarget) => Promise<TerminalStream>) {
  const owners = new Map<number, WebContents>();
  const controller = new TerminalController(openStream, (owner, event) => {
    const contents = owners.get(Number(owner));
    const { type, ...payload } = event;
    if (contents && !contents.isDestroyed()) contents.send(type, payload);
  });
  const ownerOf = (event: SenderEvent): string | null => {
    const contents = owners.get(event.sender.id);
    return contents === event.sender && !contents.isDestroyed() && event.senderFrame === contents.mainFrame ? String(contents.id) : null;
  };
  const error = (code: string, message: string) => ({ ok: false as const, error: { code, message } });
  const failure = (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : '';
    if (message === 'Invalid terminal target' || message === 'Invalid terminal ID') return error('invalid_request', 'Invalid terminal request');
    if (message === 'Terminal not found' || message === 'Terminal unavailable') return error('not_found', 'Terminal unavailable');
    return error('internal_error', 'Terminal operation failed');
  };
  ipc.handle('cadora:terminal:open', async (event, input: unknown) => {
    const owner = ownerOf(event);
    if (!owner) return error('forbidden', 'Terminal access denied');
    try { return { ok: true as const, value: await controller.open(owner, input) }; }
    catch (cause) { return failure(cause); }
  });
  ipc.handle('cadora:terminal:close', async (event, id: unknown) => {
    const owner = ownerOf(event);
    if (!owner) return error('forbidden', 'Terminal access denied');
    try { await controller.close(owner, id); return { ok: true as const, value: undefined }; }
    catch (cause) { return failure(cause); }
  });
  ipc.on('cadora:terminal:write', (event, id: string, data: unknown) => {
    const owner = ownerOf(event); if (owner) controller.write(owner, id, data);
  });
  ipc.on('cadora:terminal:resize', (event, id: string, cols: unknown, rows: unknown) => {
    const owner = ownerOf(event); if (owner) controller.resize(owner, id, cols, rows);
  });
  return {
    add(contents: WebContents) {
      owners.set(contents.id, contents);
      contents.once('destroyed', () => {
        owners.delete(contents.id);
        void controller.closeOwner(String(contents.id)).catch(() => {});
      });
    },
  };
}
