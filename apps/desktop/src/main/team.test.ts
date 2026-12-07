import { describe, expect, it } from 'vitest';
import type { ApiMethod, ApiReply } from './auth';
import { cleanTeamName, parseInviteCode, TeamService } from './team';

/** 서버가 만드는 초대 코드처럼 43자 base64url */
const CODE = 'Ab3_-xY9Ab3_-xY9Ab3_-xY9Ab3_-xY9Ab3_-xY9Abc';
const ME = 'cme0001';
type Route = (body: unknown) => ApiReply | Promise<ApiReply>;

function fake(routes: Record<string, Route>, opts: { me?: string | null; remote?: boolean } = {}) {
  const calls: Array<{ method: ApiMethod; path: string; body?: unknown }> = [];
  const api = {
    userId: opts.me === undefined ? ME : opts.me,
    async api(method: ApiMethod, path: string, body?: unknown): Promise<ApiReply> {
      calls.push({ method, path, body });
      const r = routes[`${method} ${path}`];
      return r ? r(body) : { status: 404, data: { error: { code: 'not_found', message: 'nope' } } };
    },
  };
  return { team: new TeamService(api, () => opts.remote ?? true), calls };
}
const err = (status: number, code: string, message = 'server text') => ({ status, data: { error: { code, message } } });

describe('초대 코드·팀 이름 검사', () => {
  it('코드나 cadora://invite/ 링크에서 코드만 꺼낸다', () => {
    expect(parseInviteCode(CODE)).toBe(CODE);
    expect(parseInviteCode(`  ${CODE}\n`)).toBe(CODE);
    expect(parseInviteCode(`cadora://invite/${CODE}`)).toBe(CODE);
    expect(parseInviteCode(`CADORA://INVITE/${CODE}`)).toBe(CODE);
  });

  it('경로·주소로 바뀔 수 있는 글자나 다른 형식은 받지 않는다', () => {
    for (const bad of [
      '',
      'short',
      `${CODE}/../workspaces`,
      `../${CODE}`,
      `${CODE}?x=1`,
      `${CODE}#a`,
      `${CODE.slice(0, 20)} ${CODE.slice(20)}`,
      `cadora://invite/${CODE}/accept`,
      `https://example.com/invite/${CODE}`,
      `cadora://invite/`,
      `${CODE}%2F`,
      `코드${CODE}`,
      'A'.repeat(129),
      'A'.repeat(301),
    ]) {
      expect(parseInviteCode(bad), bad).toBeNull();
    }
  });

  it('팀 이름은 앞뒤 공백을 빼고 1~100자(코드 포인트), 제어 문자는 받지 않는다', () => {
    expect(cleanTeamName('  캡스톤 3조 ')).toBe('캡스톤 3조');
    expect(cleanTeamName('😀'.repeat(100))).toBe('😀'.repeat(100));
    expect(cleanTeamName('😀'.repeat(101))).toBeNull();
    expect(cleanTeamName('   ')).toBeNull();
    expect(cleanTeamName('a\nb')).toBeNull();
    expect(cleanTeamName(`a${String.fromCharCode(0)}b`)).toBeNull();
  });
});

describe('팀 목록·만들기', () => {
  it('목록을 검사해서 넘기고, 형식이 다르면(id에 경로 문자 등) 받지 않는다', async () => {
    const ok = fake({ 'GET /workspaces': () => ({ status: 200, data: [{ id: 'cw1', name: ' 팀 ', type: 'DEV_TEAM', configVersion: 0, discordUrl: null, myRole: 'LEADER' }] }) });
    expect(await ok.team.list()).toEqual([{ id: 'cw1', name: '팀', type: 'DEV_TEAM', myRole: 'LEADER', configVersion: 0 }]);
    for (const id of ['../x', 'CW1', 'a/b', '']) {
      const bad = fake({ 'GET /workspaces': () => ({ status: 200, data: [{ id, name: 'x', type: 'DEV_TEAM', myRole: 'MEMBER' }] }) });
      await expect(bad.team.list()).rejects.toMatchObject({ code: 'invalid_response' });
    }
  });

  it('다듬은 이름으로 만들고, 만든 사람은 팀장이다', async () => {
    const t = fake({ 'POST /workspaces': () => ({ status: 201, data: { id: 'cw2', name: '새 팀', type: 'CONTEST', configVersion: 0, discordUrl: null } }) });
    expect(await t.team.create('  새 팀  ', 'CONTEST')).toEqual({ id: 'cw2', name: '새 팀', type: 'CONTEST', myRole: 'LEADER', configVersion: 0 });
    expect(t.calls).toEqual([{ method: 'POST', path: '/workspaces', body: { name: '새 팀', type: 'CONTEST' } }]);
  });

  it('잘못된 이름·종류는 보내지 않는다', async () => {
    const t = fake({});
    await expect(t.team.create('  ', 'DEV_TEAM')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(t.team.create('팀', 'NOPE' as never)).rejects.toMatchObject({ code: 'invalid_input' });
    expect(t.calls).toEqual([]);
  });

  it('앱 안 임시 서버로 로그인했으면 팀 서버 기능을 부르지 않는다', async () => {
    const t = fake({}, { remote: false });
    await expect(t.team.list()).rejects.toMatchObject({ code: 'team_unavailable' });
    expect(t.calls).toEqual([]);
  });
});

describe('팀원', () => {
  it('내 행을 표시하고, 보기 전용(403)은 오류 대신 숨김으로 돌려준다', async () => {
    const t = fake({
      'GET /workspaces/cw1/members': () => ({
        status: 200,
        data: [
          { userId: ME, displayName: '나', role: 'LEADER', appliedVersion: 0, onboarding: null, online: false },
          { userId: 'cu2', displayName: '민수', role: 'MEMBER', appliedVersion: 0, onboarding: null, online: false },
        ],
      }),
      'GET /workspaces/cw2/members': () => err(403, 'forbidden'),
      'GET /workspaces/cw3/members': () => err(404, 'not_found'),
    });
    expect(await t.team.members('cw1')).toEqual({
      visible: true,
      members: [
        { userId: ME, displayName: '나', role: 'LEADER', isMe: true, appliedVersion: 0, onboarding: null },
        { userId: 'cu2', displayName: '민수', role: 'MEMBER', isMe: false, appliedVersion: 0, onboarding: null },
      ],
    });
    expect(await t.team.members('cw2')).toEqual({ visible: false, members: [] });
    // 팀이 지워졌거나 팀에서 빠졌으면(404) 화면이 목록에서 지울 수 있게 알린다.
    expect(await t.team.members('cw3')).toEqual({ visible: false, members: [], gone: true });
  });

  it('서버 id가 아닌 값은 주소에 넣지 않는다', async () => {
    const t = fake({});
    for (const id of ['../me', 'a/b', 'A', '']) await expect(t.team.members(id)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(t.team.removeMember('cw1', '../x')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(t.calls).toEqual([]);
  });

  it('나가기는 내 id로, 팀장 내보내기는 그 사람 id로 보낸다', async () => {
    const t = fake({
      [`DELETE /workspaces/cw1/members/${ME}`]: () => ({ status: 204, data: null }),
      'DELETE /workspaces/cw1/members/cu2': () => ({ status: 204, data: null }),
    });
    await t.team.leave('cw1');
    await t.team.removeMember('cw1', 'cu2');
    await t.team.removeMember('cw1', ME);
    expect(t.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `DELETE /workspaces/cw1/members/${ME}`,
      'DELETE /workspaces/cw1/members/cu2',
      `DELETE /workspaces/cw1/members/${ME}`,
    ]);
  });

  it('마지막 팀장이 나가려 하면 정한 안내를 쓴다(서버 문장은 쓰지 않는다)', async () => {
    const t = fake({ [`DELETE /workspaces/cw1/members/${ME}`]: () => err(409, 'last_leader', '<img src=x onerror=alert(1)>') });
    const e = await t.team.leave('cw1').catch((x: Error & { code: string }) => x);
    expect(e).toMatchObject({ code: 'last_leader' });
    expect((e as Error).message).toContain('마지막 팀장');
    expect((e as Error).message).not.toContain('<img');
  });
});

describe('초대', () => {
  it('초대를 만들면 검사한 코드로 링크를 만든다(서버가 준 url은 쓰지 않는다)', async () => {
    const t = fake({
      'POST /workspaces/cw1/invites': () => ({ status: 201, data: { id: 'ci1', code: CODE, url: 'https://evil.example/', expiresAt: '2026-12-14T00:00:00Z' } }),
    });
    expect(await t.team.createInvite('cw1', 'VIEWER', 168)).toEqual({
      id: 'ci1',
      code: CODE,
      link: `cadora://invite/${CODE}`,
      role: 'VIEWER',
      expiresAt: '2026-12-14T00:00:00Z',
    });
    expect(t.calls[0]?.body).toEqual({ role: 'VIEWER', expiresInHours: 168 });
  });

  it('역할·시간이 범위를 벗어나면 보내지 않고, 응답의 코드 형식이 다르면 받지 않는다', async () => {
    const t = fake({ 'POST /workspaces/cw1/invites': () => ({ status: 201, data: { id: 'ci1', code: 'bad code', expiresAt: 'x' } }) });
    await expect(t.team.createInvite('cw1', 'LEADER' as never, 24)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(t.team.createInvite('cw1', 'MEMBER', 0)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(t.team.createInvite('cw1', 'MEMBER', 721)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(t.team.createInvite('cw1', 'MEMBER', 1.5)).rejects.toMatchObject({ code: 'invalid_input' });
    expect(t.calls).toEqual([]);
    await expect(t.team.createInvite('cw1', 'MEMBER', 24)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('팀장이 아니면 정한 안내를 쓴다', async () => {
    const t = fake({ 'POST /workspaces/cw1/invites': () => err(403, 'forbidden') });
    await expect(t.team.createInvite('cw1', 'MEMBER', 24)).rejects.toMatchObject({ code: 'forbidden', message: '팀장만 초대를 만들 수 있어요.' });
  });

  it('미리보기와 참여는 코드만 주소에 넣고, 참여 뒤 내 역할을 다시 읽는다', async () => {
    const t = fake({
      [`GET /invites/${CODE}`]: () => ({ status: 200, data: { workspaceName: '캡스톤', inviterName: '건한', role: 'MEMBER', expiresAt: '2026-12-14T00:00:00Z' } }),
      [`POST /invites/${CODE}/accept`]: () => ({ status: 200, data: { workspace: { id: 'cw1', name: '캡스톤', type: 'DEV_TEAM', configVersion: 0, discordUrl: null }, config: null } }),
      'GET /workspaces/cw1': () => ({ status: 200, data: { id: 'cw1', name: '캡스톤', type: 'DEV_TEAM', configVersion: 0, discordUrl: null, myRole: 'VIEWER' } }),
    });
    expect(await t.team.preview(`cadora://invite/${CODE}`)).toEqual({ teamName: '캡스톤', inviterName: '건한', role: 'MEMBER', expiresAt: '2026-12-14T00:00:00Z' });
    expect(await t.team.accept(` ${CODE} `)).toEqual({ id: 'cw1', name: '캡스톤', type: 'DEV_TEAM', myRole: 'VIEWER', configVersion: 0 });
    expect(t.calls[1]).toEqual({ method: 'POST', path: `/invites/${CODE}/accept`, body: {} });
  });

  it('쓴 초대(409)·만료·회수(410)·없는 코드(404)는 정한 안내를 쓰고, 오류 문장에 코드를 넣지 않는다', async () => {
    const cases: Array<[ApiReply, string, string]> = [
      [err(409, 'invite_already_used'), 'invite_already_used', '이미 다른 사람이 받은 초대'],
      [err(410, 'invite_expired'), 'invite_expired', '만료됐거나 회수된 초대'],
      [err(404, 'not_found'), 'not_found', '초대 코드를 찾지 못했어요'],
      [{ status: 429, data: null }, 'rate_limited', '요청이 많아요'],
      [{ status: 502, data: '<html>bad gateway</html>' }, 'http_502', '팀 서버에 문제가 있어요'],
    ];
    for (const [reply, code, text] of cases) {
      const t = fake({ [`POST /invites/${CODE}/accept`]: () => reply, [`GET /invites/${CODE}`]: () => reply });
      for (const call of [() => t.team.accept(CODE), () => t.team.preview(CODE)]) {
        const e = (await call().catch((x: unknown) => x)) as Error & { code: string };
        expect(e.code).toBe(code);
        expect(e.message).toContain(text);
        expect(e.message).not.toContain(CODE);
        expect(e.message).not.toContain('server text');
      }
    }
  });

  it('형식이 다른 코드는 보내지 않고, 안내에도 넣지 않는다', async () => {
    const t = fake({});
    const raw = 'my-secret-but-wrong code';
    const e = (await t.team.preview(raw).catch((x: unknown) => x)) as Error & { code: string };
    expect(e.code).toBe('invalid_input');
    expect(e.message).not.toContain(raw);
    await expect(t.team.accept('../workspaces')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(t.calls).toEqual([]);
  });

  it('아직 쓰지 않은 초대 목록·회수·팀 삭제', async () => {
    const t = fake({
      'GET /workspaces/cw1/invites': () => ({ status: 200, data: [{ id: 'ci1', role: 'MEMBER', expiresAt: '2026-12-14T00:00:00Z' }] }),
      'DELETE /invites/ci1': () => ({ status: 204, data: null }),
      'DELETE /invites/ci2': () => err(404, 'not_found'),
      'DELETE /workspaces/cw1': () => ({ status: 204, data: null }),
      'DELETE /workspaces/cw2': () => err(403, 'forbidden'),
    });
    expect(await t.team.invites('cw1')).toEqual([{ id: 'ci1', role: 'MEMBER', expiresAt: '2026-12-14T00:00:00Z' }]);
    await t.team.revokeInvite('ci1');
    await expect(t.team.revokeInvite('ci2')).rejects.toMatchObject({ code: 'not_found', message: '이미 없어진 초대예요.' });
    await t.team.remove('cw1');
    await expect(t.team.remove('cw2')).rejects.toMatchObject({ code: 'forbidden', message: '팀장만 팀을 지울 수 있어요.' });
  });
});
