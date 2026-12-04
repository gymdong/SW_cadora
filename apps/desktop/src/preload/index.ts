import { contextBridge, ipcRenderer } from 'electron';
import { PROTOCOL_VERSION, unwrapIpcEnvelope } from '@cadora/protocol';
import { z } from 'zod';
import type { CadoraBridge } from '../shared/bridge';

// 샌드박스 preload는 electron 등 일부 모듈만 require할 수 있다.
// 그래서 @cadora/* 같은 워크스페이스 코드는 빌드 때 이 파일 안에 함께 묶인다(electron-vite).
async function invoke<T>(method: string, ...args: unknown[]): Promise<T> {
  return unwrapIpcEnvelope(await ipcRenderer.invoke(`workspace:${method}`, ...args), z.unknown()) as T;
}

const bridge: CadoraBridge = {
  workspace: {
    list: () => invoke('list'), create: (input) => invoke('create', input),
    update: (id, patch) => invoke('update', id, patch), remove: (id) => invoke('remove', id),
    activate: (id) => invoke('activate', id), setState: (id, state) => invoke('setState', id, state),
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
