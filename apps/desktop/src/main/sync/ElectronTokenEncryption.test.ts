import { expect, it } from 'vitest';
import { electronTokenEncryption } from './ElectronTokenEncryption';

it('requires a real Linux secret backend and refuses unknown or plaintext backends', () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
    getSelectedStorageBackend: () => 'basic_text' as const,
  };
  const plaintext = electronTokenEncryption(storage, 'linux');
  expect(plaintext.isEncryptionAvailable()).toBe(false);
  expect(() => plaintext.encryptString('secret')).toThrow('secure_storage_unavailable');
  const unknown = electronTokenEncryption({ ...storage, getSelectedStorageBackend: () => 'unknown' }, 'linux');
  expect(unknown.isEncryptionAvailable()).toBe(false);
  const secure = electronTokenEncryption({ ...storage, getSelectedStorageBackend: () => 'gnome_libsecret' }, 'linux');
  expect(secure.decryptString(secure.encryptString('secret'))).toBe('secret');
});

it('fails closed when the platform or OS storage is unavailable', () => {
  const storage = { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' };
  expect(electronTokenEncryption(storage, 'darwin').isEncryptionAvailable()).toBe(false);
  expect(electronTokenEncryption({ ...storage, isEncryptionAvailable: () => true }, 'freebsd').isEncryptionAvailable()).toBe(false);
});
