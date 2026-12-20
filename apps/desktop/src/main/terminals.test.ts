import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

// 네이티브 node-pty·Electron 없이 돈다: 가짜 pty로 출력·종료 순서를 시험이 정한다.
const mock = vi.hoisted(() => {
  type Fake = {
    pid: number;
    data: (d: string) => void;
    /** 화면용 onExit(출력 파이프가 닫힐 때) */
    exit: (code: number) => void;
    /** 네이티브 종료 알림(node-pty 1.1.0 내부 `_exitCode`) */
    native: (code: number) => void;
    opts: Record<string, unknown>;
    disposed: number;
    /** pty.kill() 호출 수 */
    killed: number;
  };
  const ptys: Fake[] = [];
  const events: Array<[string, unknown]> = [];
  const spawn = vi.fn((_file: string, _args: string[], opts: Record<string, unknown>) => {
    const f: Fake = { pid: 1000 + ptys.length, data: () => undefined, exit: () => undefined, native: () => undefined, opts, disposed: 0, killed: 0 };
    // node-pty 1.1.0 내부: 출력 중계 Worker, 네이티브 종료 알림
    const agent: { _exitCode?: number; _$onProcessExit: () => void; _conoutSocketWorker: { dispose: () => void } } = {
      _$onProcessExit: () => undefined,
      _conoutSocketWorker: { dispose: () => (f.disposed += 1) },
    };
    f.native = (code) => {
      agent._exitCode = code;
    };
    ptys.push(f);
    return {
      _agent: agent,
      pid: f.pid,
      onData: (cb: (d: string) => void) => (f.data = cb),
      onExit: (cb: (e: { exitCode: number }) => void) => (f.exit = (exitCode) => cb({ exitCode })),
      write: () => undefined,
      resize: () => undefined,
      kill: () => {
        f.killed += 1;
      },
    };
  });
  const execCalls: string[][] = [];
  return { ptys, events, spawn, execCalls };
});
vi.mock('node-pty', () => ({ spawn: mock.spawn }));
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('./events', () => ({ emit: (name: string, payload: unknown) => mock.events.push([name, payload]) }));
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  execFile: (_f: string, a: string[], _o: unknown, cb: () => void) => {
    mock.execCalls.push(a);
    cb();
  },
}));

const { Backlog, TerminalManager, KEEP_EXITED_AGENT_TERMINALS, killTree, nativeExitDelivered } = await import('./terminals');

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
  /** 정한 플랫폼의 동작을 가짜 시계로 시험한다(시험을 돌리는 OS와 관계없이). */
  const onPlatform = async (platform: NodeJS.Platform, fn: () => Promise<void>) => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: platform });
    vi.useFakeTimers();
    try {
      await fn();
    } finally {
      vi.useRealTimers();
      Object.defineProperty(process, 'platform', { value: real });
    }
  };
  /** Windows 동작(taskkill·종료 알림 대기)을 시험한다. */
  const onWindows = (fn: () => Promise<void>) => onPlatform('win32', fn);
  const taskkilled = () => mock.execCalls.map((a) => Number(a[1]));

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

  it('pid가 아직 없으면(0 등) 프로세스 트리 종료 명령을 보내지 않는다(node-pty 1.2.0-beta는 출력 연결 뒤에 pid를 채운다)', async () => {
    const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
    mock.execCalls.length = 0;
    await killTree(0);
    await killTree(-1);
    await killTree(Number.NaN);
    expect(signal).not.toHaveBeenCalled();
    expect(mock.execCalls).toEqual([]);
    signal.mockRestore();
  });

  it('터미널을 닫거나 셸이 스스로 끝나면 출력 중계 Worker를 끝낸다(node-pty 1.1.0 useConptyDll 누수)', async () => {
    // 가짜 pid로 진짜 프로세스에 신호를 보내지 않게 막는다(macOS·Linux의 killTree는 process.kill을 쓴다).
    const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const m = new TerminalManager();
    const a = m.spawn(spec('shell'));
    const pa = mock.ptys.at(-1)!;
    const closing = m.close(a.termId);
    pa.exit(0);
    pa.native(0);
    await closing;
    signal.mockRestore();
    expect(pa.disposed).toBeGreaterThanOrEqual(1);
    m.spawn(spec('shell'));
    const pb = mock.ptys.at(-1)!;
    pb.exit(0);
    expect(pb.disposed).toBe(1);
  });

  it('Windows에서는 들어 있는 ConPTY(useConptyDll)로 띄우고, Herdr 화면(systemConpty)만 기본 ConPTY로 띄운다', () => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const m = new TerminalManager();
      m.spawn(spec('shell'));
      expect(mock.ptys.at(-1)!.opts['useConptyDll']).toBe(true);
      m.spawn({ ...spec('agent'), systemConpty: true });
      expect(mock.ptys.at(-1)!.opts['useConptyDll']).toBeUndefined();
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

  it('새 터미널은 화면이 마지막으로 알려 준 크기로 띄운다(처음에는 100x28)', () => {
    const m = new TerminalManager();
    const a = m.spawn(spec('shell', 'wsS'));
    expect(mock.ptys.at(-1)!.opts).toMatchObject({ cols: 100, rows: 28 });
    m.resize(a.termId, 88, 14);
    m.spawn(spec('agent', 'wsS'));
    expect(mock.ptys.at(-1)!.opts).toMatchObject({ cols: 88, rows: 14 });
    // 없는 터미널 크기는 기억하지 않는다.
    m.resize('term_none', 30, 5);
    m.spawn(spec('shell', 'wsS'));
    expect(mock.ptys.at(-1)!.opts).toMatchObject({ cols: 88, rows: 14 });
  });

  it('터미널이 하나도 없을 때 화면이 알려 준 터미널 자리 크기로 첫 터미널을 띄운다', () => {
    const m = new TerminalManager();
    m.setSize(132, 31);
    const a = m.spawn(spec('shell', 'wsF'));
    expect(mock.ptys.at(-1)!.opts).toMatchObject({ cols: 132, rows: 31 });
    // 화면은 터미널 정보의 크기로 xterm을 시작한다.
    expect(a).toMatchObject({ cols: 132, rows: 31 });
    // 떠 있는 터미널의 크기가 바뀌면 그 크기가 다음 터미널 크기다.
    m.resize(a.termId, 120, 30);
    expect(m.get(a.termId)).toMatchObject({ cols: 120, rows: 30 });
    const b = m.spawn(spec('agent', 'wsF'));
    expect(mock.ptys.at(-1)!.opts).toMatchObject({ cols: 120, rows: 30 });
    expect(b).toMatchObject({ cols: 120, rows: 30 });
  });

  it('node-pty 내부 구조가 없으면(macOS·Linux·다른 버전) 네이티브 종료 알림을 기다리지 않는다', () => {
    const onExit = () => undefined;
    expect(nativeExitDelivered({} as never)).toBe(true);
    expect(nativeExitDelivered({ _agent: {} } as never)).toBe(true);
    expect(nativeExitDelivered({ _agent: { _$onProcessExit: onExit } } as never)).toBe(false);
    expect(nativeExitDelivered({ _agent: { _$onProcessExit: onExit, _exitCode: 0 } } as never)).toBe(true);
  });

  it('Windows: pty.kill()은 셸 종료 알림(화면용·네이티브)이 모두 온 뒤에 부르고, 오지 않으면 1초 뒤에 부른다', () =>
    onWindows(async () => {
      const m = new TerminalManager();
      const a = m.spawn(spec('shell', 'wsK'));
      const pa = mock.ptys.at(-1)!;
      const closingA = m.close(a.termId);
      await vi.advanceTimersByTimeAsync(100);
      expect(taskkilled()).toContain(pa.pid);
      expect(pa.killed).toBe(0);
      pa.exit(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(pa.killed).toBe(0);
      pa.native(0);
      await vi.advanceTimersByTimeAsync(40);
      expect(pa.killed).toBe(1);
      await closingA;

      const b = m.spawn(spec('shell', 'wsK'));
      const pb = mock.ptys.at(-1)!;
      const closingB = m.close(b.termId);
      await vi.advanceTimersByTimeAsync(900);
      expect(pb.killed).toBe(0);
      await vi.advanceTimersByTimeAsync(200);
      expect(pb.killed).toBe(1);
      await closingB;
    }));

  it('Windows: Herdr 화면(기본 ConPTY)은 살아 있을 때 pty.kill()로 먼저 닫고, 끝나지 않을 때만 트리로 끈다', () =>
    onWindows(async () => {
      mock.execCalls.length = 0;
      const m = new TerminalManager();
      const v = m.spawn({ ...spec('agent', 'wsV'), systemConpty: true });
      const pv = mock.ptys.at(-1)!;
      const closing = m.close(v.termId);
      await vi.advanceTimersByTimeAsync(10);
      expect(pv.killed).toBe(1); // 의사 콘솔부터 닫는다(먼저 끝나면 node-pty가 닫지 않아 conhost가 남는다)
      pv.native(0);
      await vi.advanceTimersByTimeAsync(40);
      await closing;
      expect(taskkilled()).not.toContain(pv.pid); // 끝난 pid는 트리로 끄지 않는다

      const w = m.spawn({ ...spec('agent', 'wsV'), systemConpty: true });
      const pw = mock.ptys.at(-1)!;
      const closingW = m.close(w.termId);
      await vi.advanceTimersByTimeAsync(1100);
      await closingW;
      expect(pw.killed).toBe(1);
      expect(taskkilled()).toContain(pw.pid); // 1초 안에 끝나지 않으면 트리로 끈다
    }));

  it('Windows: 같은 터미널을 두 번 끄면(중지 뒤 탭 닫기 등) 이미 끝난 pid·의사 콘솔은 다시 끄지 않는다(그 pid를 다른 프로그램이 쓸 수 있다)', () =>
    onWindows(async () => {
      const m = new TerminalManager();
      const a = m.spawn(spec('agent', 'wsD'));
      const pa = mock.ptys.at(-1)!;
      mock.execCalls.length = 0;
      const stopping = m.stop(a.termId);
      const closing = m.close(a.termId); // 아직 살아 있을 때 두 번째 끄기가 줄에 선다
      await vi.advanceTimersByTimeAsync(10);
      pa.exit(0);
      pa.native(0);
      await vi.advanceTimersByTimeAsync(40);
      await stopping;
      await closing;
      expect(taskkilled().filter((p) => p === pa.pid)).toHaveLength(1);
      expect(pa.killed).toBe(1);

      const v = m.spawn({ ...spec('agent', 'wsD'), systemConpty: true });
      const pv = mock.ptys.at(-1)!;
      const stoppingV = m.stop(v.termId);
      const closingV = m.close(v.termId);
      await vi.advanceTimersByTimeAsync(10);
      pv.native(0);
      pv.exit(0);
      await vi.advanceTimersByTimeAsync(40);
      await stoppingV;
      await closingV;
      expect(pv.killed).toBe(1);
      expect(taskkilled()).not.toContain(pv.pid);
    }));

  it('Windows: 여러 터미널을 한꺼번에 닫아도 하나씩 끈다(앞 터미널을 다 닫은 뒤 다음 셸을 끈다)', () =>
    onWindows(async () => {
      const m = new TerminalManager();
      m.spawn(spec('shell', 'wsO'));
      const p1 = mock.ptys.at(-1)!;
      m.spawn(spec('shell', 'wsO'));
      const p2 = mock.ptys.at(-1)!;
      mock.execCalls.length = 0;
      const closing = m.closeWorkspace('wsO');
      await vi.advanceTimersByTimeAsync(100);
      expect(taskkilled()).toEqual([p1.pid]);
      p1.exit(0);
      p1.native(0);
      await vi.advanceTimersByTimeAsync(40);
      expect(p1.killed).toBe(1);
      expect(taskkilled()).toEqual([p1.pid, p2.pid]);
      p2.exit(0);
      p2.native(0);
      await vi.advanceTimersByTimeAsync(40);
      await closing;
      expect(p2.killed).toBe(1);
      expect(m.list('wsO')).toEqual([]);
    }));

  it('macOS·Linux: 셸 종료를 기다리지 않고 바로 pty.kill()로 끈다(대화형 셸은 SIGTERM을 무시한다)', () =>
    onPlatform('darwin', async () => {
      const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
      try {
        const m = new TerminalManager();
        const a = m.spawn(spec('shell', 'wsU'));
        const pa = mock.ptys.at(-1)!;
        const closing = m.close(a.termId);
        await vi.advanceTimersByTimeAsync(50);
        expect(signal).toHaveBeenCalled();
        expect(pa.killed).toBe(1);
        await closing;
      } finally {
        signal.mockRestore();
      }
    }));

  it('Windows: 앱을 끌 때 모든 터미널의 종료 알림을 기다린 뒤 돌아간다', () =>
    onWindows(async () => {
      const m = new TerminalManager();
      m.spawn(spec('shell', 'wsQ'));
      const p1 = mock.ptys.at(-1)!;
      m.spawn(spec('shell', 'wsQ'));
      const p2 = mock.ptys.at(-1)!;
      let done = false;
      const disposing = m.disposeAll().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(100);
      p1.exit(0);
      p1.native(0);
      // 화면용 알림만 오고 네이티브 알림은 아직이다.
      await vi.advanceTimersByTimeAsync(100);
      p2.exit(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(done).toBe(false);
      p2.native(1);
      await vi.advanceTimersByTimeAsync(40);
      expect(done).toBe(true);
      await disposing;
      expect(m.list('wsQ')).toEqual([]);
    }));

  it('Windows: 앱을 끌 때는 셸 트리를 한꺼번에 먼저 끄고(터미널이 많아도 시간 안에), 트리는 한 번씩만 끈다', () =>
    onWindows(async () => {
      const m = new TerminalManager();
      const ps: Array<(typeof mock.ptys)[number]> = [];
      for (let i = 0; i < 3; i++) {
        m.spawn(spec('shell', 'wsM'));
        ps.push(mock.ptys.at(-1)!);
      }
      mock.execCalls.length = 0;
      const disposing = m.disposeAll();
      await vi.advanceTimersByTimeAsync(10);
      expect([...taskkilled()].sort()).toEqual(ps.map((p) => p.pid).sort());
      for (const p of ps) {
        p.exit(0);
        p.native(0);
      }
      await vi.advanceTimersByTimeAsync(100);
      await disposing;
      expect(taskkilled()).toHaveLength(3);
      expect(m.list('wsM')).toEqual([]);
    }));

  it('Windows: 종료 알림이 끝내 오지 않아도 정해진 시간 안에 앱 종료 정리를 마친다', () =>
    onWindows(async () => {
      const m = new TerminalManager();
      for (let i = 0; i < 4; i++) m.spawn(spec('shell', 'wsR'));
      let done = false;
      const disposing = m.disposeAll(1500).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(1400);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
      await disposing;
      expect(mock.ptys.slice(-4).map((f) => f.killed)).toEqual([1, 1, 1, 1]);
    }));
});

describe('보이지 않는 짧은 실행(runHidden)', () => {
  it('화면 목록에 넣지 않고 종료 코드를 돌려주며, 프로세스 트리는 끄지 않는다(분리해 띄운 서버가 그 아래에 있다)', async () => {
    const tm = new TerminalManager();
    const before = { events: mock.events.length, exec: mock.execCalls.length, ptys: mock.ptys.length };
    const done = tm.runHidden({ file: 'launcher.exe', args: ['x'], cwd: tmpdir(), env: {} });
    const f = mock.ptys[before.ptys]!;
    f.native(0);
    f.exit(0);
    await expect(done).resolves.toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(f.killed).toBe(1); // pty만 닫는다
    expect(f.disposed).toBeGreaterThan(0);
    expect(mock.execCalls.length).toBe(before.exec); // taskkill /T 없음
    expect(mock.events.slice(before.events).filter(([n]) => n === 'terminal:list')).toEqual([]);
    expect(tm.list('')).toEqual([]);
  });

  it('화면용 onExit가 종료 코드 없이 먼저 오면(Windows 경쟁) 네이티브 종료 알림의 코드를 돌려준다', async () => {
    const tm = new TerminalManager();
    const n = mock.ptys.length;
    const done = tm.runHidden({ file: 'launcher.exe', args: [], cwd: tmpdir(), env: {} });
    const f = mock.ptys[n]!;
    f.exit(undefined as unknown as number);
    setTimeout(() => f.native(0), 30);
    await expect(done).resolves.toBe(0);
  });

  it('네이티브 종료 알림도 끝내 없으면 -1(실패로 본다)', async () => {
    const tm = new TerminalManager();
    const n = mock.ptys.length;
    const done = tm.runHidden({ file: 'launcher.exe', args: [], cwd: tmpdir(), env: {} });
    mock.ptys[n]!.exit(undefined as unknown as number);
    await expect(done).resolves.toBe(-1);
  });

  it('시간 안에 끝나지 않으면 실패하고, 앱을 끌 때는 그 pty의 종료 알림까지 기다린다', async () => {
    const tm = new TerminalManager();
    const n = mock.ptys.length;
    await expect(tm.runHidden({ file: 'launcher.exe', args: [], cwd: tmpdir(), env: {} }, 30)).rejects.toThrow();
    const f = mock.ptys[n]!;
    let disposed = false;
    const quit = tm.disposeAll(2000).then(() => (disposed = true));
    await new Promise((r) => setTimeout(r, 100));
    expect(disposed).toBe(false); // 네이티브 종료 알림 전
    f.native(1);
    await quit;
    expect(disposed).toBe(true);
    expect(f.killed).toBe(1);
  });
});
