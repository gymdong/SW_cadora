/**
 * 팀(서버의 "팀 워크스페이스")·멤버·초대(API.md §1.3·§1.5·§7.2). 로그인한 계정으로 팀 서버를 부른다(AuthService.api).
 *
 * - 화면에는 응답을 zod로 검사한 값만 넘긴다. 팀 이름·표시 이름은 다른 사람이 정한 글이라 화면에서는 글자로만 그린다.
 * - 오류는 서버 원문(message) 대신 code별로 정한 안내를 쓴다(서버가 준 문장을 화면에 그대로 넣지 않는다).
 * - 초대 코드는 팀에 들어오는 열쇠다. 로그·오류 메시지·파일에 남기지 않고, 만든 팀장 화면에만 돌려준다.
 * - 초대 코드·링크(cadora://invite/<코드>)와 서버 id는 정해진 글자만 받는다. 서버 주소의 경로에 넣기 전에 검사한다.
 * - electron을 import하지 않는다. 단위 테스트는 가짜 api를 넣는다.
 */
import { z } from 'zod';
import { AuthError, type ApiMethod, type ApiReply } from './auth';
import type { InviteRole, Role, TeamInviteCreated, TeamInvitePreview, TeamMembers, TeamPendingInvite, TeamSummary, TeamType } from '../shared/bridge';

export const TEAM_TYPES = ['DEV_TEAM', 'ASSIGNMENT', 'CONTEST', 'CUSTOM'] as const satisfies readonly TeamType[];
export const INVITE_ROLES = ['MEMBER', 'VIEWER'] as const satisfies readonly InviteRole[];
/** 초대 유효 시간 상한(서버와 같다, §1.5). */
export const INVITE_HOURS_MAX = 720;
/** 팀 이름 상한(서버와 같다: 앞뒤 공백을 뺀 코드 포인트 수). */
export const TEAM_NAME_MAX = 100;
/** 서버가 만드는 id(CUID: 소문자·숫자). 주소 경로에 그대로 넣으므로 이 글자만 받는다. */
export const SERVER_ID = /^[a-z0-9]{1,64}$/;
/** 초대 코드: 서버가 32바이트 난수를 base64url(패딩 없음)로 만든다(43자). 길이는 여유를 두되 글자 종류는 정확히 지킨다. */
const INVITE_CODE = /^[A-Za-z0-9_-]{32,128}$/;
const INVITE_LINK = /^cadora:\/\/invite\/([^?#]*)$/i;
/** 붙여 넣은 글의 상한. 코드·링크보다 충분히 길다. */
export const INVITE_INPUT_MAX = 300;

/** 붙여 넣은 초대 코드나 링크에서 코드만 꺼낸다. 형식이 다르면 null(경로 문자 `/`·`.`·공백은 통과하지 않는다). */
export function parseInviteCode(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > INVITE_INPUT_MAX) return null;
  let s = raw.trim();
  const link = INVITE_LINK.exec(s);
  if (link) s = link[1] ?? '';
  return INVITE_CODE.test(s) ? s : null;
}

const hasControl = (s: string) =>
  Array.from(s).some((c) => {
    const n = c.codePointAt(0) ?? 0;
    return n < 32 || n === 127;
  });

/** 팀 이름 검사: 앞뒤 공백을 빼고 1~100자, 제어 문자 없음. 맞으면 다듬은 이름, 아니면 null. */
export function cleanTeamName(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const n = Array.from(s).length;
  return n >= 1 && n <= TEAM_NAME_MAX && !hasControl(s) ? s : null;
}

const clip = (s: string, max: number) => {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') : s;
};

const Id = z.string().regex(SERVER_ID);
const RoleSchema = z.enum(['LEADER', 'MEMBER', 'VIEWER']);
const InviteRoleSchema = z.enum(INVITE_ROLES);
/** 화면에 보일 이름: 너무 긴 값은 자르고, 비었으면 대신 쓸 말을 넣는다. */
const Name = (fallback: string) =>
  z
    .string()
    .max(4000)
    .transform((s) => clip(s.trim(), TEAM_NAME_MAX) || fallback);
const Time = z.string().min(1).max(64);
const TypeSchema = z.string().min(1).max(40);

const DetailSchema = z.object({ id: Id, name: Name('(이름 없는 팀)'), type: TypeSchema, myRole: RoleSchema });
const WorkspaceSchema = z.object({ id: Id, name: Name('(이름 없는 팀)'), type: TypeSchema });
const MemberSchema = z.object({ userId: Id, displayName: Name('(이름 없음)'), role: RoleSchema });
const PendingSchema = z.object({ id: Id, role: InviteRoleSchema, expiresAt: Time });
const InvitationSchema = z.object({ id: Id, code: z.string().regex(INVITE_CODE), expiresAt: Time });
const PreviewSchema = z.object({ workspaceName: Name('(이름 없는 팀)'), inviterName: Name('(이름 없음)'), role: InviteRoleSchema, expiresAt: Time });
const AcceptedSchema = z.object({ workspace: WorkspaceSchema });
const ErrorCodeSchema = z.object({ error: z.object({ code: z.string().regex(/^[a-z_]{1,64}$/) }) });

/** 어떤 일을 하다 난 오류인지. 같은 code라도 안내가 다르다. */
type Doing = 'list' | 'create' | 'team' | 'members' | 'invite-create' | 'invite-list' | 'revoke' | 'invite' | 'leave' | 'remove-member' | 'delete';

const FORBIDDEN: Partial<Record<Doing, string>> = {
  'invite-create': '팀장만 초대를 만들 수 있어요.',
  'invite-list': '팀장만 초대 목록을 볼 수 있어요.',
  revoke: '팀장만 초대를 회수할 수 있어요.',
  'remove-member': '팀장만 팀원을 내보낼 수 있어요.',
  delete: '팀장만 팀을 지울 수 있어요.',
};

/** 서버 오류 응답을 화면 안내로 바꾼다. 서버의 message는 쓰지 않는다. */
export function teamError(r: ApiReply, doing: Doing): AuthError {
  const parsed = ErrorCodeSchema.safeParse(r.data);
  const code = parsed.success ? parsed.data.error.code : r.status === 429 ? 'rate_limited' : `http_${r.status}`;
  const say = (msg: string) => new AuthError(code, msg);
  switch (code) {
    case 'unauthenticated':
      return say('로그인이 만료됐어요. 다시 로그인해 주세요.');
    case 'forbidden':
      return say(FORBIDDEN[doing] ?? '이 팀에서 할 수 없는 일이에요.');
    case 'not_found':
      return say(doing === 'invite' ? '초대 코드를 찾지 못했어요. 코드를 다시 확인해 주세요.' : doing === 'revoke' ? '이미 없어진 초대예요.' : '팀을 찾지 못했어요. 팀이 지워졌거나 팀에서 빠진 것 같아요.');
    case 'invite_expired':
      return say('만료됐거나 회수된 초대예요. 팀장에게 새 초대를 요청하세요.');
    case 'invite_already_used':
      return say('이미 다른 사람이 받은 초대예요. 팀장에게 새 초대를 요청하세요.');
    case 'last_leader':
      return say('팀의 마지막 팀장은 나갈 수 없어요. 팀을 없애려면 "팀 삭제"를 쓰세요.');
    case 'invalid_request':
      return say(doing === 'create' ? '팀 이름(1~100자)과 종류를 확인해 주세요.' : doing === 'invite-create' ? '초대 역할과 유효 시간(1~720시간)을 확인해 주세요.' : '요청 내용이 올바르지 않아요.');
    case 'rate_limited':
      return say('요청이 많아요. 잠시 후 다시 시도해 주세요.');
    default:
      return say(r.status >= 500 ? '팀 서버에 문제가 있어요. 잠시 후 다시 시도해 주세요.' : `팀 서버가 요청을 처리하지 못했어요 (HTTP ${r.status}).`);
  }
}

const invalidResponse = () => new AuthError('invalid_response', '팀 서버 응답 형식이 API 계약(§1.3·§1.5)과 달라요.');
const badInput = (msg: string) => new AuthError('invalid_input', msg);

/** 경로에 넣을 서버 id. 형식이 다르면 보내지 않는다. */
function seg(id: string): string {
  if (!SERVER_ID.test(id)) throw badInput('팀·초대 정보가 올바르지 않아요.');
  return encodeURIComponent(id);
}

/** AuthService 중 TeamService가 쓰는 부분(단위 테스트는 가짜를 넣는다). */
export interface TeamApi {
  api(method: ApiMethod, path: string, body?: unknown): Promise<ApiReply>;
  readonly userId: string | null;
}

export class TeamService {
  /** remote: 팀 서버에 붙어 있는지. 앱 안 임시 서버(로그인만 된다)로는 팀 기능을 부르지 않는다. */
  constructor(
    private readonly auth: TeamApi,
    private readonly remote: () => boolean = () => true,
  ) {}

  /** 팀 서버 API를 부른다. 임시 서버면 보내지 않는다. */
  private send(method: ApiMethod, path: string, body?: unknown): Promise<ApiReply> {
    if (!this.remote()) return Promise.reject(new AuthError('team_unavailable', '팀 기능은 팀 서버에 로그인했을 때만 쓸 수 있어요.'));
    return this.auth.api(method, path, body);
  }

  async list(): Promise<TeamSummary[]> {
    const r = await this.send('GET', '/workspaces');
    if (r.status !== 200) throw teamError(r, 'list');
    const p = z.array(DetailSchema).max(1000).safeParse(r.data);
    if (!p.success) throw invalidResponse();
    return p.data.map((t) => ({ id: t.id, name: t.name, type: t.type, myRole: t.myRole }));
  }

  async create(name: string, type: TeamType): Promise<TeamSummary> {
    const clean = cleanTeamName(name);
    if (!clean) throw badInput('팀 이름은 1~100자로 써 주세요.');
    if (!(TEAM_TYPES as readonly string[]).includes(type)) throw badInput('팀 종류를 골라 주세요.');
    const r = await this.send('POST', '/workspaces', { name: clean, type });
    if (r.status !== 201 && r.status !== 200) throw teamError(r, 'create');
    const p = WorkspaceSchema.safeParse(r.data);
    if (!p.success) throw invalidResponse();
    return { id: p.data.id, name: p.data.name, type: p.data.type, myRole: 'LEADER' };
  }

  async members(teamId: string): Promise<TeamMembers> {
    const r = await this.send('GET', `/workspaces/${seg(teamId)}/members`);
    // 보기 전용(VIEWER)에게는 서버가 팀원 목록을 주지 않는다(§6). 오류가 아니라 안내로 보여 준다.
    if (r.status === 403) return { visible: false, members: [] };
    // 팀이 지워졌거나 내가 팀에서 빠졌으면 서버는 404를 준다. 화면이 목록에서 지울 수 있게 알려 준다.
    if (r.status === 404) return { visible: false, members: [], gone: true };
    if (r.status !== 200) throw teamError(r, 'members');
    const p = z.array(MemberSchema).max(1000).safeParse(r.data);
    if (!p.success) throw invalidResponse();
    const me = this.auth.userId;
    return { visible: true, members: p.data.map((m) => ({ userId: m.userId, displayName: m.displayName, role: m.role as Role, isMe: m.userId === me })) };
  }

  async invites(teamId: string): Promise<TeamPendingInvite[]> {
    const r = await this.send('GET', `/workspaces/${seg(teamId)}/invites`);
    if (r.status !== 200) throw teamError(r, 'invite-list');
    const p = z.array(PendingSchema).max(1000).safeParse(r.data);
    if (!p.success) throw invalidResponse();
    return p.data;
  }

  async createInvite(teamId: string, role: InviteRole, expiresInHours: number): Promise<TeamInviteCreated> {
    if (!(INVITE_ROLES as readonly string[]).includes(role)) throw badInput('초대 역할을 골라 주세요.');
    if (!Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > INVITE_HOURS_MAX) throw badInput('유효 시간은 1~720시간이에요.');
    const r = await this.send('POST', `/workspaces/${seg(teamId)}/invites`, { role, expiresInHours });
    if (r.status !== 201 && r.status !== 200) throw teamError(r, 'invite-create');
    const p = InvitationSchema.safeParse(r.data);
    if (!p.success) throw invalidResponse();
    // 링크는 서버가 준 문자열 대신 검사한 코드로 만든다(§1.5 형식).
    return { id: p.data.id, code: p.data.code, link: `cadora://invite/${p.data.code}`, role, expiresAt: p.data.expiresAt };
  }

  async revokeInvite(inviteId: string): Promise<void> {
    const r = await this.send('DELETE', `/invites/${seg(inviteId)}`);
    if (r.status !== 204 && r.status !== 200) throw teamError(r, 'revoke');
  }

  async preview(codeOrLink: string): Promise<TeamInvitePreview> {
    const code = parseInviteCode(codeOrLink);
    if (!code) throw badInput('초대 코드 형식이 아니에요. 팀장에게 받은 코드나 cadora://invite/… 링크를 그대로 붙여 넣어 주세요.');
    const r = await this.send('GET', `/invites/${encodeURIComponent(code)}`);
    if (r.status !== 200) throw teamError(r, 'invite');
    const p = PreviewSchema.safeParse(r.data);
    if (!p.success) throw invalidResponse();
    return { teamName: p.data.workspaceName, inviterName: p.data.inviterName, role: p.data.role, expiresAt: p.data.expiresAt };
  }

  async accept(codeOrLink: string): Promise<TeamSummary> {
    const code = parseInviteCode(codeOrLink);
    if (!code) throw badInput('초대 코드 형식이 아니에요. 팀장에게 받은 코드나 cadora://invite/… 링크를 그대로 붙여 넣어 주세요.');
    const r = await this.send('POST', `/invites/${encodeURIComponent(code)}/accept`, {});
    if (r.status !== 200) throw teamError(r, 'invite');
    const p = AcceptedSchema.safeParse(r.data);
    if (!p.success) throw invalidResponse();
    // 받은 응답에는 내 역할이 없다. 팀 정보를 다시 물어 역할을 채운다(못 받으면 초대 역할로 둔다).
    const w = p.data.workspace;
    try {
      const d = await this.send('GET', `/workspaces/${seg(w.id)}`);
      const dp = DetailSchema.safeParse(d.data);
      if (d.status === 200 && dp.success) return { id: dp.data.id, name: dp.data.name, type: dp.data.type, myRole: dp.data.myRole };
    } catch {
      /* 아래 기본값으로 */
    }
    return { id: w.id, name: w.name, type: w.type, myRole: 'MEMBER' };
  }

  async leave(teamId: string): Promise<void> {
    const me = this.auth.userId;
    if (!me || !SERVER_ID.test(me)) throw new AuthError('unauthenticated', '로그인이 필요해요.');
    const r = await this.send('DELETE', `/workspaces/${seg(teamId)}/members/${seg(me)}`);
    if (r.status !== 204 && r.status !== 200) throw teamError(r, 'leave');
  }

  async removeMember(teamId: string, userId: string): Promise<void> {
    if (userId === this.auth.userId) return this.leave(teamId);
    const r = await this.send('DELETE', `/workspaces/${seg(teamId)}/members/${seg(userId)}`);
    if (r.status !== 204 && r.status !== 200) throw teamError(r, 'remove-member');
  }

  async remove(teamId: string): Promise<void> {
    const r = await this.send('DELETE', `/workspaces/${seg(teamId)}`);
    if (r.status !== 204 && r.status !== 200) throw teamError(r, 'delete');
  }
}
