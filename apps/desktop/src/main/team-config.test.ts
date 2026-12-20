import { describe, expect, it } from 'vitest';
import type { ApiMethod, ApiReply } from './auth';
import { configProblem, isBranch, isCloneUrl, isWebUrl, parseSnapshot, TeamConfigSchema, TeamService } from './team';
import type { TeamConfig } from '../shared/bridge';

const TEAM = 'cteam001';
type Route = (body: unknown) => ApiReply;
function fake(routes: Record<string, Route>) {
  const calls: Array<{ method: ApiMethod; path: string; body?: unknown }> = [];
  const api = {
    userId: 'cme0001',
    async api(method: ApiMethod, path: string, body?: unknown): Promise<ApiReply> {
      calls.push({ method, path, body });
      const r = routes[`${method} ${path}`];
      return r ? r(body) : { status: 404, data: { error: { code: 'not_found', message: 'nope' } } };
    },
  };
  return { team: new TeamService(api), calls };
}
const empty = (): TeamConfig => ({ repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } });
const full = (): TeamConfig => ({
  ...empty(),
  repo: { url: 'https://github.com/org/app.git', baseBranch: 'main' },
  scripts: [{ id: 's1', name: '설치', command: 'npm install', autoStart: false, requiresApproval: true }],
  pinnedTabs: [{ id: 't1', title: 'GitHub', url: 'https://github.com/org/app' }],
  services: [{ id: 'v1', name: 'Vercel', url: 'https://vercel.com' }],
  aiRules: { path: 'CLAUDE.md', content: '# 팀 규칙' },
});
const detail = (configVersion: number, myRole = 'MEMBER') => ({ status: 200, data: { id: TEAM, name: '캡스톤', type: 'DEV_TEAM', configVersion, discordUrl: null, myRole } });

describe('팀 설정 규칙(서버 ConfigValidator와 같음)', () => {
  it('주소·브랜치 검사', () => {
    expect(isWebUrl('https://a.com/x')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'file:///c:/x', 'https://u:p@a.com', 'https://a.com/a b', 'http:/a', 'https://a.com\\x']) expect(isWebUrl(bad)).toBe(false);
    expect(isCloneUrl('https://github.com/org/app.git')).toBe(true);
    for (const bad of ['git@github.com:org/app.git', 'ssh://github.com/x', 'ext::sh -c x', 'file:///tmp/x', 'https://-oProxy/x', 'https://tok@github.com/x']) expect(isCloneUrl(bad)).toBe(false);
    expect(isBranch('feature/login')).toBe(true);
    for (const bad of ['-x', '/a', 'a..b', 'a/', 'a.lock', 'a b', 'a~1', 'a:b', 'a@{1}', 'a.']) expect(isBranch(bad)).toBe(false);
  });

  it('저장할 설정은 엄격히 검사하고 어느 줄이 틀렸는지 알려 준다', () => {
    expect(TeamConfigSchema.safeParse(full()).success).toBe(true);
    const tab = { ...full(), pinnedTabs: [{ id: 't1', title: 'ok', url: 'https://a.com' }, { id: 't2', title: 'x', url: 'javascript:1' }] };
    const r = TeamConfigSchema.safeParse(tab);
    expect(r.success).toBe(false);
    if (!r.success) expect(configProblem(r.error)).toBe('고정 탭 2번째 줄의 주소는 http:// 또는 https://로 시작해야 해요.');
    // AI 규칙은 정해진 파일만(설정 파일에 쓰면 명령 실행으로 이어질 수 있다)
    const rules = TeamConfigSchema.safeParse({ ...full(), aiRules: { path: '.claude/settings.json', content: '{}' } });
    expect(rules.success).toBe(false);
    if (!rules.success) expect(configProblem(rules.error)).toContain('AI 규칙 파일은');
    expect(TeamConfigSchema.safeParse({ ...full(), repo: { url: 'git@github.com:o/a.git', baseBranch: 'main' } }).success).toBe(false);
    expect(TeamConfigSchema.safeParse({ ...full(), extra: 1 }).success).toBe(false);
  });

  it('보기 전용 설정은 일부 항목만 오고, 나머지는 빈 값으로 채운다', () => {
    const v = { repo: null, pinnedTabs: [{ id: 'a', title: 'T\u0007ab', url: 'https://a.com' }], materials: [], services: [] };
    const snap = parseSnapshot({ version: 3, config: v, authorId: 'cx', createdAt: '2026-12-07T00:00:00Z' });
    expect(snap?.viewerOnly).toBe(true);
    expect(snap?.config.scripts).toEqual([]);
    expect(snap?.config.pinnedTabs[0]?.title).toBe('T ab');
    expect(parseSnapshot({ version: 3, config: { ...v, pinnedTabs: [{ id: 'a', title: 't', url: 'file:///x' }] }, authorId: 'cx', createdAt: 'x' })).toBeNull();
  });
});

describe('TeamService 팀 설정·준비 단계', () => {
  it('설정이 없으면(버전 0) 설정을 묻지 않고 null', async () => {
    const { team, calls } = fake({ [`GET /workspaces/${TEAM}`]: () => detail(0) });
    expect(await team.config(TEAM)).toBeNull();
    expect(calls.map((c) => c.path)).toEqual([`/workspaces/${TEAM}`]);
  });

  it('최신 설정을 읽는다', async () => {
    const { team } = fake({
      [`GET /workspaces/${TEAM}`]: () => detail(2),
      [`GET /workspaces/${TEAM}/config`]: () => ({ status: 200, data: { version: 2, config: full(), authorId: 'cx', createdAt: '2026-12-07T00:00:00Z' } }),
    });
    const s = await team.config(TEAM);
    expect(s?.version).toBe(2);
    expect(s?.viewerOnly).toBe(false);
    expect(s?.config.repo?.url).toBe('https://github.com/org/app.git');
  });

  it('저장: 검사한 설정과 다듬은 변경 내용을 보내고, 409는 고정 안내로 바꾼다', async () => {
    let sent: unknown;
    const { team } = fake({ [`PUT /workspaces/${TEAM}/config`]: (b) => ((sent = b), { status: 200, data: { version: 4 } }) });
    expect(await team.saveConfig(TEAM, 3, full(), ' 탭 추가\n ')).toEqual({ version: 4 });
    expect(sent).toEqual({ baseVersion: 3, config: full(), summary: '탭 추가' });
    const conflict = fake({ [`PUT /workspaces/${TEAM}/config`]: () => ({ status: 409, data: { error: { code: 'config_conflict', message: 'server text' } } }) });
    await expect(conflict.team.saveConfig(TEAM, 1, full(), '')).rejects.toThrow('다른 곳에서 팀 설정이 먼저 바뀌었어요');
    const notLeader = fake({ [`PUT /workspaces/${TEAM}/config`]: () => ({ status: 403, data: { error: { code: 'forbidden', message: 'x' } } }) });
    await expect(notLeader.team.saveConfig(TEAM, 1, full(), '')).rejects.toThrow('팀장만 팀 설정을 바꿀 수 있어요.');
    await expect(team.saveConfig(TEAM, 1, { ...full(), materials: [{ id: 'm', title: 'x', url: 'ftp://a' }] }, '')).rejects.toThrow('자료 1번째 줄의 주소');
  });

  it('팀을 만들 때 설정을 주면 1버전이 된다', async () => {
    let sent: unknown;
    const { team } = fake({ 'POST /workspaces': (b) => ((sent = b), { status: 201, data: { id: TEAM, name: '캡스톤', type: 'DEV_TEAM', configVersion: 1, discordUrl: null } }) });
    const t = await team.create('캡스톤', 'DEV_TEAM', full());
    expect(t).toEqual({ id: TEAM, name: '캡스톤', type: 'DEV_TEAM', myRole: 'LEADER', configVersion: 1 });
    expect(sent).toEqual({ name: '캡스톤', type: 'DEV_TEAM', config: full() });
  });

  it('준비 단계는 정해진 값만 보낸다', async () => {
    let sent: unknown;
    const { team } = fake({ [`PUT /workspaces/${TEAM}/members/me/sync`]: (b) => ((sent = b), { status: 204, data: null }) });
    const onboarding = { steps: [{ id: 'clone' as const, status: 'done' as const }], services: [{ id: 'v1', done: true }] };
    await team.reportSync(TEAM, 2, onboarding);
    expect(sent).toEqual({ appliedVersion: 2, onboarding });
    await expect(team.reportSync(TEAM, 2, { steps: [{ id: 'clone', status: 'done', detail: 'C:\\Users\\x' }], services: [] } as never)).rejects.toThrow('준비 상태 형식');
  });

  it('팀원 목록에 적용 버전과 준비 단계가 온다(모양이 다르면 없는 것으로)', async () => {
    const { team } = fake({
      [`GET /workspaces/${TEAM}/members`]: () => ({
        status: 200,
        data: [
          { userId: 'cme0001', displayName: '나', role: 'LEADER', appliedVersion: 2, onboarding: { steps: [{ id: 'clone', status: 'done', detail: 'x' }], services: [] }, online: false },
          { userId: 'cyou0001', displayName: '팀원', role: 'MEMBER', appliedVersion: 1, onboarding: { steps: 'bad' }, online: false },
        ],
      }),
    });
    const m = await team.members(TEAM);
    expect(m.members[0]).toMatchObject({ appliedVersion: 2, onboarding: { steps: [{ id: 'clone', status: 'done' }], services: [] } });
    expect(m.members[1]).toMatchObject({ appliedVersion: 1, onboarding: null });
  });
});
