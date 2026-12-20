import { memberSchema, roleSchema, sharedConfigSchema, viewerConfigSchema, workspaceCreateSchema, workspaceDetailSchema, workspaceSchema } from '@cadora/protocol';
import type { Role, SharedConfig, WorkspaceType } from '@cadora/protocol';
import type { TeamAuth } from './auth';

export class TeamRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const segment = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value)) throw new Error('식별자를 확인하세요.');
  return encodeURIComponent(value);
};

export class TeamClient {
  constructor(private auth: TeamAuth) {}
  private async call(path: string, method = 'GET', body?: object): Promise<unknown> {
    const response = await this.auth.authorized(path, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    if (!response.ok) {
      const messages: Record<number, string> = { 400: '입력값을 확인하세요.', 401: '로그인이 필요합니다.', 403: '권한이 없습니다.', 404: '항목을 찾을 수 없습니다.', 409: '요청이 현재 상태와 충돌합니다.', 410: '초대가 만료되었거나 회수되었습니다.' };
      throw new TeamRequestError(response.status, messages[response.status] ?? '팀 서버 요청에 실패했습니다.');
    }
    return response.status === 204 ? undefined : response.json();
  }
  async createRemoteWorkspace(input: { name: string; type: WorkspaceType }) {
    const value = workspaceCreateSchema.omit({ config: true }).parse(input);
    return workspaceSchema.parse(await this.call('/workspaces', 'POST', value));
  }
  async listRemoteWorkspaces() {
    const value = await this.call('/workspaces');
    if (!Array.isArray(value)) throw new Error('팀 목록을 확인할 수 없습니다.');
    return value.map((item) => workspaceDetailSchema.parse(item));
  }
  async listMembers(ws: string) {
    const value = await this.call(`/workspaces/${segment(ws)}/members`);
    if (!Array.isArray(value)) throw new Error('멤버 목록을 확인할 수 없습니다.');
    return value.map((item) => memberSchema.parse(item));
  }
  async getConfig(ws: string) {
    const value = await this.call(`/workspaces/${segment(ws)}/config`) as { version?: unknown; config?: unknown };
    if (!Number.isSafeInteger(value.version) || (value.version as number) < 1) throw new Error('설정 버전을 확인할 수 없습니다.');
    const shared = sharedConfigSchema.safeParse(value.config);
    return { version: value.version as number, config: shared.success ? shared.data : viewerConfigSchema.parse(value.config) };
  }
  async putConfig(ws: string, baseVersion: number, config: SharedConfig, summary: string) {
    if (!Number.isSafeInteger(baseVersion) || baseVersion < 0 || typeof summary !== 'string' || summary.length > 1000) throw new Error('설정 입력값을 확인하세요.');
    const value = await this.call(`/workspaces/${segment(ws)}/config`, 'PUT', { baseVersion, config: sharedConfigSchema.parse(config), summary }) as { version?: unknown };
    if (!Number.isSafeInteger(value.version) || (value.version as number) < 1) throw new Error('설정 버전을 확인할 수 없습니다.');
    return { version: value.version as number };
  }
  async updateMemberRole(ws: string, user: string, role: Role): Promise<void> {
    await this.call(`/workspaces/${segment(ws)}/members/${segment(user)}`, 'PATCH', { role: roleSchema.parse(role) });
  }
  async removeMember(ws: string, user: string): Promise<void> { await this.call(`/workspaces/${segment(ws)}/members/${segment(user)}`, 'DELETE'); }
  async listInvites(ws: string): Promise<{ id: string; role: Role; expiresAt: string }[]> {
    const value = await this.call(`/workspaces/${segment(ws)}/invites`);
    if (!Array.isArray(value)) throw new Error('초대 목록을 확인할 수 없습니다.');
    return value.map((item: { id: string; role: Role; expiresAt: string }) => ({ id: segment(item.id), role: roleSchema.parse(item.role), expiresAt: String(item.expiresAt) }));
  }
  async revokeInvite(id: string): Promise<void> { await this.call(`/invites/${segment(id)}`, 'DELETE'); }
  async invite(ws: string, role: Role): Promise<{ url: string; expiresAt: string }> {
    if (role !== 'MEMBER' && role !== 'VIEWER') throw new Error('초대 역할을 확인하세요.');
    const value = await this.call(`/workspaces/${segment(ws)}/invites`, 'POST', { role, expiresInHours: 24 }) as { url?: unknown; expiresAt?: unknown };
    if (typeof value.url !== 'string' || !/^cadora:\/\/invite\/[a-zA-Z0-9_-]+$/.test(value.url) || typeof value.expiresAt !== 'string') throw new Error('초대 응답을 확인할 수 없습니다.');
    return { url: value.url, expiresAt: value.expiresAt };
  }
  async previewInvite(code: string): Promise<{ workspaceName: string; inviterName: string; role: Role; expiresAt: string }> {
    const value = await this.call(`/invites/${segment(code)}`) as Record<string, unknown>;
    if (typeof value.workspaceName !== 'string' || typeof value.inviterName !== 'string' || typeof value.expiresAt !== 'string') throw new Error('초대를 확인할 수 없습니다.');
    return { workspaceName: value.workspaceName, inviterName: value.inviterName, role: roleSchema.parse(value.role), expiresAt: value.expiresAt };
  }
  /** Accepting is idempotent for the same member; local paths never leave this process. */
  async acceptInvite(code: string) {
    const value = await this.call(`/invites/${segment(code)}/accept`, 'POST', {}) as { workspace?: unknown };
    return workspaceSchema.parse(value?.workspace);
  }
  async getPrivacy(ws: string): Promise<{ shareTaskTitle: boolean }> {
    const value = await this.call(`/workspaces/${segment(ws)}/members/me/privacy`) as { shareTaskTitle?: unknown };
    if (typeof value.shareTaskTitle !== 'boolean') throw new Error('설정을 확인할 수 없습니다.');
    return { shareTaskTitle: value.shareTaskTitle };
  }
  async setShareTaskTitle(ws: string, on: boolean): Promise<void> {
    if (typeof on !== 'boolean') throw new Error('설정을 확인하세요.');
    await this.call(`/workspaces/${segment(ws)}/members/me/privacy`, 'PATCH', { shareTaskTitle: on });
  }
}
