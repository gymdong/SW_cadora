import { app, BrowserWindow, session, webContents } from 'electron';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { BrowserManager } from '../src/main/browser/manager';
import type { LocalWorkspace } from '@cadora/protocol';

const profile = mkdtempSync(join(tmpdir(), 'cadora-browser-profile-'));
app.setPath('userData', profile);
app.enableSandbox();
app.on('window-all-closed', () => {});
const timer = setTimeout(() => { console.error('browser smoke timeout'); app.exit(1); }, 30000);
void app.whenReady().then(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cadora-browser-test-'));
  const server = createServer((request, response) => { if (request.url?.startsWith('/page')) { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Test</title>'); return; } response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="same.txt"' }); response.end('download'); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('server');
  const url = `http://127.0.0.1:${address.port}/file`;
  const ids = ['6a4fc9e0-a61b-4ff1-aa8e-c5e2c80774b1', 'fe1922ad-6c7a-4dc8-9a61-f71cc7bb38eb'];
  const workspaces: LocalWorkspace[] = ids.map((id, i) => ({ id, name: `ws${i}`, kind: 'personal', type: 'CUSTOM', state: i ? 'background' : 'active', settings: { localPath: dir, downloadDir: join(dir, `${i}`), partition: `persist:ws_${id}`, privateTabs: [], env: [], aiScope: { files: false, tabs: false, terminal: false } } }));
  const win = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await win.loadURL('data:text/html,<html><body>smoke</body></html>');
  await win.webContents.executeJavaScript(`window.errors = []; window.tabChanges = []; window.cadora.on('browser:error', value => window.errors.push(value)); window.cadora.on('browser:tabsChanged', value => window.tabChanges.push(value)); undefined;`);
  const notices: Array<{ wsId: string; fileName: string; savedTo: string }> = [];
  const originalSend = win.webContents.send.bind(win.webContents);
  win.webContents.send = ((channel: string, payload: unknown) => { if (channel === 'download:done') notices.push(payload as typeof notices[number]); originalSend(channel, payload); }) as typeof win.webContents.send;
  const blockedPath = join(dir, 'not-a-directory'); await writeFile(blockedPath, 'file');
  let failSave = false;
  const manager = new BrowserManager(() => win, async () => workspaces, async () => { if (failSave) await writeFile(join(blockedPath, 'tabs'), 'test'); });
  await manager.openTab(ids[0], `http://127.0.0.1:${address.port}/page`); await manager.openTab(ids[1], `http://127.0.0.1:${address.port}/page`);
  const sessions = ids.map(id => session.fromPartition(`persist:ws_${id}`));
  for (const ses of sessions) {
    const contents = webContents.getAllWebContents().find(candidate => candidate.session === ses);
    if (!contents) throw new Error('missing view');
    if (contents.isLoading()) await once(contents, 'did-stop-loading');
  }
  await sessions[0].cookies.set({ url, name: 'isolation', value: 'A' });
  if ((await sessions[1].cookies.get({ url, name: 'isolation' })).length) throw new Error('cookies leaked');
  await sessions[1].cookies.set({ url, name: 'isolation', value: 'B' });
  await sessions[0].cookies.remove(url, 'isolation');
  if ((await sessions[1].cookies.get({ url, name: 'isolation' }))[0]?.value !== 'B') throw new Error('logout affected other workspace');
  async function download(index: number) {
    const completed = new Promise<void>((resolve, reject) => sessions[index].once('will-download', (_event, item) => item.once('done', (_event, state) => state === 'completed' ? resolve() : reject(new Error(`download ${state}`)))));
    sessions[index].downloadURL(url); await completed;
  }
  await download(0); await download(1); await download(0);
  for (const path of [join(dir, '0', 'same.txt'), join(dir, '1', 'same.txt'), join(dir, '0', 'same (1).txt')]) if (await readFile(path, 'utf8') !== 'download') throw new Error('wrong download');
  if (notices.map(n => n.wsId).join(',') !== [ids[0], ids[1], ids[0]].join(',') || notices[1].savedTo !== join(dir, '1', 'same.txt')) throw new Error('wrong download notification');
  workspaces[0].settings.downloadDir = blockedPath; manager.syncWorkspaces(workspaces);
  sessions[0].downloadURL(url);
  const waitForErrors = async (count: number) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const errors = await win.webContents.executeJavaScript('window.errors');
      if (errors.length >= count) return errors;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('missing browser error');
  };
  const downloadErrors = await waitForErrors(1);
  if (JSON.stringify(downloadErrors[0]) !== JSON.stringify({ wsId: ids[0], operation: 'download' })) throw new Error('incorrect download error');
  failSave = true;
  const viewContents = webContents.getAllWebContents().find(contents => contents.session === sessions[1]);
  if (!viewContents) throw new Error('missing view');
  await viewContents.loadURL(`http://127.0.0.1:${address.port}/page?next=1`);
  const tabs = await manager.listTabs(ids[1]);
  if (tabs.private[0]?.url !== `http://127.0.0.1:${address.port}/page?next=1`) throw new Error(`navigation mismatch: ${JSON.stringify(tabs)} ${viewContents.getURL()}`);
  const changes = await win.webContents.executeJavaScript('window.tabChanges');
  if (!changes.some((change: { wsId: string }) => change.wsId === ids[1])) throw new Error('missing tab change event');
  const errors = await waitForErrors(2);
  if (!errors.some((error: { wsId: string; operation: string }) => error.wsId === ids[1] && error.operation === 'save_tabs')) throw new Error('incorrect tab save error');
  server.close(); manager.dispose(); win.destroy(); await rm(dir, { recursive: true, force: true }); await rm(profile, { recursive: true, force: true }); clearTimeout(timer); console.log('Electron partition cookies and downloads passed'); app.exit(0);
}).catch(error => { clearTimeout(timer); console.error(error); app.exit(1); });
