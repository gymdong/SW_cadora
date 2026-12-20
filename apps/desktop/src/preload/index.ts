import { contextBridge, ipcRenderer } from 'electron';
import { PROTOCOL_VERSION, unwrapIpcEnvelope } from '@cadora/protocol';
import { z } from 'zod';
import type { CadoraBridge } from '../shared/bridge';

// 샌드박스 preload는 electron 등 일부 모듈만 require할 수 있다.
// 그래서 @cadora/* 같은 워크스페이스 코드는 빌드 때 이 파일 안에 함께 묶인다(electron-vite).
const bridge: CadoraBridge = {
  team: {
    login: () => ipcRenderer.invoke('team:login'),
    me: () => ipcRenderer.invoke('team:me'),
    logout: () => ipcRenderer.invoke('team:logout'),
    createRemoteWorkspace: (input) => ipcRenderer.invoke('team:createRemoteWorkspace', input),
    listRemoteWorkspaces: () => ipcRenderer.invoke('team:listRemoteWorkspaces'),
    listMembers: (ws) => ipcRenderer.invoke('team:listMembers', ws),
    updateMemberRole: (ws, user, role) => ipcRenderer.invoke('team:updateMemberRole', ws, user, role),
    removeMember: (ws, user) => ipcRenderer.invoke('team:removeMember', ws, user),
    listInvites: (ws) => ipcRenderer.invoke('team:listInvites', ws),
    revokeInvite: (id) => ipcRenderer.invoke('team:revokeInvite', id),
    invite: (ws, role) => ipcRenderer.invoke('team:invite', ws, role),
    previewInvite: (code) => ipcRenderer.invoke('team:previewInvite', code),
    acceptInvite: async (code, path) => unwrapIpcEnvelope(await ipcRenderer.invoke('team:acceptInvite', code, path), z.unknown()) as Awaited<ReturnType<CadoraBridge['team']['acceptInvite']>>,
    chooseInviteFolder: () => ipcRenderer.invoke('team:chooseInviteFolder'),
    getConfig: (ws) => ipcRenderer.invoke('team:getConfig', ws),
    putConfig: (ws, version, config, summary) => ipcRenderer.invoke('team:putConfig', ws, version, config, summary),
    getPrivacy: (ws) => ipcRenderer.invoke('team:getPrivacy', ws),
    setShareTaskTitle: (ws, on) => ipcRenderer.invoke('team:setShareTaskTitle', ws, on),
  },
  onAuthChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
    ipcRenderer.on('team:authChanged', listener);
    return () => ipcRenderer.removeListener('team:authChanged', listener);
  },
  onInviteReceived: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, code: string) => callback(code);
    ipcRenderer.on('team:inviteReceived', listener);
    void ipcRenderer.invoke('team:inviteListenerReady');
    return () => ipcRenderer.removeListener('team:inviteReceived', listener);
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
