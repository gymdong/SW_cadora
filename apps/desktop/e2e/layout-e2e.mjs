// 크기 조절 · 웹페이지만 보기 · 확대 · 외부 앱(VS Code · Discord) 바로 열기 E2E (Windows).
// 사용: 저장소 루트에서 `npm run build` 후
//   개발 빌드: node apps/desktop/e2e/layout-e2e.mjs node_modules\electron\dist\electron.exe apps\desktop <빈 작업 폴더>
//   설치판:   node apps/desktop/e2e/layout-e2e.mjs release\win-unpacked\Cadora.exe apps\desktop <빈 작업 폴더> --packaged
// 실제 VS Code·Discord는 띄우지 않는다. 앱의 LOCALAPPDATA·PATH를 작업 폴더로 돌려 놓고, 그 자리에 인자·환경변수 이름만
// 기록하는 가짜 실행 파일(csc로 컴파일)을 둔다. 실제 사용자 데이터·설치된 앱은 건드리지 않는다.
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [exe, appDir, workDir] = process.argv.slice(2);
const packaged = process.argv.includes('--packaged');
const PORT = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push({ n, ok: !!ok, d }); console.error(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' — ' + JSON.stringify(d)?.slice(0, 300)}`); return ok; };
const skip = (n, why) => { results.push({ n, ok: null, d: why }); console.error(`SKIP ${n} — ${why}`); };
const near = (a, b, tol = 3) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;

rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });

// ── 가짜 VS Code · Discord: 받은 인자, 작업 폴더, 환경변수 이름(값은 JAVA_HOME만)을 launched.jsonl에 적는다 ──
const stubSrc = join(workDir, 'argdump.cs');
copyFileSync(fileURLToPath(new URL('./stubs/argdump.cs', import.meta.url)), stubSrc);
const stubExe = join(workDir, 'argdump.exe');
const csc = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
execFileSync(csc, ['/nologo', '/target:winexe', `/out:${stubExe}`, stubSrc], { stdio: 'pipe' });
const local = join(workDir, 'local');
const vsKnown = join(local, 'Programs', 'Microsoft VS Code');
const vsPath = join(workDir, 'tools', 'VSCode');
const discordDir = join(local, 'Discord');
for (const d of [vsKnown, join(vsPath, 'bin'), discordDir]) mkdirSync(d, { recursive: true });
copyFileSync(stubExe, join(vsKnown, 'Code.exe'));
copyFileSync(stubExe, join(vsPath, 'Code.exe'));
writeFileSync(join(vsPath, 'bin', 'code.cmd'), '@echo off\r\n');
copyFileSync(stubExe, join(discordDir, 'Update.exe'));
const launched = (dir) => (existsSync(join(dir, 'launched.jsonl')) ? readFileSync(join(dir, 'launched.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ── 로컬 웹 페이지 ──
const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<title>page ${req.url}</title><body style="margin:0">ok ${req.url}</body>`); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const WEB = `http://127.0.0.1:${server.address().port}`;

// 앱 환경: 실제 VS Code의 bin 폴더는 PATH에서 빼고 가짜 bin을 넣는다. 사용자 환경 값(JAVA_HOME)은 외부 앱으로 넘어가야 하고,
// Cadora·Node·npm·VS Code·Electron 값은 넘어가면 안 된다.
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'Path';
const cleanPath = String(process.env[pathKey] || '').split(';').filter((p) => p && !/microsoft vs code/i.test(p)).join(';');
const appEnv = {
  ...process.env,
  [pathKey]: `${cleanPath};${join(vsPath, 'bin')}`,
  LOCALAPPDATA: local,
  CADORA_USER_DATA_DIR: join(workDir, 'ud'),
  CADORA_WORKSPACES_ROOT: join(workDir, 'workspaces'),
  JAVA_HOME: 'C:\\fake-jdk',
  CADORA_E2E_MARKER: 'cadora-marker-123',
  NODE_OPTIONS: '--max-old-space-size=4096',
  npm_config_cadora_e2e: 'npm-marker',
  VSCODE_IPC_HOOK_CLI: '\\\\.\\pipe\\cadora-e2e-fake',
  ELECTRON_NO_ATTACH_CONSOLE: '1',
};
delete appEnv.ELECTRON_RUN_AS_NODE;
function launch() {
  // 시험 창이 사용자의 다른 창에 가려지면 Chromium이 창 가림을 계산해 웹 뷰를 hidden으로 만든다(visibilityState).
  // 이 시험은 Cadora가 웹 뷰를 보이고 숨기는 동작만 보므로, 창 배치에 따라 흔들리지 않게 그 계산을 끈다.
  const common = [`--remote-debugging-port=${PORT}`, '--disable-features=CalculateNativeWinOcclusion'];
  const args = packaged ? common : [appDir, ...common];
  return spawn(exe, args, { env: appEnv, stdio: 'ignore' });
}
async function targets() { try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { return []; } }
async function connect(match, tries = 100) {
  let t;
  for (let i = 0; i < tries && !t; i++) { t = (await targets()).find(match); if (!t) await sleep(200); }
  if (!t) return null;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
  let id = 0; const pend = new Map(); const errs = [];
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300)); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable');
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
  const until = async (x, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await ev(x); if (v) return v; await sleep(120); } return null; };
  return { ws, send, ev, until, errs, target: t, close: () => ws.close() };
}
const isApp = (t) => t.type === 'page' && t.url.startsWith('file://');
const click = (c, sel) => c.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const rect = (c, sel) => c.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const lastToast = (c) => c.ev(`[...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).pop() || ''`);
// 웹 뷰(WebContentsView)는 별도 CDP 대상이다. 보이는지·크기는 그 페이지 안에서 잰다.
async function pageInfo(urlPart) {
  const p = await connect((t) => t.type === 'page' && t.url.includes(urlPart), 30);
  if (!p) return null;
  const v = await p.ev(`({ w: innerWidth, h: innerHeight, vis: document.visibilityState, dpr: devicePixelRatio })`);
  p.close();
  return v;
}
async function drag(c, sel, dx, dy, during) {
  const r = await rect(c, sel);
  if (!r) return false;
  const x = r.x + r.w / 2, y = r.y + r.h / 2;
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (dx * i) / 6, y: y + (dy * i) / 6, button: 'left', buttons: 1 }); await sleep(30); }
  if (during) await during();
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + dx, y: y + dy, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(250);
  return true;
}
const key = (c, k, code, vk, modifiers = 0) => (async () => {
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
})();
const sizes = (c) => c.ev(`(() => { const q = (s) => document.querySelector(s); const h = (s) => q(s) ? Math.round(q(s).getBoundingClientRect().height) : null; const w = (s) => q(s) ? Math.round(q(s).getBoundingClientRect().width) : null; return { bottom: h('.rbottom'), card: w('.rbottom > .h-card'), side: w('[data-real-shell] .side'), page: (() => { const r = q('[data-real-slot="page"]')?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null; })(), saved: localStorage.getItem('cadora:layout:v1') }; })()`);

let app = launch();
let c;
// Windows 입력 메시지·창 화면 찍기(stubs/postinput.ps1). 전경 창·마우스 커서는 바꾸지 않는다.
const post = (args) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./stubs/postinput.ps1', import.meta.url)), '-ProcessId', String(app.pid), ...args], { encoding: 'utf8' }).trim(); } catch (e) { return String(e.stdout || e.message).trim(); } };
const shot = (name) => post(['-Shot', join(workDir, '..', `layout-${name}.png`)]);
const WS_NAME = '레이아웃 & 100% 테스트';
const folder = join(workDir, 'workspaces', WS_NAME);
try {
  c = await connect(isApp);
  check('앱 화면 연결', !!c, '');
  if (!c) throw new Error('no app');
  await c.until(`!!document.querySelector('[data-act="real-skip-login"]')`, 15000);
  await click(c, '[data-act="real-skip-login"]');
  const apps = await c.until(`window.CadoraReal.state.info && window.CadoraReal.state.info.apps`, 8000);
  check('설치된 외부 앱 감지(가짜 VS Code·Discord) — 경로는 화면에 오지 않는다', apps && apps.vscode === true && apps.discord === true && !JSON.stringify(apps).includes('\\'), apps);

  // 워크스페이스 만들기(이름에 &·% 포함: 셸을 거치지 않으므로 그대로 폴더 인자로 가야 한다)
  await click(c, '[data-act="real-create-open"]');
  await c.until(`!!document.querySelector('#r-name')`);
  await c.ev(`(() => { const el = document.querySelector('#r-name'); el.value = ${JSON.stringify(WS_NAME)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await click(c, '[data-act="real-create-submit"]');
  check('워크스페이스 생성', await c.until(`document.querySelector('.home h1')?.textContent.includes(${JSON.stringify(WS_NAME)})`, 8000) && existsSync(folder), '');

  // ── 1. VS Code · Discord 바로 열기 ──
  await click(c, '[data-act="real-app"][data-app="vscode"]');
  await c.until(`[...document.querySelectorAll('#toasts .toast')].some(t => t.textContent.includes('VS Code에서'))`, 6000);
  let vs = launched(vsKnown);
  for (let i = 0; i < 20 && !vs.length; i++) { await sleep(200); vs = launched(vsKnown); }
  check('VS Code 버튼 → 설치 위치의 Code.exe를 워크스페이스 폴더 인자 하나로 실행', vs.length === 1 && vs[0].args.length === 1 && vs[0].args[0] === folder, vs[0]?.args);
  const names = (vs[0]?.names || []).map((n) => n.toLowerCase());
  check('외부 앱에 사용자 환경(JAVA_HOME)은 넘기고', vs[0]?.javaHome === 'C:\\fake-jdk', vs[0]?.javaHome);
  const leaked = names.filter((n) => /^(cadora_|npm_|electron_|vscode_)/.test(n) || n === 'node_options');
  check('Cadora·npm·Electron·VS Code·NODE_OPTIONS 값은 넘기지 않는다', vs.length === 1 && leaked.length === 0, leaked);
  check('VS Code 성공 알림', (await lastToast(c)).includes('VS Code에서'), await lastToast(c));

  await click(c, '[data-act="real-app"][data-app="discord"]');
  let dc = launched(discordDir);
  for (let i = 0; i < 20 && !dc.length; i++) { await sleep(200); dc = launched(discordDir); }
  check('Discord 버튼 → Update.exe --processStart Discord.exe', dc.length === 1 && JSON.stringify(dc[0].args) === JSON.stringify(['--processStart', 'Discord.exe']), dc[0]?.args);

  renameSync(join(vsKnown, 'Code.exe'), join(vsKnown, 'Code.exe.off'));
  await click(c, '[data-act="real-app"][data-app="vscode"]');
  let vp = launched(vsPath);
  for (let i = 0; i < 20 && !vp.length; i++) { await sleep(200); vp = launched(vsPath); }
  check('설치 위치에 없으면 PATH의 bin\\code.cmd 옆 Code.exe(code.cmd는 실행하지 않음)', vp.length === 1 && vp[0].args[0] === folder, vp[0]?.args);

  renameSync(join(vsPath, 'Code.exe'), join(vsPath, 'Code.exe.off'));
  await click(c, '[data-act="real-app"][data-app="vscode"]');
  const notInstalled = await c.until(`(() => { const t = [...document.querySelectorAll('#toasts .toast')].pop(); return t && t.textContent.includes('설치돼 있지 않아요') && t.querySelector('button')?.textContent === '설치 페이지 열기'; })()`, 5000);
  check('VS Code가 없으면 설치 안내(설치 페이지 열기 버튼)', notInstalled, await lastToast(c));

  // ── 2. 크기 조절 ──
  await c.ev(`(() => { const el = document.querySelector('input[id^="real-addr-"]'); el.focus(); el.value = ${JSON.stringify(WEB + '/layout')}; el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
  check('웹페이지 탭 열림', await c.until(`[...document.querySelectorAll('.tb[data-act="real-tab"]')].some(b => b.textContent.includes('page /layout'))`, 8000), '');
  await sleep(600);
  const s0 = await sizes(c);
  const p0 = await pageInfo('/layout');
  check('기본 크기(아래 330 · 오른쪽 카드 300 · 사이드바 276)', s0.bottom === 330 && s0.card === 300 && s0.side === 276, s0);
  check('웹 뷰가 웹페이지 자리와 같은 크기로 보임', p0 && p0.vis === 'visible' && near(p0.w, s0.page.w) && near(p0.h, s0.page.h), { p0, page: s0.page });

  // 창 높이에 따라 아래 영역의 최대값이 다르다. 먼저 끝까지 끌어 최대값을 잰 뒤 그 안에서 확인한다.
  let midDrag = null;
  await drag(c, '[data-split="bottom"]', 0, -2000, async () => {
    midDrag = { cls: await c.ev(`document.body.classList.contains('rsplitting')`), page: await pageInfo('/layout') };
  });
  check('끄는 동안 웹 뷰를 숨기고 안내를 보인다(웹페이지가 마우스를 가져가지 않게)', midDrag && midDrag.cls === true && midDrag.page && midDrag.page.vis === 'hidden', midDrag);
  const sMax = await sizes(c);
  const maxB = sMax.bottom;
  check('끝까지 끌어도 웹페이지 영역은 130px 이상 남는다', sMax.page && sMax.page.h >= 130 && maxB > 330, sMax);
  await drag(c, '[data-split="bottom"]', 0, 3000);
  check('아래 영역은 140px 아래로 줄지 않는다', (await sizes(c)).bottom === 140, await sizes(c));
  await c.ev(`document.querySelector('[data-split="bottom"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
  await sleep(200);
  check('두 번 클릭 → 기본 높이 330', (await sizes(c)).bottom === 330, await sizes(c));
  const want1 = Math.min(390, maxB);
  await drag(c, '[data-split="bottom"]', 0, -60);
  const s1 = await sizes(c);
  const p1 = await pageInfo('/layout');
  check(`웹페이지/터미널 경계 위로 60px → 아래 영역 ${want1}`, s1.bottom === want1, s1);
  check('놓으면 웹 뷰가 새 자리 크기로 다시 보임', p1 && p1.vis === 'visible' && near((p1.h * p1.dpr) / (await c.ev('devicePixelRatio')), s1.page.h) && near((p1.w * p1.dpr) / (await c.ev('devicePixelRatio')), s1.page.w), { p1, page: s1.page });
  check('터미널(xterm)이 새 자리에 맞춰짐', await c.until(`(() => { const o = document.querySelector('.real-term-overlay'), s = document.querySelector('[data-real-slot="term"]'); if (!o || !s) return false; const a = o.getBoundingClientRect(), b = s.getBoundingClientRect(); return Math.abs(a.top - b.top) < 2 && Math.abs(a.height - b.height) < 2 && Math.abs(a.width - b.width) < 2; })()`), '');

  await drag(c, '[data-split="card"]', -100, 0);
  await drag(c, '[data-split="side"]', 60, 0);
  const s2 = await sizes(c);
  check('오른쪽 카드 경계 왼쪽으로 100px → 400, 사이드바 오른쪽으로 60px → 336', s2.card === 400 && s2.side === 336, s2);
  check('터미널 폭도 따라감', await c.until(`(() => { const o = document.querySelector('.real-term-overlay'), s = document.querySelector('[data-real-slot="term"]'); const a = o.getBoundingClientRect(), b = s.getBoundingClientRect(); return Math.abs(a.width - b.width) < 2 && Math.abs(a.left - b.left) < 2; })()`), '');

  shot('normal');
  const want2 = Math.min(want1 + 16, maxB);
  await c.ev(`document.querySelector('[data-split="bottom"]').focus(), true`);
  await key(c, 'ArrowUp', 'ArrowUp', 38);
  await sleep(200);
  check(`키보드: 경계에 초점 + ↑ → ${want2}`, (await sizes(c)).bottom === want2, await sizes(c));
  await c.ev(`document.querySelector('[data-split="card"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
  await sleep(200);
  const s3 = await sizes(c);
  check('두 번 클릭 → 기본 크기(카드 300)', s3.card === 300, s3);
  const saved = JSON.parse(s3.saved || '{}');
  check('크기는 이 PC에 저장(localStorage)', saved.bottom === want2 && saved.side === 336 && saved.card === undefined, s3.saved);

  // ── 3. 확대 · 축소 ──
  const mainDpr = await c.ev(`devicePixelRatio`);
  const dip = (p) => (p ? { w: Math.round((p.w * p.dpr) / mainDpr), h: Math.round((p.h * p.dpr) / mainDpr) } : null);
  const base = await pageInfo('/layout');
  await click(c, '[data-act="real-zoom"][data-z="in"]');
  check('+ 버튼 → 110%', await c.until(`document.querySelector('.rzoom-v')?.textContent === '110%'`), await c.ev(`document.querySelector('.rzoom-v')?.textContent`));
  const z1 = await pageInfo('/layout');
  check('웹페이지가 실제로 확대됨(CSS 폭 ÷ 1.1)', z1 && near(z1.w, base.w / 1.1, 3), { base, z1 });
  await click(c, '[data-act="real-zoom"][data-z="out"]');
  await click(c, '[data-act="real-zoom"][data-z="out"]');
  check('− 버튼 두 번 → 90%', await c.until(`document.querySelector('.rzoom-v')?.textContent === '90%'`), await c.ev(`document.querySelector('.rzoom-v')?.textContent`));
  await click(c, '[data-act="real-zoom"][data-z="reset"]');
  check('100% 버튼 → 100%', await c.until(`document.querySelector('.rzoom-v')?.textContent === '100%'`), await c.ev(`document.querySelector('.rzoom-v')?.textContent`));
  const pg = await connect((t) => t.type === 'page' && t.url.includes('/layout'), 30);
  const r0 = await rect(c, '[data-real-slot="page"]');
  await pg.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 50, y: 50, deltaX: 0, deltaY: -120, modifiers: 2 });
  if (await c.until(`document.querySelector('.rzoom-v')?.textContent === '110%'`, 2500)) {
    check('웹페이지 위에서 Ctrl + 휠 → 110%', true, '');
    await click(c, '[data-act="real-zoom"][data-z="reset"]');
    await c.until(`document.querySelector('.rzoom-v')?.textContent === '100%'`);
  } else skip('웹페이지 위에서 Ctrl + 휠', 'CDP로 보낸 휠은 Electron의 zoom-changed까지 가지 않았다(실제 휠은 수동 확인 필요)');

  // ── 4. 웹페이지만 보기 ──
  await click(c, '[data-act="real-web-focus"]');
  const f1 = await c.until(`document.querySelector('.win.web-focus') && ({ rail: getComputedStyle(document.querySelector('.rail')).display, bottom: !!document.querySelector('.rbottom'), head: !!document.querySelector('.home .h-head'), top: getComputedStyle(document.querySelector('.top')).display, toastTop: getComputedStyle(document.querySelector('#toasts')).top })`);
  check('크게 보기 → 레일·사이드바·제목·터미널을 숨김', f1 && f1.rail === 'none' && f1.top === 'none' && !f1.bottom && !f1.head, f1);
  check('웹페이지만 보는 중에는 알림을 위쪽에 띄운다(웹 뷰에 가리지 않게)', f1 && f1.toastTop === '8px', f1);
  await sleep(400);
  shot('focus');
  const fp = dip(await pageInfo('/layout'));
  const winW = await c.ev(`innerWidth`);
  check('웹 뷰가 창 폭 거의 전체를 씀', fp && fp.w >= winW - 24, { fp, winW });
  await pg.ev(`window.__esc = 0, addEventListener('keydown', (e) => { if (e.key === 'Escape') window.__esc++; }), true`);
  await key(pg, 'Escape', 'Escape', 27);
  await sleep(300);
  check('웹페이지 안에서 누른 Esc는 웹페이지가 받고 크게 보기는 그대로', (await pg.ev(`window.__esc`)) === 1 && !!(await c.ev(`!!document.querySelector('.win.web-focus')`)), '');
  // F11은 main이 before-input-event로 가로챈다. CDP 키는 그 단계를 건너뛰므로 Windows 메시지(PostMessage)로 보낸다.
  const pr = await rect(c, '[data-real-slot="page"]');
  const px = Math.round((pr.x + pr.w / 2) * mainDpr), py = Math.round((pr.y + pr.h / 2) * mainDpr);
  const posted = post(['-Activate', '-ClickX', String(px), '-ClickY', String(py), '-VKey', '122', '-Scan', '87']);
  const pageF11 = await c.until(`!document.querySelector('.win.web-focus') && !!document.querySelector('.rbottom')`, 4000);
  check('웹페이지를 누른 뒤 실제 F11 키 → 원래 화면(웹페이지 안에서도 Cadora 단축키)', posted === 'OK' && pageF11, posted);
  post(['-VKey', '122', '-Scan', '87']);
  check('웹페이지에 초점이 있는 채로 다시 F11 → 웹페이지만 보기', await c.until(`!!document.querySelector('.win.web-focus')`, 4000), '');
  const tb = await rect(c, '.tabbar .sync');
  post(['-ClickX', String(Math.round((tb.x + 4) * mainDpr)), '-ClickY', String(Math.round((tb.y + tb.h / 2) * mainDpr)), '-VKey', '122', '-Scan', '87', '-Deactivate']);
  check('앱 화면(탭 줄)을 누른 뒤 실제 F11 → 원래 화면', await c.until(`!document.querySelector('.win.web-focus')`, 4000), '');
  await click(c, '[data-act="real-web-focus"]');
  await c.until(`!!document.querySelector('.win.web-focus')`, 3000);
  await c.ev(`document.activeElement && document.activeElement.blur && document.activeElement.blur(), true`);
  await key(c, 'Escape', 'Escape', 27);
  check('앱 화면에서 Esc → 원래 화면', await c.until(`!document.querySelector('.win.web-focus')`, 4000), '');
  pg.close();
  await sleep(400);
  const pBack = dip(await pageInfo('/layout'));
  const sBack = await sizes(c);
  check('돌아오면 웹 뷰가 원래 자리로', pBack && near(pBack.h, sBack.page.h) && near(pBack.w, sBack.page.w) && near(sBack.page.h, Math.round(r0.h)), { pBack, page: sBack.page, before: r0 });

  // ── 5. 시연 화면의 VS Code·Discord 버튼도 실제로 연다(폴더 없이) ──
  renameSync(join(vsKnown, 'Code.exe.off'), join(vsKnown, 'Code.exe'));
  await click(c, '[data-act="menu"][data-m="real-account"]');
  await c.until(`!!document.querySelector('[data-act="real-sim-on"]')`);
  await click(c, '[data-act="real-sim-on"]');
  await c.until(`!!document.querySelector('[data-act="vscode"]')`, 5000);
  await click(c, '[data-act="vscode"]');
  let vs2 = launched(vsKnown);
  for (let i = 0; i < 20 && vs2.length < 2; i++) { await sleep(200); vs2 = launched(vsKnown); }
  check('시연 화면 VS Code 버튼 → 가짜 폴더 없이 VS Code만 실행', vs2.length === 2 && vs2[1].args.length === 0, vs2.map((x) => x.args));
  await click(c, '[data-act="real-sim-off"]');

  // ── 6. 설치판 보안: 앱 메뉴가 없다(숨은 메뉴의 단축키로 개발자 도구·새로고침을 열 수 없다) ──
  // CDP로 보낸 키는 메뉴 단축키까지 가지 않아서 증거가 되지 않는다. 대신 Alt를 실제 Windows 메시지로 눌렀다 뗀다:
  // 메뉴가 있으면(개발 빌드, autoHideMenuBar) 메뉴 줄이 나타나 화면 높이가 줄고, 메뉴가 없으면(설치판) 그대로다.
  const h0 = await c.ev('innerHeight');
  const altOk = post(['-Activate', '-SysKey', '18']);
  await sleep(800);
  const h1 = await c.ev('innerHeight');
  if (packaged) check('설치판: 앱 메뉴 없음 — Alt를 눌러도 메뉴 줄이 생기지 않음(숨은 메뉴 단축키 없음)', altOk === 'OK' && h1 === h0, { altOk, h0, h1 });
  else check('개발 빌드(대조군): 기본 메뉴가 있어 Alt를 누르면 메뉴 줄이 생김', altOk === 'OK' && h1 < h0, { altOk, h0, h1 });
  if (h1 < h0) { post(['-SysKey', '18']); await sleep(600); }
  post(['-Deactivate']);

  check('화면 예외 없음', c.errs.length === 0, c.errs.slice(0, 3));

  // ── 7. 다시 켜도 크기 유지 ──
  await c.ev('window.close(), true').catch(() => {});
  c.close();
  await sleep(3000);
  try { app.kill(); } catch {}
  await sleep(800);
  app = launch();
  c = await connect(isApp);
  // "로그인 없이"는 이 PC에 기억한다: 다시 켜면 로그인 화면 없이 바로 작업공간이다.
  const wsBack = await c.until(`!!document.querySelector('[data-act="real-ws"]')`, 15000);
  check('다시 켜면 "로그인 없이"를 기억해 로그인 화면 없이 작업공간', wsBack && !(await c.ev(`!!document.querySelector('[data-act="real-skip-login"]')`)), await c.ev(`document.querySelector('[data-real-page]')?.getAttribute('data-real-page') || null`));
  await click(c, '[data-act="real-ws"]');
  await c.until(`!!document.querySelector('.rbottom')`, 8000);
  await sleep(500);
  const s5 = await sizes(c);
  check(`앱을 다시 켜도 크기 유지(아래 ${want2} · 사이드바 336 · 카드 기본 300)`, s5.bottom === want2 && s5.side === 336 && s5.card === 300, s5);
  const p5 = await pageInfo('/layout');
  const dpr5 = await c.ev(`devicePixelRatio`);
  check('다시 켠 뒤에도 웹 뷰가 웹페이지 자리에 맞음', p5 && p5.vis === 'visible' && near((p5.h * p5.dpr) / dpr5, s5.page.h) && near((p5.w * p5.dpr) / dpr5, s5.page.w), { p5, page: s5.page });
} catch (e) {
  check('예외', false, String(e).slice(0, 400));
}
try { await c?.ev('window.close(), true'); } catch {}
await sleep(2500);
try { app.kill(); } catch {}
server.close();
console.log(JSON.stringify({ passed: results.filter((r) => r.ok === true).length, failed: results.filter((r) => r.ok === false).length, skipped: results.filter((r) => r.ok === null).length, fails: results.filter((r) => r.ok === false) }));
