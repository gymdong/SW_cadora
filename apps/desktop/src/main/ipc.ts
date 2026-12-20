/**
 * IPC 등록(API.md §3, §8.2). 모든 호출은 두 가지를 검사한다.
 * 1) 보낸 곳: Cadora 앱 화면 창의 최상위 프레임이고 주소가 앱 화면인지(웹 뷰·iframe·다른 창은 거부).
 * 2) 입력값: zod 스키마로 형식·길이·범위를 확인한다. 검사에 실패하면 자세한 내용 없이 거부한다.
 */
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { AgentManager } from './agents';
import { DOWNLOAD_PAGES, EXTERNAL_APPS, type AppLauncher } from './apps';
import type { AuthService } from './auth';
import type { AuthBackend } from './auth-backend';
import { CLIENT_ID_PATTERN } from './local-auth-server';
import type { BrowserManager } from './browser';
import { INVITE_HOURS_MAX, INVITE_INPUT_MAX, INVITE_ROLES, SERVER_ID, TEAM_TYPES, type TeamService } from './team';
import { writeAiRulesFile, type RepoCloner } from './team-setup';
import type { CalendarStore } from './calendar';
import { secretStoreAvailable } from './secrets';
import type { TerminalManager } from './terminals';
import { defaultShell } from './terminals';
import { baseEnv, withWorkspaceEnv } from './env';
import type { ProjectWatcher } from './watcher';
import { WORKSPACE_TYPES, defaultWorkspaceRoot, type WorkspaceManager } from './workspaces';
import type { RuntimeInfo, TeamConfig, TeamOnboarding } from '../shared/bridge';
import type { TeamLive } from './team-live';
import { agentNotice } from './team-notify';
import { agentRunUuid } from './team-protocol';

const Id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{12}$`));
const WsId = Id('ws');
const TabId = Id('tab');
const TermId = Id('term');
/** 터미널 크기(열·행). 화면이 보내는 값이라 범위를 정해 둔다. */
const TermCols = z.number().int().min(2).max(500);
const TermRows = z.number().int().min(1).max(300);
const RunId = Id('run');
const Url = z.string().min(1).max(2048);
const Bounds = z
  .object({
    x: z.number().min(-10000).max(100000),
    y: z.number().min(-10000).max(100000),
    width: z.number().min(0).max(100000),
    height: z.number().min(0).max(100000),
  })
  .strict();

export interface Services {
  win: BrowserWindow;
  workspaces: WorkspaceManager;
  browser: BrowserManager;
  terminals: TerminalManager;
  agents: AgentManager;
  /** 함께 배포한 Herdr의 상태(런타임 정보에 보인다) */
  herdr: { readonly available: boolean; readonly version: string | null; readonly error: string | null };
  watcher: ProjectWatcher;
  auth: AuthService;
  backend: AuthBackend;
  team: TeamService;
  cloner: RepoCloner;
  calendar: CalendarStore;
  live: TeamLive;
  apps: AppLauncher;
  profileRoot: string;
  isAppUrl: (url: string) => boolean;
}

class Blocked extends Error {}

export function registerIpc(s: Services): void {
  const check = (e: IpcMainInvokeEvent | IpcMainEvent) => {
    const wc = s.win.webContents;
    const frame = e.senderFrame;
    if (e.sender !== wc || !frame || frame !== wc.mainFrame || !s.isAppUrl(frame.url)) throw new Blocked('허용되지 않은 호출이에요.');
  };
  const handle = <T extends z.ZodTuple>(channel: string, schema: T, fn: (args: z.infer<T>) => unknown) => {
    ipcMain.handle(`cadora:${channel}`, async (e, ...raw: unknown[]) => {
      check(e);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new Error('입력값이 올바르지 않아요.');
      return fn(parsed.data);
    });
  };
  const on = <T extends z.ZodTuple>(channel: string, schema: T, fn: (args: z.infer<T>) => void) => {
    ipcMain.on(`cadora:${channel}`, (e, ...raw: unknown[]) => {
      try {
        check(e);
      } catch {
        return;
      }
      const parsed = schema.safeParse(raw);
      if (parsed.success) fn(parsed.data);
    });
  };
  const termOf = (termId: string) => {
    const t = s.terminals.get(termId);
    if (!t) throw new Error('터미널을 찾을 수 없어요.');
    return t;
  };

  handle('runtime:info', z.tuple([]), async (): Promise<RuntimeInfo> => {
    await s.agents.whenReady(); // macOS: 로그인 셸 PATH를 읽고 claude를 찾을 때까지(창은 먼저 뜬다)
    return {
    agentRuntime: s.agents.runtimeKind,
    herdr: { available: s.herdr.available, version: s.herdr.version, error: s.herdr.error },
    claudeAvailable: s.agents.claudeAvailable,
    hookRunner: s.agents.hookRunner,
    watcher: '@parcel/watcher',
    secretStore: await secretStoreAvailable(),
    authServer: s.auth.server,
    authServerState: s.auth.serverState,
    authServerError: s.backend.lastError,
    clientIdSource: s.backend.clientIdSource,
    apps: s.apps.detect(),
    };
  });

  // 외부 앱 바로 열기. 화면은 앱 이름과 워크스페이스 ID만 보낸다(폴더·실행 파일은 main이 정한다).
  const App = z.enum(EXTERNAL_APPS);
  handle('apps:open', z.tuple([App, WsId.nullable()]), async ([app, wsId]) => {
    const folder = app === 'vscode' && wsId ? s.workspaces.get(wsId).localPath : null;
    return { opened: await s.apps.open(app, folder) };
  });
  handle('apps:openDownloadPage', z.tuple([App]), ([app]) => shell.openExternal(DOWNLOAD_PAGES[app]));

  // Cadora 계정(API.md §1.1·§3). 토큰·기기 코드는 돌려주지 않는다.
  handle('team:login', z.tuple([]), () => s.auth.login());
  handle('team:cancelLogin', z.tuple([]), () => s.auth.cancelLogin());
  handle('team:openVerification', z.tuple([]), () => s.auth.openVerification());
  handle('team:me', z.tuple([]), () => s.auth.me());
  handle('team:logout', z.tuple([]), () => s.auth.logout());
  // 데모: 가입 마무리와 앱 안 임시 서버의 GitHub 연결 설정
  handle('team:completeSignup', z.tuple([z.string().trim().min(1).max(40)]), ([name]) => s.auth.updateProfile(name));
  handle('team:setGithubClientId', z.tuple([z.string().regex(CLIENT_ID_PATTERN)]), async ([clientId]) => {
    const r = await s.backend.setClientId(clientId);
    return { authServer: r.url, authServerState: r.state, clientIdSource: s.backend.clientIdSource };
  });

  // 팀·멤버·초대(API.md §1.3·§1.5). 서버 id는 소문자·숫자만, 초대 코드는 TeamService가 다시 검사한다.
  const ServerId = z.string().regex(SERVER_ID);
  const InviteInput = z.string().min(1).max(INVITE_INPUT_MAX);
  handle('team:teams', z.tuple([]), () => s.team.list());
  // 팀 목록이 바뀌는 호출 뒤에는 실시간 연결을 새 팀 목록으로 다시 맺는다.
  const relink = async <T>(p: Promise<T>): Promise<T> => {
    const r = await p;
    s.live.refresh();
    return r;
  };
  handle('team:live', z.tuple([]), () => s.live.snapshot());
  handle('team:alertAction', z.tuple([ServerId, z.enum(['dismiss', 'handled'])]), ([id, action]) => s.live.alertAction(id, action));
  handle('team:alertFeedback', z.tuple([ServerId, z.boolean()]), ([id, useful]) => s.live.alertFeedback(id, useful));
  handle('team:alertEvidence', z.tuple([ServerId]), ([id]) => s.live.alertEvidence(id));
  handle('team:setShareTaskTitle', z.tuple([ServerId, z.boolean()]), ([id, share]) => s.live.setShareTaskTitle(id, share));
  // 알림 → 내 에이전트 입력창. 입력을 기다리는(대기 · 완료) 실행에만 넣는다: 시작 중(신뢰 확인)이나 확인 필요(권한 질문)
  // 화면은 숫자 한 글자로 선택지가 골라지므로 팀원이 정한 글자(브랜치 · 경로)를 넣지 않는다. Enter도 넣지 않는다.
  const noticeTarget = (id: string) => {
    const info = s.live.alertInfo(id);
    if (!info) return { ok: false as const, reason: 'not_found' as const };
    const mine = s.agents
      .all()
      .filter((r) => s.workspaces.has(r.wsId) && s.workspaces.get(r.wsId).team?.id === info.teamId && !['stopped', 'exited'].includes(r.status))
      .filter((r) => !!r.termId && !!s.terminals.get(r.termId)?.alive)
      .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
    if (!mine.length) return { ok: false as const, reason: 'no_agent' as const };
    const ready = mine.filter((r) => r.status === 'idle' || r.status === 'done');
    const run = ready.find((r) => info.alert.myRunId && agentRunUuid(info.teamId, r.runId) === info.alert.myRunId) ?? ready[0];
    if (!run || !run.termId) return { ok: false as const, reason: 'busy' as const };
    return { ok: true as const, wsId: run.wsId, taskTitle: run.taskTitle, termId: run.termId, text: agentNotice(info.alert, info.from) };
  };
  handle('team:alertNoticePreview', z.tuple([ServerId]), ([id]) => {
    const t = noticeTarget(id);
    if (!t.ok) return { ok: false, reason: t.reason };
    return { ok: true, text: t.text, wsName: s.workspaces.get(t.wsId).name, taskTitle: t.taskTitle };
  });
  handle('team:alertNotifyAgent', z.tuple([ServerId]), async ([id]) => {
    const t = noticeTarget(id); // 확인 창을 보는 사이 상태가 바뀌었을 수 있어 쓰기 직전에 다시 확인한다
    if (!t.ok) return { ok: false, reason: t.reason };
    s.terminals.write(t.termId, t.text);
    const marked = await s.live.alertAction(id, 'notified').catch(() => false);
    return marked ? { ok: true } : { ok: false, reason: 'failed' };
  });
  // 팀 설정 내용은 TeamService가 자세히 검사한다(어느 줄이 틀렸는지 안내). 여기서는 모양과 크기만 본다.
  const ConfigArg = z.object({}).passthrough();
  handle('team:createTeam', z.tuple([z.string().min(1).max(400), z.enum(TEAM_TYPES), ConfigArg.nullable().optional()]), ([name, type, config]) =>
    relink(s.team.create(name, type, (config ?? null) as TeamConfig | null)),
  );
  handle('team:teamInfo', z.tuple([ServerId]), ([id]) => s.team.info(id));
  handle('team:config', z.tuple([ServerId]), ([id]) => s.team.config(id));
  handle('team:saveConfig', z.tuple([ServerId, z.number().int().min(0).max(1_000_000_000), ConfigArg, z.string().max(2000)]), ([id, base, config, summary]) =>
    s.team.saveConfig(id, base, config as unknown as TeamConfig, summary),
  );
  handle('team:reportSync', z.tuple([ServerId, z.number().int().min(0).max(1_000_000_000), z.object({}).passthrough()]), ([id, version, onboarding]) =>
    s.team.reportSync(id, version, onboarding as unknown as TeamOnboarding),
  );
  // 저장소 주소·브랜치는 화면이 아니라 팀 서버에서 다시 읽는다.
  handle('team:cloneRepo', z.tuple([ServerId, z.string().min(1).max(1024).nullable()]), async ([id, parentDir]) => {
    const snap = await s.team.config(id);
    const repo = snap?.config.repo;
    if (!repo) throw new Error('팀 설정에 저장소가 없어요. 이미 있는 폴더를 고르거나 새 폴더로 시작하세요.');
    return s.cloner.clone(repo.url, repo.baseBranch, parentDir ?? defaultWorkspaceRoot());
  });
  handle('team:cancelClone', z.tuple([]), () => s.cloner.cancel());
  handle('team:writeAiRules', z.tuple([WsId, z.number().int().min(1).max(1_000_000_000), z.boolean()]), async ([wsId, version, overwrite]) => {
    const w = s.workspaces.get(wsId);
    if (!w.team) throw new Error('팀에 연결된 워크스페이스가 아니에요.');
    const snap = await s.team.config(w.team.id);
    if (!snap || snap.version !== version) throw new Error('팀 설정이 바뀌었어요. 새 설정을 확인한 뒤 다시 눌러 주세요.');
    const rules = snap.config.aiRules;
    if (!rules) throw new Error('팀 설정에 AI 규칙이 없어요.');
    return { status: await writeAiRulesFile(w.localPath, rules.path, rules.content, overwrite) };
  });

  // 캘린더(이 PC에만 저장)
  const CalId = z.string().regex(/^c_[0-9a-f]{12}$/);
  const CheckId = z.string().regex(/^k_[0-9a-f]{12}$/);
  const CalKind = z.enum(['deadline', 'event']);
  handle('calendar:list', z.tuple([]), () => s.calendar.list());
  handle(
    'calendar:add',
    z.tuple([z.object({ wsId: WsId.nullable(), title: z.string().max(400), date: z.string().max(10), time: z.string().max(5).nullable(), kind: CalKind }).strict()]),
    ([input]) => s.calendar.add(input),
  );
  handle(
    'calendar:update',
    z.tuple([
      CalId,
      z
        .object({
          title: z.string().max(400).optional(),
          date: z.string().max(10).optional(),
          time: z.string().max(5).nullable().optional(),
          kind: CalKind.optional(),
          done: z.boolean().optional(),
          wsId: WsId.nullable().optional(),
          checklist: z
            .union([
              z.object({ add: z.string().max(400) }).strict(),
              z.object({ id: CheckId, done: z.boolean() }).strict(),
              z.object({ id: CheckId, remove: z.literal(true) }).strict(),
            ])
            .optional(),
        })
        .strict(),
    ]),
    ([id, patch]) => s.calendar.update(id, patch),
  );
  handle('calendar:remove', z.tuple([CalId]), ([id]) => s.calendar.remove(id));
  handle('team:members', z.tuple([ServerId]), ([id]) => s.team.members(id));
  handle('team:invites', z.tuple([ServerId]), ([id]) => s.team.invites(id));
  handle('team:createInvite', z.tuple([ServerId, z.enum(INVITE_ROLES), z.number().int().min(1).max(INVITE_HOURS_MAX)]), ([id, role, hours]) =>
    s.team.createInvite(id, role, hours),
  );
  handle('team:revokeInvite', z.tuple([ServerId]), ([inviteId]) => s.team.revokeInvite(inviteId));
  handle('team:previewInvite', z.tuple([InviteInput]), ([code]) => s.team.preview(code));
  handle('team:acceptInvite', z.tuple([InviteInput]), ([code]) => relink(s.team.accept(code)));
  handle('team:leaveTeam', z.tuple([ServerId]), ([id]) => relink(s.team.leave(id)));
  handle('team:removeMember', z.tuple([ServerId, ServerId]), ([id, userId]) => relink(s.team.removeMember(id, userId)));
  handle('team:deleteTeam', z.tuple([ServerId]), ([id]) => relink(s.team.remove(id)));

  // 워크스페이스
  handle('workspace:list', z.tuple([]), () => s.workspaces.list());
  handle(
    'workspace:create',
    z.tuple([
      z
        .object({
          name: z.string().max(100),
          type: z.enum(WORKSPACE_TYPES as [string, ...string[]]),
          localPath: z.string().max(1024).optional(),
          team: z.object({ id: z.string().regex(SERVER_ID), appliedVersion: z.number().int().min(0).max(1_000_000_000), cloned: z.boolean().optional() }).strict().optional(),
        })
        .strict(),
    ]),
    async ([input]) => {
      const w = s.workspaces.create(input as Parameters<WorkspaceManager['create']>[0]);
      await s.watcher.watch(w.id, w.localPath, w.downloadDir).catch(() => undefined);
      return w;
    },
  );
  handle('workspace:rename', z.tuple([WsId, z.string().max(100)]), ([id, name]) => s.workspaces.rename(id, name));
  handle('workspace:remove', z.tuple([WsId]), async ([id]) => {
    await s.agents.forgetWorkspace(id);
    await s.terminals.closeWorkspace(id);
    await s.watcher.unwatch(id);
    const removed = s.workspaces.remove(id);
    s.calendar.detachWorkspace(id);
    await s.browser.dispose(id, removed.partition, s.profileRoot);
  });
  handle('workspace:activate', z.tuple([WsId]), ([id]) => s.workspaces.setState(id, 'active'));
  handle('workspace:setState', z.tuple([WsId, z.enum(['background', 'sleep'])]), ([id, state]) => {
    s.workspaces.setState(id, state);
    if (state === 'sleep') s.browser.sleep(id);
  });
  handle('workspace:setEnv', z.tuple([WsId, z.string().max(64), z.string().max(8192)]), ([id, name, value]) => s.workspaces.setEnv(id, name, value));
  handle('workspace:removeEnv', z.tuple([WsId, z.string().max(64)]), ([id, name]) => s.workspaces.removeEnv(id, name));
  handle('workspace:openFolder', z.tuple([WsId]), async ([id]) => {
    const err = await shell.openPath(s.workspaces.get(id).localPath);
    if (err) throw new Error(err);
  });
  handle(
    'workspace:linkTeam',
    z.tuple([WsId, z.object({ teamId: z.string().regex(SERVER_ID), appliedVersion: z.number().int().min(0).max(1_000_000_000) }).strict().nullable()]),
    ([id, link]) => s.workspaces.linkTeam(id, link),
  );
  handle(
    'workspace:setTeamProgress',
    z.tuple([WsId, z.object({ appliedVersion: z.number().int().min(0).max(1_000_000_000).optional(), serviceId: z.string().min(1).max(200).optional(), done: z.boolean().optional() }).strict()]),
    ([id, patch]) => s.workspaces.setTeamProgress(id, patch),
  );
  handle('workspace:pickFolder', z.tuple([]), async () => {
    const r = await dialog.showOpenDialog(s.win, { title: '워크스페이스 폴더 선택', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });

  // 브라우저
  handle('browser:openTab', z.tuple([WsId, Url]), ([wsId, url]) => s.browser.openTab(wsId, url));
  handle('browser:closeTab', z.tuple([WsId, TabId]), ([wsId, tabId]) => s.browser.closeTab(wsId, tabId));
  handle('browser:selectTab', z.tuple([WsId, TabId]), ([wsId, tabId]) => s.browser.selectTab(wsId, tabId));
  handle('browser:listTabs', z.tuple([WsId]), ([wsId]) => s.browser.list(wsId));
  handle(
    'browser:navigate',
    z.tuple([WsId, TabId, z.union([z.enum(['back', 'forward', 'reload']), z.object({ url: Url }).strict()])]),
    ([wsId, tabId, action]) => s.browser.navigate(wsId, tabId, action),
  );
  on('browser:showView', z.tuple([WsId.nullable(), Bounds.nullable()]), ([wsId, bounds]) => s.browser.show(wsId, bounds));
  handle('browser:clearSession', z.tuple([WsId]), ([wsId]) => s.browser.clearSession(wsId));
  handle('browser:openDownloadFolder', z.tuple([WsId]), ([wsId]) => s.browser.openDownloadFolder(wsId));
  handle('browser:recentDownloads', z.tuple([WsId]), ([wsId]) => s.browser.recentDownloads(wsId));
  handle('browser:openExternal', z.tuple([WsId, Url]), ([wsId, url]) => s.browser.openExternal(wsId, s.profileRoot, url));
  handle('browser:zoom', z.tuple([WsId, TabId, z.enum(['in', 'out', 'reset'])]), ([wsId, tabId, dir]) => s.browser.zoom(wsId, tabId, dir));

  // 터미널
  handle('terminal:open', z.tuple([WsId]), async ([wsId]) => {
    const w = s.workspaces.get(wsId);
    const sh = defaultShell();
    const wsEnv = await s.workspaces.envValues(wsId);
    return s.terminals.spawn({
      wsId,
      title: process.platform === 'win32' ? 'PowerShell' : 'Shell',
      kind: 'shell',
      file: sh.file,
      args: sh.args,
      cwd: w.localPath,
      env: withWorkspaceEnv(baseEnv(), wsEnv),
    });
  });
  handle('terminal:list', z.tuple([WsId]), ([wsId]) => s.terminals.list(wsId));
  on('terminal:write', z.tuple([TermId, z.string().max(65536)]), ([termId, data]) => s.terminals.write(termId, data));
  on('terminal:resize', z.tuple([TermId, TermCols, TermRows]), ([termId, cols, rows]) => s.terminals.resize(termId, cols, rows));
  handle('terminal:setSize', z.tuple([TermCols, TermRows]), ([cols, rows]) => s.terminals.setSize(cols, rows));
  handle('terminal:close', z.tuple([TermId]), async ([termId]) => {
    termOf(termId);
    await s.terminals.close(termId);
  });
  handle('terminal:backlog', z.tuple([TermId]), ([termId]) => s.terminals.backlog(termId));

  // 에이전트·파일
  handle('agents:start', z.tuple([WsId, z.object({ tool: z.literal('claude'), taskTitle: z.string().max(100) }).strict()]), ([wsId, input]) =>
    s.agents.start(wsId, input),
  );
  handle('agents:stop', z.tuple([RunId]), ([runId]) => s.agents.stop(runId));
  handle('agents:list', z.tuple([WsId]), ([wsId]) => s.agents.list(wsId));
  handle('agents:view', z.tuple([RunId]), ([runId]) => s.agents.view(runId));
  handle('files:recent', z.tuple([WsId]), ([wsId]) => s.watcher.recent(wsId));
}
