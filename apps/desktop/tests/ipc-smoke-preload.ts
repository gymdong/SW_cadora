import { contextBridge, ipcRenderer } from 'electron';
import { unwrapIpcEnvelope, workspaceSchema } from '@cadora/protocol';

contextBridge.exposeInMainWorld('verifyIpc', {
  success: async () => unwrapIpcEnvelope(await ipcRenderer.invoke('cadora:ipc-smoke', 'success'), workspaceSchema),
  failure: async () => unwrapIpcEnvelope(await ipcRenderer.invoke('cadora:ipc-smoke', 'failure'), workspaceSchema),
});
