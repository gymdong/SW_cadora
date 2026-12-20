import { app, safeStorage } from 'electron';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { electronTokenEncryption } from '../src/main/sync/ElectronTokenEncryption';
import { SecureRefreshSession } from '../src/main/sync/SecureRefreshSession';

// Run in two separate Electron processes with an isolated temporary file.
// These are deliberately synthetic credentials, never a user's session.
app.whenReady().then(async () => {
  app.dock?.hide();
  const [phase, file] = process.argv.slice(-2);
  const encryption = electronTokenEncryption(safeStorage);
  if (!encryption.isEncryptionAvailable()) { process.stderr.write('safeStorage unavailable\n'); app.exit(77); return; }
  if (phase === 'write') {
    const session = new SecureRefreshSession(file, 'http://127.0.0.1:1', encryption, () => {});
    session.install('test-account', 'synthetic-access', 'synthetic-refresh-token');
    const disk = readFileSync(file, 'utf8');
    if (disk.includes('synthetic-access') || disk.includes('synthetic-refresh-token')) throw new Error('plaintext');
  } else if (phase === 'read') {
    let received = false;
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        received = JSON.parse(body).refreshToken === 'synthetic-refresh-token';
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ accessToken: 'new-access', refreshToken: 'new-refresh' }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('address');
      const session = new SecureRefreshSession(file, `http://127.0.0.1:${address.port}`, encryption, () => {});
      const access = await session.current(new AbortController().signal);
      if (!received || access.accountId !== 'test-account' || access.accessToken !== 'new-access') throw new Error('restart_failed');
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  } else throw new Error('invalid_phase');
  process.stdout.write(`safeStorage ${phase} passed\n`);
  app.exit(0);
}).catch(error => { process.stderr.write(`safeStorage smoke failed: ${error instanceof Error ? error.message : 'unknown'}\n`); app.exit(1); });
