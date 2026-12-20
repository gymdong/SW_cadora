import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TeamClient } from './team/client';
import { SafeSessionStore } from './team/session-store';
import { TeamAuth } from './team/auth';
import { isAllowedAppNavigation, isExternalHttpUrl, isTrustedAppSender } from './security';
import { InviteLinkQueue } from './team/invite-links';
import { chooseInviteFolder } from './team/invite-folder';
import { registerInviteAcceptance } from './team/invite-handlers';

// 모든 renderer(앱 화면, 이후 워크스페이스 브라우저 뷰 포함)를 샌드박스로 띄운다. app ready 전에 불러야 한다.
app.enableSandbox();

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const inviteLinks = new InviteLinkQueue();
let showApp = () => {};
for (const argument of process.argv) inviteLinks.receive(argument);
app.on('open-url', (event, url) => { event.preventDefault(); inviteLinks.receive(url); showApp(); });
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
else app.on('second-instance', (_event, argv) => { for (const argument of argv) inviteLinks.receive(argument); showApp(); });
if (app.isPackaged) app.setAsDefaultProtocolClient('cadora');

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Cadora',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => win.show());

  // 새 창은 만들지 않는다. http·https 링크만 기본 브라우저로 넘긴다.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // 앱 화면 창은 다른 페이지로 이동하지 않는다(개발 서버 새로고침만 허용).
  win.webContents.on('will-navigate', (event) => {
    if (isAllowedAppNavigation(event.url, devServerUrl)) return;
    event.preventDefault();
    if (isExternalHttpUrl(event.url)) void shell.openExternal(event.url);
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

if (primaryInstance) void app.whenReady().then(() => {
  let mainWindow: BrowserWindow | null = null;
  const openMainWindow = () => {
    mainWindow = createMainWindow();
    mainWindow.webContents.on('did-start-loading', () => inviteLinks.pause());
    mainWindow.on('closed', () => { inviteLinks.pause(); mainWindow = null; });
  };
  showApp = () => {
    if (!mainWindow) openMainWindow();
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show(); mainWindow?.focus();
  };
  const serverUrl = process.env['CADORA_SERVER_URL'] ?? 'http://127.0.0.1:8080';
  const store = new SafeSessionStore(join(app.getPath('userData'), 'team-session.enc'), new URL(serverUrl).origin, safeStorage);
  const auth = new TeamAuth(serverUrl, (status) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('team:authChanged', status);
  }, store);
  const team = new TeamClient(auth);
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!isTrustedAppSender(event.sender, frame, frame?.url ?? '', mainWindow?.webContents ?? null, mainWindow?.webContents.mainFrame ?? null, pathToFileURL(join(__dirname, '../renderer/index.html')).href, devServerUrl)) throw new Error('허용되지 않은 요청입니다.');
  };
  // PR #62 supplies the workspace store and refresh callback; fail before server access until then.
  registerInviteAcceptance((channel, listener) => ipcMain.handle(channel, listener), trusted, null, async () => {});
  ipcMain.handle('team:login', async (event) => {
    trusted(event);
    const result = await auth.login();
    await shell.openExternal(result.verificationUri);
    return result;
  });
  ipcMain.handle('team:me', (event) => { trusted(event); return auth.me(); });
  ipcMain.handle('team:logout', (event) => { trusted(event); return auth.logout(); });
  ipcMain.handle('team:createRemoteWorkspace', (e, input) => { trusted(e); return team.createRemoteWorkspace(input); });
  ipcMain.handle('team:listRemoteWorkspaces', (e) => { trusted(e); return team.listRemoteWorkspaces(); });
  ipcMain.handle('team:listMembers', (e, ws) => { trusted(e); return team.listMembers(ws); });
  ipcMain.handle('team:updateMemberRole', (e, ws, user, role) => { trusted(e); return team.updateMemberRole(ws, user, role); });
  ipcMain.handle('team:removeMember', (e, ws, user) => { trusted(e); return team.removeMember(ws, user); });
  ipcMain.handle('team:listInvites', (e, ws) => { trusted(e); return team.listInvites(ws); });
  ipcMain.handle('team:revokeInvite', (e, id) => { trusted(e); return team.revokeInvite(id); });
  ipcMain.handle('team:invite', (e, ws, role) => { trusted(e); return team.invite(ws, role); });
  ipcMain.handle('team:previewInvite', (e, code) => { trusted(e); return team.previewInvite(code); });
  ipcMain.handle('team:chooseInviteFolder', (e) => {
    trusted(e);
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('창을 확인할 수 없습니다.');
    const parent = mainWindow;
    return chooseInviteFolder(() => dialog.showOpenDialog(parent, { properties: ['openDirectory'] }));
  });
  ipcMain.handle('team:inviteListenerReady', (e) => {
    trusted(e);
    inviteLinks.ready((code) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('team:inviteReceived', code);
      else { inviteLinks.pause(); inviteLinks.receive(`cadora://invite/${code}`); }
    });
  });
  ipcMain.handle('team:getConfig', (e, ws) => { trusted(e); return team.getConfig(ws); });
  ipcMain.handle('team:putConfig', (e, ws, version, config, summary) => { trusted(e); return team.putConfig(ws, version, config, summary); });
  ipcMain.handle('team:getPrivacy', (e, ws) => { trusted(e); return team.getPrivacy(ws); });
  ipcMain.handle('team:setShareTaskTitle', (e, ws, on) => { trusted(e); return team.setShareTaskTitle(ws, on); });
  openMainWindow();

  app.on('activate', () => {
    if (!mainWindow) openMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
