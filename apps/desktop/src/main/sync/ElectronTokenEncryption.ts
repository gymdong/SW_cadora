import type { TokenEncryption } from './SecureRefreshSession';

type SafeStorage = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'> &
  Partial<Pick<Electron.SafeStorage, 'getSelectedStorageBackend'>>;

/** Supply Electron's main-process safeStorage only after app.ready. */
export function electronTokenEncryption(storage: SafeStorage, platform: NodeJS.Platform = process.platform): TokenEncryption {
  const available = () => {
    try {
      if (!storage.isEncryptionAvailable()) return false;
      if (platform === 'linux') {
        const backend = storage.getSelectedStorageBackend?.();
        return backend === 'gnome_libsecret' || backend === 'kwallet' || backend === 'kwallet5' || backend === 'kwallet6';
      }
      return platform === 'darwin' || platform === 'win32';
    } catch { return false; }
  };
  return {
    isEncryptionAvailable: available,
    encryptString: value => { if (!available()) throw new Error('secure_storage_unavailable'); return storage.encryptString(value); },
    decryptString: value => { if (!available()) throw new Error('secure_storage_unavailable'); return storage.decryptString(value); },
  };
}
