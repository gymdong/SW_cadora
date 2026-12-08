import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConfigPlanStore } from './config-plan';

type Encryption = { isEncryptionAvailable(): boolean; getSelectedStorageBackend(): string; encryptString(value: string): Buffer; decryptString(value: Buffer): string };

/** One OS-encrypted file per server, account and local workspace; no identifiers appear in filenames. */
export class EncryptedConfigPlanStore implements ConfigPlanStore {
  constructor(private readonly directory: string, private readonly origin: string, private readonly encryption: Encryption) {}
  private path(accountId: string, workspaceId: string): string {
    if (!accountId || !workspaceId) throw new Error('invalid_plan_identity');
    const key = createHash('sha256').update(JSON.stringify([this.origin, accountId, workspaceId])).digest('hex');
    return join(this.directory, `${key}.enc`);
  }
  private check(): void {
    if (!this.encryption.isEncryptionAvailable() || (process.platform === 'linux' && this.encryption.getSelectedStorageBackend() === 'basic_text')) throw new Error('secure_storage_unavailable');
  }
  load(accountId: string, workspaceId: string): unknown | null {
    this.check();
    let data: Buffer;
    try { data = readFileSync(this.path(accountId, workspaceId)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    try {
      const envelope = JSON.parse(this.encryption.decryptString(data)) as { origin: string; accountId: string; workspaceId: string; plan: unknown };
      if (envelope.origin !== this.origin || envelope.accountId !== accountId || envelope.workspaceId !== workspaceId || !envelope.plan || typeof envelope.plan !== 'object') throw new Error();
      return envelope.plan;
    } catch { throw new Error('invalid_stored_plan'); }
  }
  save(accountId: string, workspaceId: string, plan: unknown): void {
    this.check();
    const path = this.path(accountId, workspaceId);
    const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
    mkdirSync(this.directory, { recursive: true });
    try {
      writeFileSync(tmp, this.encryption.encryptString(JSON.stringify({ origin: this.origin, accountId, workspaceId, plan })), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, path);
    } catch (error) { try { unlinkSync(tmp); } catch { /* No temporary file remains. */ } throw error; }
  }
  remove(accountId: string, workspaceId: string): void {
    try { unlinkSync(this.path(accountId, workspaceId)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
