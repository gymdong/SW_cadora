import { contextBridge, ipcRenderer } from 'electron';
import { PROTOCOL_VERSION, unwrapIpcEnvelope } from '@cadora/protocol';
import { z } from 'zod';
import type { CadoraBridge } from '../shared/bridge';

// 샌드박스 preload는 electron 등 일부 모듈만 require할 수 있다.
// 그래서 @cadora/* 같은 워크스페이스 코드는 빌드 때 이 파일 안에 함께 묶인다(electron-vite).
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return unwrapIpcEnvelope(await ipcRenderer.invoke(channel, ...args), z.unknown()) as T;
}
const workspace = <T>(method: string, ...args: unknown[]) => invoke<T>(`workspace:${method}`, ...args);
const browser = <T>(method: string, ...args: unknown[]) => invoke<T>(`browser:${method}`, ...args);

const bridge: CadoraBridge = {
  workspace: {
    list: () => workspace('list'), create: (input) => workspace('create', input),
    update: (id, patch) => workspace('update', id, patch), remove: (id) => workspace('remove', id),
    activate: (id) => workspace('activate', id), setState: (id, state) => workspace('setState', id, state),
  },
  browser: {
    openTab: (id, url, opts) => browser('openTab', id, url, opts), closeTab: (id, tab) => browser('closeTab', id, tab),
    listTabs: (id) => browser('listTabs', id), showView: (id, tab, bounds) => browser('showView', id, tab, bounds),
    openDownloadFolder: (id) => browser('openDownloadFolder', id), openExternal: (id, url) => browser('openExternal', id, url),
  },
  on: (event, cb) => {
    if (event !== 'download:done' && event !== 'browser:error' && event !== 'browser:tabsChanged') throw new Error('지원하지 않는 이벤트입니다.');
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => cb(payload as never);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
  platform: process.platform,
  protocolVersion: PROTOCOL_VERSION,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
};

contextBridge.exposeInMainWorld('cadora', bridge);
