import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HERDR_CONFIG, HerdrError, HerdrRuntime, herdrRequest, looksLikeClaude, mapHerdrStatus, sessionIsIdle, sessionName, socketAddress, type HerdrPaneEvent } from './herdr';

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cadora-herdr-'));
  dirs.push(d);
  return d;
};

/** 줄 단위 JSON으로 답하는 가짜 Herdr 소켓. handler가 돌려준 줄들을 보낸다. Windows는 Herdr처럼 named pipe로 연다. */
function fakeHerdr(handler: (req: { id: string; method: string; params: Record<string, unknown> }, sock: Socket) => unknown[]): Promise<string> {
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\cadora-herdr-test-${randomUUID()}` : join(tmp(), 'h.sock');
  const server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, i)) as { id: string; method: string; params: Record<string, unknown> };
        buf = buf.slice(i + 1);
        for (const line of handler(req, sock)) sock.write(`${JSON.stringify(line)}\n`);
      }
    });
    sock.on('error', () => undefined);
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(path, () => resolve(path)));
}

describe('Herdr 상태와 이름', () => {
  it('API.md §5.3 대응표: blocked는 내 확인 필요, unknown은 상태를 바꾸지 않는다', () => {
    expect(mapHerdrStatus('working')).toBe('working');
    expect(mapHerdrStatus('blocked')).toBe('waiting');
    expect(mapHerdrStatus('done')).toBe('done');
    expect(mapHerdrStatus('idle')).toBe('idle');
    expect(mapHerdrStatus('unknown')).toBeNull();
    expect(mapHerdrStatus(undefined)).toBeNull();
  });

  it('세션은 워크스페이스마다 하나, Windows 소켓은 named pipe 주소로 바꾼다', () => {
    expect(sessionName('ws_0123456789ab')).toBe('cadora-ws_0123456789ab');
    expect(socketAddress('C:\\Users\\u\\AppData\\Roaming\\herdr\\sessions\\s\\herdr.sock', 'win32')).toBe('\\\\.\\pipe\\C:\\Users\\u\\AppData\\Roaming\\herdr\\sessions\\s\\herdr.sock');
    expect(socketAddress('\\\\.\\pipe\\x', 'win32')).toBe('\\\\.\\pipe\\x');
    expect(socketAddress('/Users/u/.config/herdr/sessions/s/herdr.sock', 'darwin')).toBe('/Users/u/.config/herdr/sessions/s/herdr.sock');
  });

  it('창의 프로세스가 Claude Code인지: cmd /c claude·claude·node claude는 맞고, 다시 뜬 셸은 아니다', () => {
    expect(looksLikeClaude({ name: 'cmd.exe', argv: ['C:\\WINDOWS\\system32\\cmd.exe', '/d', '/c', 'claude'] })).toBe(true);
    expect(looksLikeClaude({ name: 'claude.exe' })).toBe(true);
    expect(looksLikeClaude({ name: 'node', argv: ['/usr/local/bin/node', '/usr/local/bin/claude'] })).toBe(true);
    expect(looksLikeClaude({ name: 'powershell.exe', argv: ['C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'] })).toBe(false);
    expect(looksLikeClaude({ name: 'cmd.exe', argv: ['cmd.exe', '/c', 'dir'] })).toBe(false);
    expect(looksLikeClaude({ name: 'node', argv: ['node', 'server.js'] })).toBe(false);
  });

  it('Cadora용 설정은 네트워크 확인(새 버전·감지 규칙)과 소리를 끈다', () => {
    expect(HERDR_CONFIG).toMatch(/^version_check = false$/m);
    expect(HERDR_CONFIG).toMatch(/^manifest_check = false$/m);
    expect(HERDR_CONFIG).toMatch(/^\[ui\.sound\]\nenabled = false$/m);
    expect(HERDR_CONFIG).toMatch(/^onboarding = false$/m);
  });

  it('한글 입력: 실제 커서를 쓰고, Claude Code 창에서는 숨긴 커서 자리도 알린다(조합 창이 입력 자리에 뜨게)', () => {
    expect(HERDR_CONFIG).toMatch(/^\[ui\][^[]*^host_cursor = "native"$/m);
    expect(HERDR_CONFIG).toMatch(/^\[experimental\]\n(?:#.*\n)*reveal_hidden_cursor_for_cjk_ime = true\ncjk_ime_agents = \["claude"\]$/m);
  });

  it('세션이 다 끝났는지: 지금 닫는 창과 Herdr가 스스로 만든 빈 셸(서버 폴더)만 남았으면 끝난 것이다', () => {
    const home = 'C:\\Users\\u\\AppData\\Roaming\\Cadora\\herdr';
    const auto = { pane_id: 'w2:p1', cwd: 'c:\\users\\u\\appdata\\roaming\\cadora\\herdr\\' };
    expect(sessionIsIdle([], [], home, 'win32')).toBe(true);
    expect(sessionIsIdle([{ pane_id: 'w1:p1', agent: 'claude', cwd: 'D:\\proj' }], ['w1:p1'], home, 'win32')).toBe(true);
    expect(sessionIsIdle([{ pane_id: 'w1:p1', agent: 'claude', cwd: 'D:\\proj' }, auto], ['w1:p1'], home, 'win32')).toBe(true);
    // 다른 에이전트 창, 워크스페이스 폴더의 셸(사용자가 연 창), 에이전트가 감지된 서버 폴더 창은 남긴다
    expect(sessionIsIdle([{ pane_id: 'w1:p2', agent: 'claude', cwd: 'D:\\proj' }, auto], ['w1:p1'], home, 'win32')).toBe(false);
    expect(sessionIsIdle([{ pane_id: 'w1:p3', cwd: 'D:\\proj' }], [], home, 'win32')).toBe(false);
    expect(sessionIsIdle([{ ...auto, agent: 'claude' }], [], home, 'win32')).toBe(false);
    // macOS·Linux는 대소문자를 구분한다
    expect(sessionIsIdle([{ pane_id: 'w2:p1', cwd: '/Users/u/Library/cadora/herdr/' }], [], '/Users/u/Library/cadora/herdr', 'darwin')).toBe(true);
    expect(sessionIsIdle([{ pane_id: 'w2:p1', cwd: '/users/u/library/cadora/herdr' }], [], '/Users/u/Library/cadora/herdr', 'darwin')).toBe(false);
  });
});

describe('Herdr 실행 파일 준비', () => {
  const bundle = (version = '0.9.5', exe = 'herdr.exe') => {
    const d = tmp();
    writeFileSync(join(d, 'VERSION'), `${version}\n`);
    writeFileSync(join(d, exe), 'binary');
    mkdirSync(join(d, 'conpty'));
    writeFileSync(join(d, 'conpty', 'conpty.dll'), 'dll');
    return d;
  };

  it('Windows는 userData로 복사해서 실행하고(설치 폴더를 잡지 않게) 설정 파일을 쓴다', () => {
    const data = tmp();
    const rt = new HerdrRuntime({ bundledDir: bundle(), dataDir: data, platform: 'win32' });
    rt.init();
    expect(rt.error).toBeNull();
    expect(rt.available).toBe(true);
    expect(rt.version).toBe('0.9.5');
    expect(existsSync(join(data, 'bin', '0.9.5', 'herdr.exe'))).toBe(true);
    expect(existsSync(join(data, 'bin', '0.9.5', 'conpty', 'conpty.dll'))).toBe(true);
    expect(readFileSync(join(data, 'config.toml'), 'utf8')).toBe(HERDR_CONFIG);
    expect(rt.viewCommand('cadora-ws_x').file).toBe(join(data, 'bin', '0.9.5', 'herdr.exe'));
    expect(rt.viewCommand('cadora-ws_x').env['HERDR_CONFIG_PATH']).toBe(join(data, 'config.toml'));
  });

  it('함께 배포한 Herdr가 없거나 버전 파일이 이상하면 쓰지 않는다(node-pty로 실행)', () => {
    const none = new HerdrRuntime({ bundledDir: join(tmp(), 'missing'), dataDir: tmp(), platform: 'win32' });
    none.init();
    expect(none.available).toBe(false);
    expect(none.error).toMatch(/없어요/);
    const bad = new HerdrRuntime({ bundledDir: bundle('latest'), dataDir: tmp(), platform: 'win32' });
    bad.init();
    expect(bad.available).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('macOS·Linux는 배포 폴더에서 바로 실행하고, 실행 권한이 없으면 쓰지 않는다', () => {
    const b = bundle('0.9.5', 'herdr');
    const rt = new HerdrRuntime({ bundledDir: b, dataDir: tmp(), platform: 'darwin' });
    rt.init();
    expect(rt.available).toBe(false);
    chmodSync(join(b, 'herdr'), 0o755);
    rt.init();
    expect(rt.available).toBe(true);
    expect(rt.viewCommand('s').file).toBe(join(b, 'herdr'));
  });
});

describe('Herdr 소켓', () => {
  it('요청마다 연결해서 같은 id의 응답을 받고, 오류 응답은 코드와 함께 실패한다', async () => {
    const path = await fakeHerdr((req) =>
      req.method === 'ping'
        ? [{ id: 'other', result: { type: 'x' } }, { id: req.id, result: { type: 'pong' } }]
        : [{ id: req.id, error: { code: 'not_found', message: 'pane not found' } }],
    );
    await expect(herdrRequest(path, 'ping')).resolves.toEqual({ type: 'pong' });
    const err = await herdrRequest(path, 'pane.get', { pane_id: 'w1:p9' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HerdrError);
    expect((err as HerdrError).code).toBe('not_found');
  });

  it('창 닫기: 이미 없는 창·작업공간(Herdr의 *_not_found)은 닫힌 것으로 보고, 다른 오류는 알린다', async () => {
    const codes: Record<string, string> = { 'w1:p1': 'pane_not_found', 'w1:p2': 'workspace_not_found', 'w1:p3': 'invalid_request' };
    const path = await fakeHerdr((req) => [{ id: req.id, error: { code: codes[String(req.params['pane_id'])], message: 'x' } }]);
    const rt = new HerdrRuntime({ bundledDir: null, dataDir: tmp() });
    (rt as unknown as { addresses: Map<string, string> }).addresses.set('cadora-ws1', path);
    const ref = (paneId: string) => ({ session: 'cadora-ws1', paneId, tabId: 'w1:t1' });
    await expect(rt.close(ref('w1:p1'))).resolves.toBeUndefined();
    await expect(rt.close(ref('w1:p2'))).resolves.toBeUndefined();
    await expect(rt.close(ref('w1:p3'))).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('응답이 없으면 시간 제한으로 실패한다', async () => {
    const path = await fakeHerdr(() => []);
    await expect(herdrRequest(path, 'ping', {}, 200)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('구독: 이 창의 상태·사라짐·닫힘만 알리고, 끊기면 다시 구독해서 resync를 알린다', async () => {
    let conns = 0;
    let first: Socket | null = null;
    const path = await fakeHerdr((req, sock) => {
      if (req.method !== 'events.subscribe') return [];
      conns++;
      const subs = req.params['subscriptions'] as Array<{ type: string; pane_id?: string }>;
      expect(subs).toContainEqual({ type: 'pane.agent_status_changed', pane_id: 'w1:p2' });
      if (conns === 1) first = sock;
      return [
        { id: req.id, result: { type: 'subscription_started' } },
        ...(conns === 1
          ? [
              { event: 'pane.agent_status_changed', data: { pane_id: 'w1:p9', agent_status: 'working' } },
              { event: 'pane.agent_status_changed', data: { pane_id: 'w1:p2', agent_status: 'blocked' } },
              { event: 'pane_agent_detected', data: { pane_id: 'w1:p2', agent: 'claude' } },
              { event: 'pane_agent_detected', data: { pane_id: 'w1:p2', agent: 'claude', released: true, final_status: 'idle' } },
            ]
          : [{ event: 'pane_closed', data: { pane_id: 'w1:p2', type: 'pane_closed' } }]),
      ];
    });
    const rt = new HerdrRuntime({ bundledDir: null, dataDir: tmp() });
    (rt as unknown as { addresses: Map<string, string> }).addresses.set('cadora-ws1', path);
    const events: HerdrPaneEvent[] = [];
    const stop = rt.watch({ session: 'cadora-ws1', paneId: 'w1:p2', tabId: 'w1:t2' }, (e) => events.push(e));
    const until = async (n: number) => {
      for (let i = 0; i < 100 && events.length < n; i++) await new Promise((r) => setTimeout(r, 20));
    };
    await until(2);
    expect(events).toEqual([{ type: 'status', status: 'blocked' }, { type: 'released' }]);
    (first as Socket | null)?.destroy(); // 서버 쪽에서 끊김 → 다시 구독
    await until(4);
    stop();
    expect(events.slice(2)).toEqual([{ type: 'resync' }, { type: 'closed' }]);
    expect(conns).toBe(2);
  });
});
