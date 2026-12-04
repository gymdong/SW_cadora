// 설치판(배포 빌드) 스모크 점검. Windows·macOS 공통이며 CI(.github/workflows/demo-mac.yml)와 Windows PC에서 쓴다.
// - 빌드에 넣은 팀 서버 주소(CADORA_BUILD_SERVER_URL)로 뜨는지: Client ID 설정 화면이 없고, 로그인 버튼이 서버 응답을 안내 문장으로 보여 준다
// - 터미널(node-pty)이 실제 셸을 띄우고 입출력이 되는지(macOS: spawn-helper 실행 권한·서명 문제를 잡는다)
// - 내장 Node(ELECTRON_RUN_AS_NODE, hook relay용)가 도는지
// 사용자의 실제 프로필은 쓰지 않는다(CADORA_USER_DATA_DIR). 끝나면 띄운 프로세스만 닫고 작업 폴더를 지운다.
// 사용: node apps/desktop/e2e/packaged-smoke.mjs <앱 실행 파일> <빈 작업 폴더> [--server-host <호스트>] [--shot <png 경로>]
//   Windows: release\win-unpacked\Cadora.exe   macOS: <압축 푼 폴더>/Cadora.app/Contents/MacOS/Cadora
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [exe, workDir] = process.argv.slice(2);
const opt = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const serverHost = opt('--server-host');
const shot = opt('--shot');
const WIN = process.platform === 'win32';
const PORT = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line no-control-regex -- 터미널 출력의 ANSI 이스케이프를 지운다
const noAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.error(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`);
  return ok;
};

if (!exe || !workDir) {
  console.error('사용: node packaged-smoke.mjs <앱 실행 파일> <빈 작업 폴더> [--server-host <호스트>] [--shot <png 경로>]');
  process.exit(2);
}
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });

const env = { ...process.env, CADORA_USER_DATA_DIR: join(workDir, 'userdata'), CADORA_WORKSPACES_ROOT: join(workDir, 'workspaces') };
// 빌드에 넣은 서버 주소를 쓰게 한다(실행 환경의 값이 덮어쓰지 않게).
for (const k of ['CADORA_SERVER_URL', 'CADORA_GITHUB_CLIENT_ID', 'CADORA_FAKE_GITHUB', 'ELECTRON_RUN_AS_NODE']) delete env[k];

// ── 내장 Node(hook relay) ──
const node = spawnSync(exe, ['-p', 'process.platform'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 });
check('내장 Node(ELECTRON_RUN_AS_NODE)', node.stdout?.trim() === process.platform, node.stdout?.trim() || node.stderr || node.error?.message);
const relay = process.platform === 'darwin' ? join(dirname(exe), '..', 'Resources', 'hook-relay.cjs') : join(dirname(exe), 'resources', 'hook-relay.cjs');
check('hook relay 스크립트가 앱 리소스에 있음', existsSync(relay));

// ── 앱 실행과 CDP ──
const app = spawn(exe, [`--remote-debugging-port=${PORT}`], { env, stdio: 'ignore' });
let appExited = false;
app.once('exit', () => (appExited = true));

async function connect() {
  for (let i = 0; i < 150 && !appExited; i++) {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).catch(() => []);
    const t = list.find((x) => x.type === 'page' && x.url.startsWith('file://'));
    if (t) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r, j) => {
        ws.addEventListener('open', r, { once: true });
        ws.addEventListener('error', j, { once: true });
      });
      let id = 0;
      const pending = new Map();
      ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        }
      });
      const send = (method, params = {}) => new Promise((r) => {
        const n = ++id;
        pending.set(n, r);
        ws.send(JSON.stringify({ id: n, method, params }));
      });
      const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
      return { ws, send, evaluate };
    }
    await sleep(200);
  }
  return null;
}
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return null;
}

let c;
try {
  c = await connect();
  if (!check('앱 화면 연결(CDP)', !!c, appExited ? '앱이 바로 종료됨' : '')) throw new Error('앱 화면에 연결하지 못했어요');
  check('플랫폼', (await c.evaluate('window.cadora.platform')) === process.platform, await c.evaluate('window.cadora.platform'));

  const page = () => c.evaluate(`document.querySelector('[data-real-page]')?.getAttribute('data-real-page') || null`);
  check('첫 화면은 로그인 화면', (await waitFor(async () => (await page()) === 'auth')) === true, await page());
  const remote = await waitFor(() => c.evaluate(`!document.querySelector('[data-real-setup]') && !!document.querySelector('[data-act="real-auth-start"]')`), 10000);
  check('팀 서버 모드: Client ID 설정 화면이 없음', remote);
  if (serverHost) {
    const note = await c.evaluate(`document.querySelector('.auth-server')?.textContent || ''`);
    check(`빌드에 넣은 서버 주소(${serverHost})를 씀`, note.includes(serverHost), note);
  }

  await c.evaluate(`document.querySelector('[data-act="real-auth-start"]')?.click(), true`);
  const outcome = await waitFor(() => c.evaluate(`(() => {
    const code = document.querySelector('[data-real-code]')?.textContent?.trim();
    if (code) return { kind: 'code', text: code };
    const err = document.querySelector('[data-real-auth-error]')?.textContent?.trim();
    return err ? { kind: 'error', text: err } : null;
  })()`));
  if (!outcome) check('로그인 버튼 → 서버 응답', false, '20초 안에 응답이 화면에 나오지 않음');
  else if (outcome.kind === 'code') check('로그인 버튼 → GitHub 기기 코드(XXXX-XXXX)', /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(outcome.text), outcome.text);
  else check('로그인 버튼 → 안내 문장(오류 종류·코드 없이 다음 할 일)', outcome.text.includes('로그인 없이 이 PC 기능만 쓰기') && !/AuthError|provider_unavailable/.test(outcome.text), outcome.text);
  if (shot) {
    const png = await c.send('Page.captureScreenshot', { format: 'png' });
    if (png.result?.data) writeFileSync(shot, Buffer.from(png.result.data, 'base64'));
  }

  // ── 터미널: 워크스페이스 폴더(한글·공백)에서 셸을 띄우고 입출력 ──
  const dir = join(workDir, '스모크 폴더');
  mkdirSync(dir, { recursive: true });
  const wsId = await c.evaluate(`window.cadora.workspace.create({ name: '스모크', type: '과제', localPath: ${JSON.stringify(dir)} }).then(w => w.id, e => 'ERR ' + e.message)`);
  check('워크스페이스 만들기', typeof wsId === 'string' && !wsId.startsWith('ERR'), wsId);
  const term = await c.evaluate(`window.cadora.terminal.open('${wsId}').then(t => t.termId, e => 'ERR ' + e.message)`);
  check('터미널 열기(node-pty)', typeof term === 'string' && !term.startsWith('ERR'), term);
  const cmd = WIN ? `Write-Output ("CADO" + "RA_" + (40+2))\r` : `echo "CADO""RA_$((40+2))"\r`;
  await sleep(1500);
  await c.evaluate(`window.cadora.terminal.write('${term}', ${JSON.stringify(cmd)}), true`);
  const out = await waitFor(() => c.evaluate(`window.cadora.terminal.backlog('${term}')`).then((b) => (noAnsi(b).includes('CADORA_42') ? noAnsi(b) : null)), 20000);
  check('터미널 입출력', !!out, out ? 'CADORA_42' : noAnsi(await c.evaluate(`window.cadora.terminal.backlog('${term}')`)).slice(-300));
} catch (err) {
  check('예외 없이 끝남', false, err instanceof Error ? err.message : String(err));
} finally {
  await c?.evaluate(`window.close(), true`).catch(() => undefined);
  c?.ws.close();
  if (!appExited) {
    const code = await Promise.race([new Promise((r) => app.once('exit', r)), sleep(10000).then(() => 'timeout')]);
    if (code === 'timeout') app.kill();
  }
  await sleep(500);
  rmSync(workDir, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`RESULT ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
}
