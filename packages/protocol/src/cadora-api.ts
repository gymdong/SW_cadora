import type { Member, Role, SharedConfig, ViewerConfig, WorkspaceType } from './domain';
import type { TeamEvent } from './events';

export type Tool = 'claude-code' | 'codex' | 'other';
export type AgentStatus = 'working' | 'waiting' | 'idle' | 'done' | 'unknown';
export type RunStatus = 'running' | 'stopped' | 'exited' | 'error';
export interface LocalWorkspaceSettings {
  localPath: string; partition: string; downloadDir: string;
  privateTabs: { id: string; title: string; url: string }[];
  env: { name: string; secretRef?: string; value?: string }[];
  scripts?: SharedConfig['scripts'];
  aiScope: { tabs: boolean; files: boolean; terminal: boolean };
}
export interface LocalWorkspace {
  id: string; kind: 'personal' | 'team'; remoteId?: string; name: string; type: WorkspaceType;
  state: 'active' | 'background' | 'sleep'; settings: LocalWorkspaceSettings; appliedConfigVersion?: number;
}
export interface LocalAgentRunInfo {
  id: string; workspaceId: string; userId: string | null; tool: Tool; taskTitle: string | null; branch: string;
  runStatus: RunStatus; agentStatus: AgentStatus; observe: 'hooks' | 'herdr' | 'process'; lastActivityAt: string | null;
}
export interface ProcessInfo { id: string; workspaceId: string; scriptId: string; status: RunStatus; exitCode: number | null }
export interface TabInfo { id: string; title: string; url: string; pinned: boolean }
export interface Rect { x: number; y: number; width: number; height: number }
export interface Alert {
  id: string; workspaceId: string; recipientId: string; key: string; type: 'db' | 'dep' | 'env' | 'sim';
  severity: 'high' | 'medium' | 'info'; title: string; fromUserId: string; file?: string; branch?: string;
  myRunId?: string; otherRunId?: string; rule: string; evidence: string[];
  actions: ('notify' | 'evidence' | 'restart' | 'peek' | 'dismiss')[];
  status: 'new' | 'dismissed' | 'notified' | 'handled'; createdAt: string;
}
export interface Me { id: string; displayName: string; avatarUrl: string | null; workspaces: { id: string; name: string; role: Role }[] }
export interface CadoraEvents {
  'workspace:changed': LocalWorkspace;
  'team:inviteReceived': { code: string };
  'team:authChanged': { status: 'pending' | 'authenticated' | 'expired' | 'denied' | 'logged_out' };
  'download:done': { wsId: string; fileName: string; savedTo: string };
  'browser:tabsChanged': { wsId: string };
  'browser:error': { wsId: string; operation: 'save_tabs' | 'download' };
  'process:state': ProcessInfo;
  'agent:status': { runId: string; status: AgentStatus; last?: string };
  'file:changed': { wsId: string; relativePath: string; category: string; branch: string };
  'terminal:data': { termId: string; data: string };
  'terminal:error': { termId: string; operation: 'write' | 'resize'; code: string; message: string };
  'team:event': TeamEvent;
  'team:presence': { wsId: string; userId: string; state: string };
  'config:pending': { wsId: string; version: number; changes: { id: string; path: string; requiresApproval: boolean }[] };
  'alert:new': Alert;
  'sync:status': { online: boolean; queued: number };
}
export interface CadoraAPI {
  workspace: {
    list(): Promise<LocalWorkspace[]>;
    create(input: { name: string; type: WorkspaceType; settings: LocalWorkspaceSettings }): Promise<LocalWorkspace>;
    update(id: string, patch: { name?: string; settings?: Partial<LocalWorkspaceSettings> }): Promise<LocalWorkspace>;
    remove(id: string): Promise<void>; activate(id: string): Promise<void>; setState(id: string, state: 'background' | 'sleep'): Promise<void>;
  };
  browser: {
    openTab(wsId: string, url: string, opts?: { pinned?: boolean }): Promise<TabInfo>;
    closeTab(wsId: string, tabId: string): Promise<void>;
    listTabs(wsId: string): Promise<{ shared: TabInfo[]; private: TabInfo[] }>;
    showView(wsId: string, tabId: string, bounds: Rect): Promise<void>;
    openDownloadFolder(wsId: string): Promise<void>; openExternal(wsId: string, url: string): Promise<void>;
  };
  scripts: { start(wsId: string, scriptId: string): Promise<ProcessInfo>; stop(wsId: string, scriptId: string): Promise<void>; list(wsId: string): Promise<ProcessInfo[]> };
  agents: {
    start(wsId: string, input: { tool: Tool; taskTitle: string; branch?: string; newWorktree?: boolean }): Promise<LocalAgentRunInfo>;
    stop(runId: string): Promise<void>; list(wsId: string): Promise<LocalAgentRunInfo[]>; suggestBranch(taskTitle: string): Promise<string>;
  };
  terminal: {
    open(target: { runId: string } | { wsId: string; shell?: 'powershell' | 'cmd' }): Promise<{ termId: string }>;
    write(termId: string, data: string): void; resize(termId: string, cols: number, rows: number): void; close(termId: string): Promise<void>;
  };
  team: {
    login(): Promise<{ userCode: string; verificationUri: string }>; me(): Promise<Me | null>; logout(): Promise<void>;
    getPrivacy(wsId: string): Promise<{ shareTaskTitle: boolean }>;
    listMembers(wsId: string): Promise<Member[]>; updateMemberRole(wsId: string, userId: string, role: Role): Promise<void>; removeMember(wsId: string, userId: string): Promise<void>;
    listInvites(wsId: string): Promise<{ id: string; role: Role; expiresAt: string }[]>; revokeInvite(inviteId: string): Promise<void>;
    createWorkspace(input: { name: string; type: WorkspaceType; fromLocalId?: string }): Promise<LocalWorkspace>;
    invite(wsId: string, role: Role): Promise<{ url: string; expiresAt: string }>;
    previewInvite(code: string): Promise<{ workspaceName: string; inviterName: string; role: Role; expiresAt: string }>;
    acceptInvite(code: string, localPath: string): Promise<LocalWorkspace>;
    getConfig(wsId: string): Promise<{ version: number; config: SharedConfig | ViewerConfig }>;
    putConfig(wsId: string, baseVersion: number, config: SharedConfig, summary: string): Promise<{ version: number }>;
    applyPending(wsId: string, approve: string[]): Promise<void>; setShareTaskTitle(wsId: string, on: boolean): Promise<void>;
  };
  alerts: {
    list(wsId: string): Promise<Alert[]>; evidence(alertId: string): Promise<TeamEvent[]>;
    act(alertId: string, action: 'dismiss' | 'handled'): Promise<void>;
    notifyAgent(alertId: string, runId: string): Promise<{ delivered: boolean }>;
    feedback(alertId: string, useful: boolean): Promise<void>;
  };
  on<E extends keyof CadoraEvents>(event: E, cb: (payload: CadoraEvents[E]) => void): () => void;
}
