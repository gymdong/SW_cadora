import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fetch } from 'undici';
import { tokenPairSchema } from '@cadora/protocol';
import type { SyncAuthAdapter } from './ReconnectingSync';

/** Pass Electron safeStorage in production; no plaintext fallback is permitted. */
export interface TokenEncryption {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
type Stored = { version: 1; accountId: string; ciphertext: string; rotating: boolean };
type Access = { accountId: string; accessToken: string };

/** One shared main-process owner per credential file; renderer never receives tokens. */
export class SecureRefreshSession implements SyncAuthAdapter {
  private stored: Stored | null;
  private access: Access | null = null;
  private flight: Promise<Access> | null = null;
  private generation = 0;
  private flightGeneration = -1;
  private failed = false;

  constructor(private readonly file: string, private readonly origin: string,
    private readonly encryption: TokenEncryption, private readonly changed: () => void) {
    const url = new URL(origin);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
        !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) throw new Error('invalid_origin');
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!value || typeof value !== 'object') throw new Error('invalid');
      const parsed = value as Partial<Stored>;
      if (parsed.version !== 1 || typeof parsed.accountId !== 'string' || !parsed.accountId ||
          typeof parsed.ciphertext !== 'string' || !parsed.ciphertext || typeof parsed.rotating !== 'boolean') throw new Error('invalid');
      this.stored = parsed as Stored;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('invalid_credentials', { cause: error });
      this.stored = null;
    }
  }

  private write(value: Stored): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, 'wx', 0o600);
      try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.file); this.stored = value;
      // Windows does not support this Node directory fsync operation; validate
      // its power-loss guarantees separately before installing this boundary.
      if (process.platform !== 'win32') {
        const directory = openSync(dirname(this.file), 'r');
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
    } finally { try { unlinkSync(temporary); } catch { /* Already renamed or never created. */ } }
  }

  private notifyChanged(): void { try { this.changed(); } catch { /* Observer failure must not alter credential state. */ } }

  private waitFor(flight: Promise<Access>, signal: AbortSignal, generation: number): Promise<Access> {
    if (signal.aborted) return Promise.reject(new Error('auth_expired'));
    return new Promise((resolve, reject) => {
      const aborted = () => { signal.removeEventListener('abort', aborted); reject(new Error('auth_expired')); };
      signal.addEventListener('abort', aborted, { once: true });
      flight.then(value => {
        signal.removeEventListener('abort', aborted);
        if (signal.aborted || generation !== this.generation) reject(new Error('auth_expired'));
        else resolve({ ...value });
      }, error => { signal.removeEventListener('abort', aborted); reject(error); });
    });
  }

  /** Install only credentials received from a verified login response in the main process. */
  install(accountId: string, accessToken: string, refreshToken: string): void {
    if (!accountId || !accessToken || !refreshToken || !this.encryption.isEncryptionAvailable()) throw new Error('secure_storage_unavailable');
    const ciphertext = this.encryption.encryptString(refreshToken).toString('base64');
    this.generation++; this.failed = true; this.access = null;
    if (this.stored && !this.stored.rotating) this.write({ ...this.stored, rotating: true });
    this.write({ version: 1, accountId, ciphertext, rotating: false });
    this.access = { accountId, accessToken }; this.failed = false; this.notifyChanged();
  }

  async current(signal: AbortSignal): Promise<Access> {
    if (signal.aborted || this.failed || !this.stored) throw new Error('auth_expired');
    if (this.flight && this.flightGeneration === this.generation) return this.waitFor(this.flight, signal, this.generation);
    if (this.stored.rotating) throw new Error('auth_expired');
    if (this.access) return { ...this.access };
    return this.refresh(this.stored.accountId, signal);
  }

  refresh(accountId: string, signal: AbortSignal): Promise<Access> {
    if (signal.aborted || this.failed || !this.stored || this.stored.accountId !== accountId) return Promise.reject(new Error('auth_expired'));
    if (this.flight && this.flightGeneration === this.generation) return this.waitFor(this.flight, signal, this.generation);
    if (this.stored.rotating) return Promise.reject(new Error('auth_expired'));
    const generation = this.generation;
    const stored = this.stored;
    this.flightGeneration = generation;
    const flight = this.rotate(stored, generation, signal).finally(() => {
      if (this.flight === flight) this.flight = null;
    });
    this.flight = flight;
    return this.waitFor(flight, signal, generation);
  }

  private async rotate(stored: Stored, generation: number, signal: AbortSignal): Promise<Access> {
    try {
      if (!this.encryption.isEncryptionAvailable()) throw new Error('unavailable');
      const token = this.encryption.decryptString(Buffer.from(stored.ciphertext, 'base64'));
      if (!token || signal.aborted || generation !== this.generation) throw new Error('cancelled');
      // Persist before network transmission so a crash or lost response never reuses an old token.
      this.write({ ...stored, rotating: true });
      const response = await fetch(new URL('/v1/auth/refresh', this.origin), { method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: token }) });
      if (!response.ok || signal.aborted || generation !== this.generation) throw new Error('refresh_failed');
      const pair = tokenPairSchema.parse(await response.json());
      if (signal.aborted || generation !== this.generation) throw new Error('cancelled');
      const ciphertext = this.encryption.encryptString(pair.refreshToken).toString('base64');
      this.write({ version: 1, accountId: stored.accountId, ciphertext, rotating: false });
      this.access = { accountId: stored.accountId, accessToken: pair.accessToken };
      return { ...this.access };
    } catch {
      if (generation === this.generation) { this.failed = true; this.access = null; this.notifyChanged(); }
      throw new Error('auth_expired');
    }
  }

  expired(): void {
    if (this.failed && this.stored?.rotating) return;
    this.generation++; this.failed = true; this.access = null;
    if (this.stored && !this.stored.rotating) this.write({ ...this.stored, rotating: true });
    this.notifyChanged();
  }
}
