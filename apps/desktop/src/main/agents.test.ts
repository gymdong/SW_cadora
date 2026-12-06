import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// agents.ts → workspaces.ts가 electron을 불러온다. 이 시험은 Electron 없이 돈다.
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));

const { AgentManager, excludeFromGit, fileRunStore, findGitExclude, gitignoreLiteral } = await import('./agents');
type HookListener = (e: { runId: string; wsId: string; signal: unknown }) => void;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(spawn: (spec: { onExit?: (code: number) => void; env?: Record<string, string> }) => { termId: string }, wsEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cadora-agent-'));
  dirs.push(dir);
  let listener: HookListener = () => {};
  const unregistered: string[] = [];
  const hooks = {
    url: 'http://127.0.0.1:1/hooks',
    onEvent: (cb: HookListener) => (listener = cb),
    register: () => 'token',
    unregister: (id: string) => unregistered.push(id),
  };
  const workspaces = { get: () => ({ localPath: dir }), envValues: async () => wsEnv };
  const m = new AgentManager(workspaces as never, { spawn, stop: async () => {}, pruneExitedAgents: () => [] } as never, hooks as never, join(dir, 'relay.cjs'), () => {});
  Object.assign(m, { claudePath: 'claude' }); // detect()(where.exe claude) 대신
  return { m, hook: (runId: string, signal: unknown) => listener({ runId, wsId: 'ws1', signal }), unregistered };
}

describe('에이전트 실행 상태', () => {
  it('켜면 대기, 입력하면 작업 중, /clear 뒤에는 다시 대기 — 종료됨은 프로세스가 끝날 때만 정한다', async () => {
    let onExit: ((code: number) => void) | undefined;
    const { m, hook, unregistered } = setup((spec) => {
      onExit = spec.onExit;
      return { termId: 'term1' };
    });
    const run = await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    const status = () => m.list('ws1')[0]?.status;
    expect(status()).toBe('starting');
    hook(run.runId, { kind: 'status', status: 'idle' }); // SessionStart
    expect(status()).toBe('idle');
    hook(run.runId, { kind: 'activity' }); // UserPromptSubmit
    expect(status()).toBe('working');
    hook(run.runId, { kind: 'status', status: 'done' }); // Stop
    expect(status()).toBe('done');
    // /clear: SessionEnd는 신호를 만들지 않고(hooks.ts), 이어지는 SessionStart가 대기로 바꾼다
    hook(run.runId, { kind: 'status', status: 'idle' });
    expect(status()).toBe('idle');

    onExit?.(0); // claude 프로세스가 실제로 끝남
    expect(status()).toBe('exited');
    expect(unregistered).toEqual([run.runId]);
    hook(run.runId, { kind: 'status', status: 'idle' });
    hook(run.runId, { kind: 'activity' });
    expect(status()).toBe('exited');
  });

  it('사용자가 중지하면 중지됨(stopped), 스스로 끝나면 종료됨(exited)', async () => {
    const exits: Array<(code: number) => void> = [];
    const { m } = setup((spec) => {
      exits.push(spec.onExit!);
      return { termId: `term${exits.length}` };
    });
    const a = await m.start('ws1', { tool: 'claude', taskTitle: '중지할 작업' });
    const b = await m.start('ws1', { tool: 'claude', taskTitle: '끝날 작업' });
    await m.stop(a.runId);
    exits[0]!(1); // 중지로 프로세스가 끝남
    exits[1]!(0); // 스스로 끝남
    const st = Object.fromEntries(m.list('ws1').map((r) => [r.runId, r.status]));
    expect(st[a.runId]).toBe('stopped');
    expect(st[b.runId]).toBe('exited');
    await m.stop(b.runId); // 이미 끝난 실행을 중지해도 상태는 그대로
    expect(m.list('ws1').find((r) => r.runId === b.runId)?.status).toBe('exited');
  });

  it('터미널을 띄우지 못하면 시작 중 실행을 남기지 않고 hook 토큰도 거둔다', async () => {
    const { m, unregistered } = setup(() => {
      throw new Error('spawn failed');
    });
    await expect(m.start('ws1', { tool: 'claude', taskTitle: '작업' })).rejects.toThrow('spawn failed');
    expect(m.list('ws1')).toEqual([]);
    expect(unregistered).toHaveLength(1);
  });
});

describe('에이전트 실행 보안', () => {
  it('Windows: 저장소의 claude.cmd가 대신 실행되지 않게 실행 파일 찾기 보호를 넣고, 워크스페이스 값으로 끌 수 없다', async () => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      let env: Record<string, string> | undefined;
      const { m } = setup(
        (spec) => {
          env = spec.env;
          return { termId: 'term1' };
        },
        { NoDefaultCurrentDirectoryInExePath: '0', nodefaultcurrentdirectoryinexepath: '', OPENAI_API_KEY: 'sk-x' },
      );
      await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
      const guard = Object.entries(env ?? {}).filter(([k]) => k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath');
      expect(guard).toEqual([['NoDefaultCurrentDirectoryInExePath', '1']]);
      expect(env?.['OPENAI_API_KEY']).toBe('sk-x');
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
    }
  });
});

describe('hook 설정 파일을 git에서 빼기', () => {
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), 'cadora-git-'));
    dirs.push(d);
    return d;
  };

  it('워크스페이스가 저장소의 하위 폴더여도 저장소 맨 위의 exclude에 그 경로로 넣는다(한 번만)', () => {
    const root = tmp();
    mkdirSync(join(root, '.git', 'info'), { recursive: true });
    const ws = join(root, 'apps', 'web app');
    mkdirSync(join(ws, '.claude'), { recursive: true });
    const file = join(ws, '.claude', 'settings.local.json');
    excludeFromGit(file);
    excludeFromGit(file);
    const lines = readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8').split('\n').filter(Boolean);
    expect(lines).toEqual(['/apps/web app/.claude/settings.local.json']);
  });

  it('저장소 맨 위면 예전과 같은 줄을 쓰고, worktree(.git 파일)는 공통 폴더의 exclude를 쓴다', () => {
    const main = tmp();
    mkdirSync(join(main, '.git', 'worktrees', 'wt1'), { recursive: true });
    writeFileSync(join(main, '.git', 'worktrees', 'wt1', 'commondir'), '../..\n');
    const wt = tmp();
    writeFileSync(join(wt, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'wt1')}\n`);
    expect(findGitExclude(join(wt, 'src'))).toEqual({ top: wt, exclude: join(main, '.git', 'info', 'exclude') });
    excludeFromGit(join(wt, '.claude', 'settings.local.json'));
    expect(readFileSync(join(main, '.git', 'info', 'exclude'), 'utf8')).toBe('.claude/settings.local.json\n');
  });

  it('저장소가 아니면 아무것도 쓰지 않고, gitignore 특수 문자는 이스케이프한다', () => {
    const plain = tmp();
    expect(findGitExclude(plain)?.top ?? null).not.toBe(plain);
    expect(gitignoreLiteral('a[1]/b*?.json')).toBe('a\\[1\\]/b\\*\\?.json');
    expect(gitignoreLiteral('#x/y')).toBe('\\#x/y');
    expect(gitignoreLiteral('!x')).toBe('\\!x');
    expect(gitignoreLiteral('dir /a ')).toBe('dir /a\\ ');
  });
});

describe('Herdr 런타임', () => {
  type Ev = { type: 'status'; status: string } | { type: 'released' } | { type: 'closed' } | { type: 'resync' } | { type: 'gone' };
  type PaneState = { server: boolean; pane: { alive: boolean; status: string | null } | null };
  function herdrSetup(
    opts: {
      startFails?: boolean;
      /** 이 약속이 풀릴 때까지 Herdr 시작을 끝내지 않는다(시작 중에 끄기·중지 시험) */
      startGate?: Promise<void>;
      available?: boolean;
      saved?: unknown[];
      inspect?: (paneId: string) => PaneState | Promise<PaneState>;
      hasWs?: (id: string) => boolean;
      wsLoadFailed?: boolean;
    } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'cadora-herdr-agent-'));
    dirs.push(dir);
    let listener: HookListener = () => {};
    const calls: string[] = [];
    const started: Array<{ env: Record<string, string>; command: string[]; cwd: string }> = [];
    const watchers = new Map<string, (e: Ev) => void>();
    const saves: unknown[][] = [];
    const spawned: Array<{ file?: string; args?: string[]; kind: string; onExit?: (code: number) => void }> = [];
    const files: unknown[] = [];
    let pane = 0;
    const herdr = {
      available: opts.available ?? true,
      start: async (o: { env: Record<string, string>; command: string[]; cwd: string }) => {
        if (opts.startGate) await opts.startGate;
        if (opts.startFails) throw new Error('herdr down');
        started.push(o);
        pane++;
        return { session: 'cadora-ws1', paneId: `w1:p${pane}`, tabId: `w1:t${pane}` };
      },
      close: async (ref: { paneId: string }) => void calls.push(`close ${ref.paneId}`),
      watch: (ref: { paneId: string }, cb: (e: Ev) => void) => {
        calls.push(`watch ${ref.paneId}`);
        watchers.set(ref.paneId, cb);
        return () => void calls.push(`unwatch ${ref.paneId}`);
      },
      inspect: async (ref: { paneId: string }) => (opts.inspect ? opts.inspect(ref.paneId) : { server: true, pane: { alive: true, status: 'idle' } }),
      focus: async (ref: { tabId: string }) => void calls.push(`focus ${ref.tabId}`),
      dropSessionIfEmpty: async (s: string, closing: string[] = [], beforeStop?: () => Promise<void>) => {
        calls.push(`drop ${s}${closing.length ? ` closing ${closing.join(',')}` : ''}`);
        await beforeStop?.(); // 가짜 Herdr: 늘 빈 세션으로 보고 끈다
      },
      removeSession: async (s: string) => void calls.push(`remove ${s}`),
      viewCommand: (s: string) => ({ file: 'herdr.exe', args: ['--session', s], env: { HERDR_CONFIG_PATH: 'cfg' } }),
    };
    const hooks = {
      url: 'http://127.0.0.1:1/hooks',
      onEvent: (cb: HookListener) => (listener = cb),
      register: () => 'tok-secret',
      unregister: (id: string) => calls.push(`unregister ${id}`),
    };
    const terminals = {
      spawn: (spec: { file?: string; args?: string[]; kind: string; systemConpty?: boolean; onExit?: (code: number) => void }) => {
        spawned.push(spec);
        return { termId: `term${spawned.length}` };
      },
      get: () => ({ alive: true }),
      stop: async (id: string) => void calls.push(`stop ${id}`),
      pruneExitedAgents: () => [],
    };
    const workspaces = { get: () => ({ localPath: dir }), envValues: async () => ({ OPENAI_API_KEY: 'sk-x' }), has: opts.hasWs ?? (() => true), loadFailed: opts.wsLoadFailed ?? false };
    const store = { load: () => (opts.saved ?? []) as never[], save: (r: unknown[]) => void saves.push(r) };
    const m = new AgentManager(workspaces as never, terminals as never, hooks as never, join(dir, 'relay.cjs'), (e) => files.push(e), herdr as never, store);
    Object.assign(m, { claudePath: 'claude' });
    const fire = async (paneId: string, e: Ev) => {
      watchers.get(paneId)?.(e);
      await new Promise((r) => setTimeout(r, 0));
    };
    return { m, calls, started, watchers, saves, spawned, files, fire, hook: (runId: string, signal: unknown) => listener({ runId, wsId: 'ws1', signal }) };
  }

  it('Herdr 창에서 claude를 바로 띄우고(비밀값·hook 토큰은 env로만), Herdr 화면을 터미널 탭으로 연다', async () => {
    const { m, started, spawned, calls } = herdrSetup();
    const run = await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    expect(run.observe).toBe('herdr');
    expect(m.runtimeKind).toBe('herdr');
    expect(started).toHaveLength(1);
    expect(started[0]!.env['OPENAI_API_KEY']).toBe('sk-x');
    expect(started[0]!.env['CADORA_HOOK_TOKEN']).toBe('tok-secret');
    expect(started[0]!.command.at(-1)).toBe('claude');
    expect(started[0]!.command.join(' ')).not.toContain('작업'); // 작업 제목은 명령줄에 넣지 않는다
    // 화면은 Windows 기본 ConPTY로 띄운다(Herdr 클라이언트가 스스로 끝날 때 들어 있는 ConPTY에서 앱이 멈췄다).
    expect(spawned).toEqual([expect.objectContaining({ file: 'herdr.exe', args: ['--session', 'cadora-ws1'], kind: 'agent', systemConpty: true })]);
    expect(run.termId).toBe('term1');
    expect(calls).toContain('focus w1:t1');
  });

  it('상태는 Herdr에서만 받는다: blocked는 확인 필요, unknown은 무시, hook 상태는 무시하고 파일 변경만 쓴다', async () => {
    const { m, fire, hook, files } = herdrSetup();
    const run = await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    const status = () => m.list('ws1')[0]?.status;
    expect(status()).toBe('starting');
    await fire('w1:p1', { type: 'status', status: 'blocked' });
    expect(status()).toBe('waiting');
    await fire('w1:p1', { type: 'status', status: 'unknown' });
    expect(status()).toBe('waiting');
    hook(run.runId, { kind: 'status', status: 'idle' });
    hook(run.runId, { kind: 'activity' });
    expect(status()).toBe('waiting');
    hook(run.runId, { kind: 'file', path: 'a.ts', tool: 'Edit' });
    expect(files).toHaveLength(1);
    await fire('w1:p1', { type: 'status', status: 'done' });
    expect(status()).toBe('done');
  });

  it('중지하면 창을 닫고 중지됨, 스스로 끝나면(창에서 사라짐) 종료됨 + 창 정리, 빈 세션은 끈다', async () => {
    let alive = true;
    const { m, fire, calls } = herdrSetup({ inspect: (p) => ({ server: true, pane: { alive: p === 'w1:p1' ? true : alive, status: 'idle' } }) });
    const a = await m.start('ws1', { tool: 'claude', taskTitle: '중지할 작업' });
    const b = await m.start('ws1', { tool: 'claude', taskTitle: '끝날 작업' });
    await m.stop(a.runId);
    alive = false;
    await fire('w1:p2', { type: 'released' });
    await new Promise((r) => setTimeout(r, 0));
    const st = Object.fromEntries(m.list('ws1').map((r) => [r.runId, r.status]));
    expect(st[a.runId]).toBe('stopped');
    expect(st[b.runId]).toBe('exited');
    // 빈 세션인지 볼 때 지금 닫는 창은 빼고 본다(닫기 직후 목록에 남아 있을 수 있다).
    expect(calls).toEqual(
      expect.arrayContaining(['close w1:p1', 'unwatch w1:p1', 'close w1:p2', 'unwatch w1:p2', 'drop cadora-ws1 closing w1:p1', 'drop cadora-ws1 closing w1:p2', `unregister ${a.runId}`, `unregister ${b.runId}`]),
    );
    // 서버를 끄기 전에 Herdr 화면(term1)을 한 번만 끈다(서버가 꺼져 화면이 스스로 끝나면 conhost가 남는다).
    expect(calls.filter((c) => c === 'stop term1')).toHaveLength(1);
    expect(calls.indexOf('stop term1')).toBeGreaterThan(calls.indexOf('drop cadora-ws1 closing w1:p1'));
    await fire('w1:p2', { type: 'status', status: 'working' }); // 끝난 뒤의 이벤트는 무시
    expect(m.list('ws1').find((r) => r.runId === b.runId)?.status).toBe('exited');
  });

  it('Herdr로 띄우지 못하면 이 실행은 node-pty로 띄운다(관찰 수준 hooks)', async () => {
    const { m, spawned } = herdrSetup({ startFails: true });
    const run = await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    expect(run.observe).toBe('hooks');
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.file).not.toBe('herdr.exe');
  });

  it('도는 실행만 저장하고(토큰·환경변수 없음), 다시 켜면 살아 있는 실행은 이어서 구독하고 끝난 실행은 종료됨으로 둔다', async () => {
    const first = herdrSetup();
    await first.m.start('ws1', { tool: 'claude', taskTitle: '오래 걸리는 작업' });
    const saved = first.saves.at(-1)!;
    expect(saved).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toMatch(/tok-secret|sk-x|OPENAI|HOOK/);
    first.m.dispose();
    expect(first.calls).toContain('unwatch w1:p1');

    const base = saved[0] as Record<string, unknown>;
    const gone = { ...base, runId: 'run_000000000002', paneId: 'w1:p7', tabId: 'w1:t7' };
    const deleted = { ...base, runId: 'run_000000000003', wsId: 'ws_deleted', session: 'cadora-ws_deleted' };
    const next = herdrSetup({
      saved: [base, gone, deleted],
      inspect: (p) => (p === 'w1:p1' ? { server: true, pane: { alive: true, status: 'blocked' } } : { server: true, pane: null }),
      hasWs: (id) => id === 'ws1',
    });
    await next.m.restore();
    const list = next.m.list('ws1');
    expect(list.find((r) => r.runId === base['runId'])?.status).toBe('waiting');
    expect(list.find((r) => r.runId === 'run_000000000002')?.status).toBe('exited');
    expect(next.m.list('ws_deleted')).toEqual([]);
    expect(next.calls).toContain('remove cadora-ws_deleted');
    expect(next.watchers.has('w1:p1')).toBe(true);
    expect(next.saves.at(-1)).toHaveLength(1);
    const view = await next.m.view(base['runId'] as string);
    expect(view.termId).toBe('term1');
  });

  const tick = () => new Promise((r) => setTimeout(r, 0));
  const savedRun = (n: number, status = 'idle') => ({
    runId: `run_00000000000${n}`,
    wsId: 'ws1',
    taskTitle: `작업 ${n}`,
    status,
    startedAt: '2026-12-06T00:00:00.000Z',
    lastActivityAt: '2026-12-06T00:00:00.000Z',
    session: 'cadora-ws1',
    paneId: `w1:p${n}`,
    tabId: `w1:t${n}`,
  });
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };

  it('Herdr를 쓸 수 없는 채로 켰다 꺼도 지난 실행 목록을 지우지 않는다(다음에 Herdr로 켜면 이어서 보인다)', async () => {
    const saved = [savedRun(1)];
    const { m, saves } = herdrSetup({ available: false, saved });
    await m.restore();
    await m.dispose();
    expect(saves.at(-1)).toEqual(saved);
  });

  it('워크스페이스 목록을 읽지 못했으면 다시 켤 때 모르는 워크스페이스의 Herdr 세션을 끄지 않고 실행 목록에 남긴다', async () => {
    const saved = [savedRun(1)];
    const { m, calls, saves } = herdrSetup({ saved, hasWs: () => false, wsLoadFailed: true });
    await m.restore();
    expect(calls.filter((c) => c.startsWith('remove'))).toEqual([]);
    await m.dispose();
    expect(saves.at(-1)).toEqual(saved);
  });

  it('다시 켜는 중에 꺼도 아직 Herdr에 묻지 못한 실행은 목록에 남긴다', async () => {
    const g = gate();
    const { m, saves } = herdrSetup({
      saved: [savedRun(1), savedRun(2)],
      inspect: async (p) => {
        if (p === 'w1:p1') await g.p;
        return { server: true, pane: { alive: true, status: 'idle' } };
      },
    });
    const restoring = m.restore();
    await tick();
    await m.dispose();
    expect((saves.at(-1) as Array<{ runId: string }>).map((r) => r.runId).sort()).toEqual(['run_000000000001', 'run_000000000002']);
    g.open();
    await restoring;
  });

  it('다시 켤 때 Herdr에 잠깐 묻지 못하면 종료됨으로 두지 않고, 목록에 남긴 채 조금 있다 다시 묻는다', async () => {
    vi.useFakeTimers();
    try {
      let fail = true;
      const { m, saves, calls } = herdrSetup({
        saved: [savedRun(1, 'working')],
        inspect: () => {
          if (fail) throw new Error('timeout');
          return { server: true, pane: { alive: true, status: 'blocked' } };
        },
      });
      await m.restore();
      expect(m.list('ws1')[0]?.status).toBe('working');
      expect(saves.at(-1)).toHaveLength(1);
      fail = false;
      await vi.advanceTimersByTimeAsync(5000);
      expect(m.list('ws1')[0]?.status).toBe('waiting');
      expect(calls).toContain('watch w1:p1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('구독이 끊긴 뒤(gone) Herdr에 묻지 못해도 조금 있다 다시 묻고 다시 구독한다', async () => {
    vi.useFakeTimers();
    try {
      let fail = false;
      const { m, watchers, calls } = herdrSetup({
        inspect: () => {
          if (fail) throw new Error('timeout');
          return { server: true, pane: { alive: true, status: 'working' } };
        },
      });
      await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
      fail = true;
      watchers.get('w1:p1')!({ type: 'gone' });
      await vi.advanceTimersByTimeAsync(0);
      fail = false;
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls.filter((c) => c === 'watch w1:p1')).toHaveLength(2);
      expect(m.list('ws1')[0]?.status).toBe('working');
    } finally {
      vi.useRealTimers();
    }
  });

  it('끄는 중에는 시작 중인 Herdr 실행을 기다렸다가 저장하고(화면은 열지 않는다), 새 실행은 받지 않는다', async () => {
    const g = gate();
    const { m, saves, spawned } = herdrSetup({ startGate: g.p });
    const starting = m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    await tick();
    const disposing = m.dispose();
    g.open();
    await disposing;
    expect(saves.at(-1)).toEqual([expect.objectContaining({ paneId: 'w1:p1', session: 'cadora-ws1' })]);
    await starting.catch(() => undefined);
    expect(spawned).toHaveLength(0);
    await expect(m.start('ws1', { tool: 'claude', taskTitle: '또' })).rejects.toThrow();
  });

  it('다시 켜는 중에 그 실행을 중지하면 중지됨으로 남고 구독하지 않는다', async () => {
    const g = gate();
    const { m, calls } = herdrSetup({
      saved: [savedRun(1)],
      inspect: async () => {
        await g.p;
        return { server: true, pane: { alive: true, status: 'idle' } };
      },
    });
    const restoring = m.restore();
    await tick();
    await m.stop('run_000000000001');
    g.open();
    await restoring;
    expect(m.list('ws1')[0]?.status).toBe('stopped');
    expect(calls).not.toContain('watch w1:p1');
  });

  it('시작 중에 중지하면 시작이 끝나자마자 그 창을 닫는다', async () => {
    const g = gate();
    const { m, calls } = herdrSetup({ startGate: g.p });
    const starting = m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    await tick();
    const runId = m.list('ws1')[0]!.runId;
    await m.stop(runId);
    g.open();
    await starting;
    await tick();
    expect(m.list('ws1')[0]?.status).toBe('stopped');
    expect(calls).toContain('close w1:p1');
  });

  it('앱이 켜진 채 Herdr 서버가 꺼지면 그 실행은 종료됨, 세션 폴더도 정리한다(다시 시작할 때 지난 창 배치가 살아나지 않게)', async () => {
    const { m, fire, calls } = herdrSetup({ inspect: () => ({ server: false, pane: null }) });
    await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    await fire('w1:p1', { type: 'gone' });
    await tick();
    expect(m.list('ws1')[0]?.status).toBe('exited');
    expect(calls).toContain('drop cadora-ws1 closing w1:p1');
  });

  it('워크스페이스를 지우면 그 Herdr 세션을 끈다', async () => {
    const { m, calls } = herdrSetup();
    await m.start('ws1', { tool: 'claude', taskTitle: '작업' });
    await m.forgetWorkspace('ws1');
    expect(m.list('ws1')).toEqual([]);
    expect(calls).toContain('remove cadora-ws1');
    // Herdr 화면을 먼저 끄고 세션을 끈다
    expect(calls.indexOf('stop term1')).toBeGreaterThan(-1);
    expect(calls.indexOf('stop term1')).toBeLessThan(calls.indexOf('remove cadora-ws1'));
  });
});

describe('Herdr 실행 목록 파일(runs.json)', () => {
  const ok = {
    runId: 'run_0123456789ab',
    wsId: 'ws_0123456789ab',
    taskTitle: '작업',
    status: 'working',
    startedAt: '2026-12-05T00:00:00.000Z',
    lastActivityAt: '2026-12-05T00:00:00.000Z',
    session: 'cadora-ws_0123456789ab',
    paneId: 'w1:p2',
    tabId: 'w1:t2',
  };
  it('저장한 그대로 읽고, 망가진 파일은 빈 목록', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadora-runs-'));
    dirs.push(dir);
    const store = fileRunStore(join(dir, 'herdr', 'runs.json'));
    expect(store.load()).toEqual([]);
    store.save([ok as never]);
    expect(store.load()).toEqual([ok]);
    writeFileSync(join(dir, 'herdr', 'runs.json'), '{ broken');
    expect(store.load()).toEqual([]);
  });
  it('Cadora 세션이 아니거나 모양이 다른 줄은 버린다(다른 Herdr 세션을 끄지 않게)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadora-runs-'));
    dirs.push(dir);
    const file = join(dir, 'runs.json');
    const bad = [
      { ...ok, session: 'my-own-session' },
      { ...ok, wsId: '../x', session: 'cadora-../x' },
      { ...ok, paneId: 'w1:p2; rm' },
      { ...ok, status: 'exited' },
      { ...ok, runId: 42 },
      null,
    ];
    writeFileSync(file, JSON.stringify({ version: 1, runs: [...bad, ok] }));
    expect(fileRunStore(file).load()).toEqual([ok]);
  });
});
