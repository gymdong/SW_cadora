import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

// 네이티브 node-pty·Electron 없이 돈다: 가짜 pty로 출력·종료 순서를 시험이 정한다.
const mock = vi.hoisted(() => {
  type Fake = { pid: number; data: (d: string) => void; exit: (code: number) => void; opts: Record<string, unknown>; disposed: number };
  const ptys: Fake[] = [];
  const events: Array<[string, unknown]> = [];
  const spawn = vi.fn((_file: string, _args: string[], opts: Record<string, unknown>) => {
    const f: Fake = { pid: 1000 + ptys.length, data: () => undefined, exit: () => undefined, opts, disposed: 0 };
    ptys.push(f);
    return {
      // node-pty 1.1.0 내부: 출력 중계 Worker
      _agent: { _conoutSocketWorker: { dispose: () => (f.disposed += 1) } },
      pid: f.pid,
      onData: (cb: (d: string) => void) => (f.data = cb),
      onExit: (cb: (e: { exitCode: number }) => void) => (f.exit = (exitCode) => cb({ exitCode })),
      write: () => undefined,
      resize: () => undefined,
      kill: () => undefined,
    };
  });
  return { ptys, events, spawn };
});
vi.mock('node-pty', () => ({ spawn: mock.spawn }));
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('./events', () => ({ emit: (name: string, payload: unknown) => mock.events.push([name, payload]) }));
vi.mock('node:child_process', async (orig) => ({ ...(await orig<typeof import('node:child_process')>()), execFile: (_f: string, _a: string[], _o: unknown, cb: () => void) => cb() }));

const { Backlog, TerminalManager, KEEP_EXITED_AGENT_TERMINALS } = await import('./terminals');

describe('터미널 최근 출력(Backlog)', () => {
  it('한도 안팎만 보관하고 마지막 출력은 잃지 않는다', () => {
    const b = new Backlog(100);
    for (let i = 0; i < 500; i++) b.push(`${i % 10}`.repeat(7));
    const t = b.text();
    expect(t.length).toBeLessThanOrEqual(100);
    expect(t.endsWith('9'.repeat(7))).toBe(true);
    const big = new Backlog(10);
    big.push('a'.repeat(5));
    big.push('0123456789ABCDEF');
    expect(big.text()).toBe('6789ABCDEF');
  });

  it('아주 작은 조각이 많이 와도 내용은 그대로다', () => {
    const b = new Backlog(1_000_000);
    let all = '';
    for (let i = 0; i < 5000; i++) {
      const s = String.fromCharCode(97 + (i % 26));
      b.push(s);
      all += s;
    }
    expect(b.text()).toBe(all);
  });
});

describe('터미널 관리', () => {
  const spec = (kind: 'shell' | 'agent', wsId = 'ws1') => ({ wsId, title: 't', kind, cwd: tmpdir(), env: {}, file: 'sh', args: [] });

  it('셸이 끝나면 아직 보내지 않은 마지막 출력을 먼저 보내고 종료 표시를 붙인다', () => {
    const m = new TerminalManager();
    const t = m.spawn(spec('shell'));
    const p = mock.ptys.at(-1)!;
    mock.events.length = 0;
    p.data('마지막 줄');
    p.exit(0);
    const data = mock.events.filter(([n]) => n === 'terminal:data').map(([, v]) => (v as { data: string }).data);
    expect(data[0]).toBe('마지막 줄');
    expect(data[1]).toContain('프로세스 종료');
    expect(m.backlog(t.termId)).toMatch(/^마지막 줄[\s\S]*프로세스 종료/);
  });

  it('터미널을 닫거나 셸이 스스로 끝나면 출력 중계 Worker를 끝낸다(node-pty 1.1.0 useConptyDll 누수)', async () => {
    // 가짜 pid로 진짜 프로세스에 신호를 보내지 않게 막는다(macOS·Linux의 killTree는 process.kill을 쓴다).
    const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const m = new TerminalManager();
    const a = m.spawn(spec('shell'));
    const pa = mock.ptys.at(-1)!;
    await m.close(a.termId);
    signal.mockRestore();
    expect(pa.disposed).toBeGreaterThanOrEqual(1);
    m.spawn(spec('shell'));
    const pb = mock.ptys.at(-1)!;
    pb.exit(0);
    expect(pb.disposed).toBe(1);
  });

  it('Windows에서는 들어 있는 ConPTY(useConptyDll)로 띄운다', () => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      new TerminalManager().spawn(spec('shell'));
      expect(mock.ptys.at(-1)!.opts['useConptyDll']).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
    }
  });

  it('끝난 에이전트 터미널은 워크스페이스마다 정해진 수만 남긴다(셸·실행 중인 것은 그대로)', () => {
    const m = new TerminalManager();
    const shell = m.spawn(spec('shell', 'ws9'));
    const ids: string[] = [];
    for (let i = 0; i < KEEP_EXITED_AGENT_TERMINALS + 3; i++) {
      ids.push(m.spawn(spec('agent', 'ws9')).termId);
      mock.ptys.at(-1)!.exit(0);
    }
    const running = m.spawn(spec('agent', 'ws9'));
    const dropped = m.pruneExitedAgents('ws9');
    expect(dropped).toEqual(ids.slice(0, 3));
    const left = m.list('ws9').map((t) => t.termId);
    expect(left).toContain(shell.termId);
    expect(left).toContain(running.termId);
    expect(left.filter((id) => ids.includes(id))).toEqual(ids.slice(3));
  });
});
