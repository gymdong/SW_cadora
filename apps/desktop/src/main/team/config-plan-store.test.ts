import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EncryptedConfigPlanStore } from './config-plan-store';

describe('encrypted configuration plans', () => {
  it('isolates server, account and workspace and rejects copied or damaged records', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cadora-plan-'));
    const encryption = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test', encryptString: (s: string) => Buffer.from(Buffer.from(s).map(b => b ^ 0xaa)), decryptString: (b: Buffer) => Buffer.from(b.map(v => v ^ 0xaa)).toString() };
    try {
      const store = new EncryptedConfigPlanStore(directory, 'https://server', encryption);
      store.save('account', 'workspace', { version: 2, text: 'private shared data' });
      const first = readdirSync(directory)[0];
      expect(readFileSync(join(directory, first)).toString()).not.toContain('private shared data');
      expect(store.load('account', 'workspace')).toEqual({ version: 2, text: 'private shared data' });
      expect(store.load('other', 'workspace')).toBeNull();
      expect(new EncryptedConfigPlanStore(directory, 'https://other', encryption).load('account', 'workspace')).toBeNull();
      store.save('other', 'workspace', { version: 3 });
      const second = readdirSync(directory).find(name => name !== first)!;
      writeFileSync(join(directory, second), readFileSync(join(directory, first)));
      expect(() => store.load('other', 'workspace')).toThrow('invalid_stored_plan');
      store.remove('account', 'workspace');
      expect(store.load('account', 'workspace')).toBeNull();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
