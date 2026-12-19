import { app, BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WorkspaceStore } from '../src/main/workspace/store';
import { registerWorkspaceIpc } from '../src/main/workspace/ipc';
import { BrowserManager } from '../src/main/browser/manager';
import { registerBrowserIpc } from '../src/main/browser/ipc';

const dir = process.env.CADORA_SMOKE_PROFILE ?? mkdtempSync(join(tmpdir(), 'cadora-ipc-profile-'));
const child = process.env.CADORA_SMOKE_RESTART === '1';
app.setPath('userData', dir); app.enableSandbox(); app.on('window-all-closed', () => {});
const timeout = setTimeout(() => { console.error('workspace browser IPC timeout'); app.exit(1); }, 30000);
void app.whenReady().then(async () => {
  let store = new WorkspaceStore(join(dir, 'workspaces.json'));
  const win = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const manager = new BrowserManager(() => win, () => store.list(), (id, tabs) => store.update(id, { settings: { privateTabs: tabs } }));
  if (child) {
    const workspaces = await store.list();
    const team = await store.findTeam('team-restart');
    if (!team || team.kind !== 'team' || team.settings.localPath !== dir || team.id === team.remoteId) throw new Error('team restart mismatch');
    const restored = await manager.listTabs(workspaces[1].id);
    if (restored.private.length !== 1 || restored.private[0].url !== 'https://example.invalid/') throw new Error('tab restart mismatch');
    await manager.closeTab(workspaces[1].id, restored.private[0].id);
    manager.dispose(); win.destroy(); clearTimeout(timeout); app.exit(0); return;
  }
  registerWorkspaceIpc(store, () => win, async () => manager.syncWorkspaces(await store.list()));
  registerBrowserIpc(manager, () => win);
  await win.loadURL('data:text/html,<html><body>smoke</body></html>');
  const result = await win.webContents.executeJavaScript(`(async () => {
    const settings = { localPath: 'C:/test', downloadDir: 'C:/test/자료', partition: '', privateTabs: [], env: [], aiScope: { tabs: false, files: false, terminal: false } };
    const a = await window.cadora.workspace.create({ name: 'A', type: 'CUSTOM', settings });
    const b = await window.cadora.workspace.create({ name: 'B', type: 'CUSTOM', settings });
    await window.cadora.workspace.activate(b.id);
    const tab = await window.cadora.browser.openTab(b.id, 'https://example.invalid/');
    await window.cadora.browser.showView(b.id, tab.id, { x: 0, y: 0, width: 200, height: 200 });
    const list = await window.cadora.browser.listTabs(b.id);
    await window.cadora.workspace.activate(a.id);
    const blockedBackground = await window.cadora.browser.showView(b.id, tab.id, { x: 0, y: 0, width: 200, height: 200 }).then(() => false, e => e.code === 'invalid_input');
    await window.cadora.workspace.activate(b.id);
    const rejected = await window.cadora.browser.openTab(b.id, 'file:///etc/passwd').then(() => false, e => e.code === 'invalid_input');
    return { count: list.private.length, rejected, blockedBackground, states: (await window.cadora.workspace.list()).map(w => w.state) };
  })()`);
  if (result.count !== 1 || !result.rejected || !result.blockedBackground || result.states.join(',') !== 'background,active') throw new Error('IPC result mismatch');
  store = new WorkspaceStore(join(dir, 'workspaces.json'));
  if ((await store.list()).map(w => w.state).join(',') !== 'background,active') throw new Error('storage reload mismatch');
  const [a, b] = await store.list();
  await store.activate(a.id); manager.syncWorkspaces(await store.list());
  await win.loadFile(join(__dirname, '../renderer/index.html'));
  await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const check = () => document.querySelectorAll('li').length === 2 ? resolve(true) : Date.now() > deadline ? reject(new Error('workspace UI timeout')) : setTimeout(check, 25);
    check();
  })`);
  win.webContents.send('download:done', { wsId: b.id, fileName: 'background.txt', savedTo: 'test/background.txt' });
  const uiNotice = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const item = [...document.querySelectorAll('li')].find(element => element.querySelector('strong')?.textContent === 'B');
    item.querySelector('button').click();
    const deadline = Date.now() + 5000;
    const check = () => document.body.textContent.includes('background.txt: test/background.txt') ? resolve(true) : Date.now() > deadline ? reject(new Error('background download notice missing')) : setTimeout(check, 25);
    check();
  })`);
  if (!uiNotice) throw new Error('background notice mismatch');
  await store.linkTeam({ remoteId: 'team-restart', name: 'Team', type: 'CUSTOM', localPath: dir });
  manager.dispose(); win.destroy();
  const restart = spawnSync(process.execPath, [__filename], { env: { ...process.env, CADORA_SMOKE_PROFILE: dir, CADORA_SMOKE_RESTART: '1' }, encoding: 'utf8', timeout: 30000 });
  if (restart.status !== 0) throw new Error(`restart failed: ${restart.stderr}`);
  if ((await store.list())[1].settings.privateTabs.length !== 0) throw new Error('closed tab persisted');
  await rm(dir, { recursive: true, force: true }); clearTimeout(timeout); console.log('workspace and browser sandbox IPC passed'); app.exit(0);
}).catch(error => { clearTimeout(timeout); console.error(error); app.exit(1); });
