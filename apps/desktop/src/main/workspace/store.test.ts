import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceStore } from './store';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
async function setup() { const dir = await mkdtemp(join(tmpdir(), 'cadora-test-')); dirs.push(dir); return join(dir, 'workspaces.json'); }
const input = { name: 'A', type: 'CUSTOM', settings: { localPath: 'C:\\work', downloadDir: 'C:\\work\\자료', partition: '', privateTabs: [], env: [], aiScope: { tabs: false, files: false, terminal: false } } };
describe('WorkspaceStore', () => {
  it('serializes creation, persists two workspaces and restores activation across instances', async () => {
    const file = await setup(); const store = new WorkspaceStore(file);
    const [a, b] = await Promise.all([store.create(input), store.create({ ...input, name: 'B' })]);
    expect(a.settings.partition).not.toBe(b.settings.partition);
    await store.activate(b.id); const reopened = new WorkspaceStore(file);
    expect((await reopened.list()).map(w => [w.name, w.state])).toEqual([['A', 'background'], ['B', 'active']]);
    await reopened.update(a.id, { name: '새 이름' }); await reopened.remove(b.id);
    expect((await new WorkspaceStore(file).list()).map(w => [w.name, w.state])).toEqual([['새 이름', 'active']]);
  });
  it('rejects invalid input and plaintext secrets without changing saved data', async () => {
    const file = await setup(); const store = new WorkspaceStore(file); const ws = await store.create(input); const before = await readFile(file, 'utf8');
    await expect(store.update(ws.id, { name: ' ' })).rejects.toThrow();
    await expect(store.create({ ...input, settings: { ...input.settings, env: [{ name: 'TOKEN', value: 'secret' }] } })).rejects.toThrow();
    await expect(store.activate('bad')).rejects.toThrow(); expect(await readFile(file, 'utf8')).toBe(before);
  });
  it('does not overwrite corrupt storage', async () => {
    const file = await setup(); await writeFile(file, '{broken'); const store = new WorkspaceStore(file);
    await expect(store.create(input)).rejects.toThrow(); expect(await readFile(file, 'utf8')).toBe('{broken');
  });
});
