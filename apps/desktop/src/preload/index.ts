import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { PROTOCOL_VERSION } from '@cadora/protocol';
import type { CadoraBridge, CadoraEventName } from '../shared/bridge';
import { splitForIpc } from '../shared/ipc-chunks';
import { ipcErrorMessage } from '../shared/ipc-error';

// main은 터미널 입력을 메시지 하나에 65,536자까지만 받는다(ipc.ts). 긴 붙여넣기는 나눠 보낸다(IPC가 순서를 지킨다).
const TERMINAL_WRITE_CHUNK = 32768;

// 샌드박스 preload는 electron 등 일부 모듈만 require할 수 있다.
// 그래서 @cadora/* 같은 워크스페이스 코드는 빌드 때 이 파일 안에 함께 묶인다(electron-vite).
// 화면에는 아래 함수만 연다. ipcRenderer 자체나 임의 채널은 열지 않는다.

const EVENTS: readonly CadoraEventName[] = [
  'workspace:changed',
  'browser:tabs',
  'download:done',
  'terminal:data',
  'terminal:list',
  'agent:status',
  'file:changed',
  'team:authChanged',
  'browser:shortcut',
  'team:live',
  'team:alert',
  'team:openActivity',
];

const call = <T>(channel: string, ...args: unknown[]) =>
  ipcRenderer.invoke(`cadora:${channel}`, ...args).catch((err: unknown) => {
    // "Error invoking remote method 'x': AuthError: 메시지" → "메시지"
    const msg = err instanceof Error ? ipcErrorMessage(err.message) : String(err);
    throw new Error(msg);
  }) as Promise<T>;

const bridge: CadoraBridge = {
  platform: process.platform,
  protocolVersion: PROTOCOL_VERSION,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  runtime: { info: () => call('runtime:info') },
  workspace: {
    list: () => call('workspace:list'),
    create: (input) => call('workspace:create', input),
    rename: (id, name) => call('workspace:rename', id, name),
    remove: (id) => call('workspace:remove', id),
    activate: (id) => call('workspace:activate', id),
    setState: (id, state) => call('workspace:setState', id, state),
    setEnv: (id, name, value) => call('workspace:setEnv', id, name, value),
    removeEnv: (id, name) => call('workspace:removeEnv', id, name),
    openFolder: (id) => call('workspace:openFolder', id),
    pickFolder: () => call('workspace:pickFolder'),
    linkTeam: (id, link) => call('workspace:linkTeam', id, link),
    setTeamProgress: (id, patch) => call('workspace:setTeamProgress', id, patch),
  },
  browser: {
    openTab: (wsId, url) => call('browser:openTab', wsId, url),
    closeTab: (wsId, tabId) => call('browser:closeTab', wsId, tabId),
    selectTab: (wsId, tabId) => call('browser:selectTab', wsId, tabId),
    listTabs: (wsId) => call('browser:listTabs', wsId),
    navigate: (wsId, tabId, action) => call('browser:navigate', wsId, tabId, action),
    showView: (wsId, bounds) => ipcRenderer.send('cadora:browser:showView', wsId, bounds),
    clearSession: (wsId) => call('browser:clearSession', wsId),
    openDownloadFolder: (wsId) => call('browser:openDownloadFolder', wsId),
    recentDownloads: (wsId) => call('browser:recentDownloads', wsId),
    openExternal: (wsId, url) => call('browser:openExternal', wsId, url),
    zoom: (wsId, tabId, dir) => call('browser:zoom', wsId, tabId, dir),
  },
  apps: {
    open: (app, wsId) => call('apps:open', app, wsId),
    openDownloadPage: (app) => call('apps:openDownloadPage', app),
  },
  terminal: {
    open: (wsId) => call('terminal:open', wsId),
    list: (wsId) => call('terminal:list', wsId),
    write: (termId, data) => {
      for (const part of splitForIpc(data, TERMINAL_WRITE_CHUNK)) ipcRenderer.send('cadora:terminal:write', termId, part);
    },
    resize: (termId, cols, rows) => ipcRenderer.send('cadora:terminal:resize', termId, cols, rows),
    setSize: (cols, rows) => call('terminal:setSize', cols, rows),
    close: (termId) => call('terminal:close', termId),
    backlog: (termId) => call('terminal:backlog', termId),
  },
  agents: {
    start: (wsId, input) => call('agents:start', wsId, input),
    stop: (runId) => call('agents:stop', runId),
    list: (wsId) => call('agents:list', wsId),
    view: (runId) => call('agents:view', runId),
  },
  files: {
    recent: (wsId) => call('files:recent', wsId),
  },
  team: {
    login: () => call('team:login'),
    cancelLogin: () => call('team:cancelLogin'),
    openVerification: () => call('team:openVerification'),
    me: () => call('team:me'),
    logout: () => call('team:logout'),
    completeSignup: (displayName) => call('team:completeSignup', displayName),
    setGithubClientId: (clientId) => call('team:setGithubClientId', clientId),
    teams: () => call('team:teams'),
    createTeam: (name, type, config) => call('team:createTeam', name, type, config ?? null),
    members: (teamId) => call('team:members', teamId),
    invites: (teamId) => call('team:invites', teamId),
    createInvite: (teamId, role, expiresInHours) => call('team:createInvite', teamId, role, expiresInHours),
    revokeInvite: (inviteId) => call('team:revokeInvite', inviteId),
    previewInvite: (codeOrLink) => call('team:previewInvite', codeOrLink),
    acceptInvite: (codeOrLink) => call('team:acceptInvite', codeOrLink),
    leaveTeam: (teamId) => call('team:leaveTeam', teamId),
    removeMember: (teamId, userId) => call('team:removeMember', teamId, userId),
    deleteTeam: (teamId) => call('team:deleteTeam', teamId),
    teamInfo: (teamId) => call('team:teamInfo', teamId),
    config: (teamId) => call('team:config', teamId),
    saveConfig: (teamId, baseVersion, config, summary) => call('team:saveConfig', teamId, baseVersion, config, summary),
    reportSync: (teamId, appliedVersion, onboarding) => call('team:reportSync', teamId, appliedVersion, onboarding),
    cloneRepo: (teamId, parentDir) => call('team:cloneRepo', teamId, parentDir),
    cancelClone: () => call('team:cancelClone'),
    writeAiRules: (wsId, version, overwrite) => call('team:writeAiRules', wsId, version, overwrite),
    live: () => call('team:live'),
    alertAction: (alertId, action) => call('team:alertAction', alertId, action),
    alertNotifyAgent: (alertId) => call('team:alertNotifyAgent', alertId),
    alertNoticePreview: (alertId) => call('team:alertNoticePreview', alertId),
    alertFeedback: (alertId, useful) => call('team:alertFeedback', alertId, useful),
    alertEvidence: (alertId) => call('team:alertEvidence', alertId),
    setShareTaskTitle: (teamId, share) => call('team:setShareTaskTitle', teamId, share),
  },
  calendar: {
    list: () => call('calendar:list'),
    add: (input) => call('calendar:add', input),
    update: (id, patch) => call('calendar:update', id, patch),
    remove: (id) => call('calendar:remove', id),
  },
  on: (event, cb) => {
    if (!EVENTS.includes(event)) throw new Error('알 수 없는 이벤트예요.');
    const channel = `cadora:event:${event}`;
    const listener = (_e: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  },
};

contextBridge.exposeInMainWorld('cadora', bridge);
