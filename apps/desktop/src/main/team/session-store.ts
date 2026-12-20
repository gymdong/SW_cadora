import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

export type Tokens = { accessToken: string; refreshToken: string };
export interface SessionStore {
  check(): void;
  load(): Tokens | null;
  save(tokens: Tokens): void;
  clear(): void;
}
type Encryption = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

/** Tokens are encrypted by the OS and bound to the configured server origin. */
export class SafeSessionStore implements SessionStore {
  constructor(private path: string, private origin: string, private encryption: Encryption) {}
  check(): void {
    if (!this.encryption.isEncryptionAvailable() || (process.platform === 'linux' && this.encryption.getSelectedStorageBackend() === 'basic_text')) throw new Error('운영체제의 안전한 저장소를 사용할 수 없습니다.');
  }
  load(): Tokens | null {
    this.check();
    if (!existsSync(this.path)) return null;
    try {
      const data = JSON.parse(this.encryption.decryptString(readFileSync(this.path))) as { origin?: unknown; accessToken?: unknown; refreshToken?: unknown };
      if (data.origin !== this.origin || typeof data.accessToken !== 'string' || !data.accessToken || typeof data.refreshToken !== 'string' || !data.refreshToken) throw new Error();
      return { accessToken: data.accessToken, refreshToken: data.refreshToken };
    } catch { throw new Error('저장된 인증 세션을 읽을 수 없습니다.'); }
  }
  save(tokens: Tokens): void {
    this.check();
    const tmp = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      const data = this.encryption.encryptString(JSON.stringify({ origin: this.origin, ...tokens }));
      writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.path);
    } catch {
      try { unlinkSync(tmp); } catch { /* No temporary file remains. */ }
      throw new Error('인증 세션을 안전하게 저장하지 못했습니다.');
    }
  }
  clear(): void {
    let failed = false;
    try { unlinkSync(this.path); } catch (error) { failed = (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
    if (failed) throw new Error('저장된 인증 세션을 삭제하지 못했습니다.');
  }
}
