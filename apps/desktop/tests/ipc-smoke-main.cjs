// 실제 Electron의 sandbox·contextIsolation 경계에서 IPC 성공과 실패가 직렬화되는지 확인한다.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

app.enableSandbox();
ipcMain.handle('cadora:ipc-smoke', (_event, kind) => kind === 'success'
  ? { ok: true, value: { id: 'ws1', name: 'team', type: 'DEV_TEAM', configVersion: 0, discordUrl: null } }
  : { ok: false, error: { code: 'forbidden', message: 'denied' } });
const timeout = setTimeout(() => { console.error('IPC 검증 시간 초과'); app.exit(1); }, 30000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '../out/ipc-smoke/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL('data:text/html,<html><body>IPC smoke</body></html>');
  const result = await win.webContents.executeJavaScript(`Promise.all([
    window.verifyIpc.success(),
    window.verifyIpc.failure().catch((error) => ({ code: error.code, message: error.message }))
  ])`);
  if (result[0]?.id !== 'ws1' || result[1]?.code !== 'forbidden' || result[1]?.message !== 'denied') throw new Error('IPC 성공·오류 응답이 계약과 다릅니다.');
  clearTimeout(timeout);
  console.log('Electron sandbox IPC 성공·오류 검증 통과');
  app.exit(0);
}).catch((error) => { clearTimeout(timeout); console.error(error); app.exit(1); });
