import { contextBridge, ipcRenderer } from 'electron';
import { ipcEnvelopeSchema, PROTOCOL_VERSION } from '@cadora/protocol';
import type { CadoraAPI } from '@cadora/protocol';
import type { CadoraBridge } from '../shared/bridge';

// 샌드박스 preload는 electron 등 일부 모듈만 require할 수 있다.
// 그래서 @cadora/* 같은 워크스페이스 코드는 빌드 때 이 파일 안에 함께 묶인다(electron-vite).
function unwrap(value: unknown): unknown {
  const parsed = ipcEnvelopeSchema.safeParse(value);
  if (!parsed.success) throw { code: 'internal_error', message: 'Invalid IPC response' };
  if (!parsed.data.ok) throw parsed.data.error;
  return parsed.data.value;
}

const on: CadoraAPI['on'] = (event, cb) => {
  if (event !== 'terminal:data' && event !== 'terminal:error') throw new Error('Event unavailable');
  const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => cb(payload as never);
  ipcRenderer.on(event, listener);
  return () => ipcRenderer.removeListener(event, listener);
};

const bridge: CadoraBridge = {
  platform: process.platform,
  protocolVersion: PROTOCOL_VERSION,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  terminal: {
    async open(target) {
      const result = unwrap(await ipcRenderer.invoke('cadora:terminal:open', target));
      if (!result || typeof result !== 'object' || typeof (result as { termId?: unknown }).termId !== 'string') throw { code: 'internal_error', message: 'Invalid IPC response' };
      return { termId: (result as { termId: string }).termId };
    },
    write: (termId, data) => { ipcRenderer.send('cadora:terminal:write', termId, data); },
    resize: (termId, cols, rows) => { ipcRenderer.send('cadora:terminal:resize', termId, cols, rows); },
    async close(termId) { unwrap(await ipcRenderer.invoke('cadora:terminal:close', termId)); },
  },
  on,
};

contextBridge.exposeInMainWorld('cadora', bridge);
