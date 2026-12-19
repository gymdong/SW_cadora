import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { z } from 'zod';
import { sharedConfigSchema, workspaceNameSchema, type LocalWorkspace } from '@cadora/protocol';

const settings = z.strictObject({
  localPath: z.string().min(1), partition: z.string(), downloadDir: z.string().min(1),
  privateTabs: z.array(z.strictObject({ id: z.string(), title: z.string(), url: z.string() })),
  // Plaintext environment values must not be persisted before safeStorage integration.
  env: z.array(z.strictObject({ name: z.string().min(1), secretRef: z.string().optional() })),
  scripts: sharedConfigSchema.shape.scripts.optional(),
  aiScope: z.strictObject({ tabs: z.boolean(), files: z.boolean(), terminal: z.boolean() }),
});
const name = workspaceNameSchema;
const type = z.enum(['DEV_TEAM', 'ASSIGNMENT', 'CONTEST', 'CUSTOM']);
// Files written by the earlier release allowed up to 200 UTF-16 units. Preserve
// those names until the user replaces them; new and edited names use the contract.
const storedName = z.string().min(1).max(200).refine(value => value.trim() === value);
const item = z.strictObject({ id: z.string().uuid(), kind: z.enum(['personal', 'team']), remoteId: z.string().optional(), name: storedName, type, state: z.enum(['active', 'background', 'sleep']), settings, appliedConfigVersion: z.number().int().nonnegative().optional() });
const database = z.strictObject({ version: z.literal(1), workspaces: z.array(item) }).refine(v => new Set(v.workspaces.map(w => w.id)).size === v.workspaces.length && v.workspaces.filter(w => w.state === 'active').length <= 1);
const createInput = z.strictObject({ name, type, settings });
const patchInput = z.strictObject({ name: name.optional(), settings: settings.partial().optional() }).refine(v => v.name !== undefined || v.settings !== undefined);
const idInput = z.string().uuid();
const remoteIdInput = z.string().min(1).max(256).refine(value => value.trim() === value && [...value].every(char => { const code = char.codePointAt(0)!; return code >= 32 && code !== 127; }));
const teamInput = z.strictObject({ remoteId: remoteIdInput, name, type, localPath: z.string().min(1).refine(value => value.trim().length > 0 && !value.includes('\0') && isAbsolute(value)) });

export class WorkspaceStore {
  private static readonly queues = new Map<string, Promise<void>>();
  private readonly file: string;
  constructor(file: string) { this.file = resolve(file); }
  private async read(): Promise<LocalWorkspace[]> {
    try { return database.parse(JSON.parse(await readFile(this.file, 'utf8'))).workspaces; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  private async save(workspaces: LocalWorkspace[]): Promise<void> {
    database.parse({ version: 1, workspaces });
    await mkdir(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try { await writeFile(temp, JSON.stringify({ version: 1, workspaces }, null, 2), { flag: 'wx', mode: 0o600 }); await rename(temp, this.file); }
    finally { await unlink(temp).catch(() => undefined); }
  }
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = (WorkspaceStore.queues.get(this.file) ?? Promise.resolve()).then(fn);
    const tail = next.then(() => undefined, () => undefined);
    WorkspaceStore.queues.set(this.file, tail);
    void tail.then(() => { if (WorkspaceStore.queues.get(this.file) === tail) WorkspaceStore.queues.delete(this.file); });
    return next;
  }
  list(): Promise<LocalWorkspace[]> { return this.run(() => this.read()); }
  /** Main-process boundary for #49 after the server has accepted the invitation. */
  findTeam(rawRemoteId: unknown): Promise<LocalWorkspace | undefined> { return this.run(async () => {
    const remoteId = remoteIdInput.parse(rawRemoteId);
    return (await this.read()).find(ws => ws.kind === 'team' && ws.remoteId === remoteId);
  }); }
  linkTeam(input: unknown): Promise<LocalWorkspace> { return this.run(async () => {
    const data = teamInput.parse(input); const all = await this.read();
    const existing = all.find(ws => ws.kind === 'team' && ws.remoteId === data.remoteId);
    if (existing) return existing;
    const localPath = normalize(data.localPath);
    if (!(await stat(localPath)).isDirectory()) throw new Error('invalid_path');
    const id = randomUUID();
    const ws: LocalWorkspace = { id, kind: 'team', remoteId: data.remoteId, name: data.name, type: data.type,
      state: all.some(w => w.state === 'active') ? 'background' : 'active',
      settings: { localPath, downloadDir: join(localPath, '자료'), partition: `persist:ws_${id}`, privateTabs: [], env: [], aiScope: { tabs: false, files: false, terminal: false } } };
    all.push(ws); await this.save(all); return ws;
  }); }
  create(input: unknown): Promise<LocalWorkspace> { return this.run(async () => {
    const data = createInput.parse(input); const all = await this.read(); const id = randomUUID();
    const ws: LocalWorkspace = { id, kind: 'personal', name: data.name, type: data.type, state: all.some(w => w.state === 'active') ? 'background' : 'active', settings: { ...data.settings, partition: `persist:ws_${id}` } };
    all.push(ws); await this.save(all); return ws;
  }); }
  update(rawId: unknown, rawPatch: unknown): Promise<LocalWorkspace> { return this.run(async () => {
    const id = idInput.parse(rawId); const patch = patchInput.parse(rawPatch); const all = await this.read(); const ws = this.find(all, id);
    if (patch.name !== undefined) ws.name = patch.name;
    if (patch.settings) ws.settings = settings.parse({ ...ws.settings, ...patch.settings, partition: ws.settings.partition });
    await this.save(all); return ws;
  }); }
  remove(rawId: unknown): Promise<void> { return this.run(async () => {
    const id = idInput.parse(rawId); const all = await this.read(); const ws = this.find(all, id); const remaining = all.filter(w => w.id !== id);
    if (ws.state === 'active' && remaining.length) remaining[0].state = 'active'; await this.save(remaining);
  }); }
  activate(rawId: unknown): Promise<void> { return this.run(async () => {
    const id = idInput.parse(rawId); const all = await this.read(); const ws = this.find(all, id);
    for (const w of all) if (w.state === 'active') w.state = 'background'; ws.state = 'active'; await this.save(all);
  }); }
  setState(rawId: unknown, rawState: unknown): Promise<void> { return this.run(async () => {
    const id = idInput.parse(rawId); const state = z.enum(['background', 'sleep']).parse(rawState); const all = await this.read(); const ws = this.find(all, id);
    if (ws.state === 'active') throw new Error('active_workspace');
    ws.state = state; await this.save(all);
  }); }
  private find(all: LocalWorkspace[], id: string): LocalWorkspace { const ws = all.find(w => w.id === id); if (!ws) throw new Error('not_found'); return ws; }
}
