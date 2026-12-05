import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// agents.ts → workspaces.ts가 electron을 불러온다. 이 시험은 Electron 없이 돈다.
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));

const { AgentManager, excludeFromGit, findGitExclude, gitignoreLiteral } = await import('./agents');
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
