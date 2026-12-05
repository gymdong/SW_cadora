import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SafeSessionStore } from './session-store';

const crypto = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain', encryptString: (value: string) => Buffer.from(value).reverse(), decryptString: (value: Buffer) => Buffer.from(value).reverse().toString() };
describe('encrypted session storage', () => {
  it('persists encrypted data, binds it to the server and removes it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadora-session-'));
    try {
      const path = join(dir, 'session');
      const store = new SafeSessionStore(path, 'https://server.example', crypto);
      expect(store.load()).toBeNull();
      store.save({ accessToken: 'access-secret', refreshToken: 'refresh-secret' });
      expect(readFileSync(path).toString()).not.toContain('refresh-secret');
      expect(new SafeSessionStore(path, 'https://server.example', crypto).load()?.refreshToken).toBe('refresh-secret');
      expect(() => new SafeSessionStore(path, 'https://other.example', crypto).load()).toThrow();
      store.clear();
      expect(store.load()).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('fails explicitly when OS encryption is unavailable', () => {
    const store = new SafeSessionStore('/unused', 'https://server.example', { ...crypto, isEncryptionAvailable: () => false });
    expect(() => store.load()).toThrow('안전한 저장소');
    expect(() => store.save({ accessToken: 'a', refreshToken: 'b' })).toThrow('안전한 저장소');
  });
});
