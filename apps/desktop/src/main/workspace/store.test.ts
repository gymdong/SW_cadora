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
  it('uses the shared Unicode name limit for creation and updates', async () => {
    const file = await setup(); const store = new WorkspaceStore(file);
    const ws = await store.create({ ...input, name: `  ${'😀'.repeat(100)}  ` });
    expect(ws.name).toBe('😀'.repeat(100));
    await expect(store.create({ ...input, name: '😀'.repeat(101) })).rejects.toThrow();
    expect((await store.update(ws.id, { name: `  ${'a'.repeat(99)}😀  ` })).name).toBe(`${'a'.repeat(99)}😀`);
    const before = await readFile(file, 'utf8');
    await expect(store.update(ws.id, { name: `${'a'.repeat(100)}😀` })).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(before);
    expect((await new WorkspaceStore(file).list())[0].name).toBe(`${'a'.repeat(99)}😀`);
  });
  it('keeps an active workspace when setting state and permits changing inactive ones', async () => {
    const file = await setup(); const store = new WorkspaceStore(file);
    const a = await store.create(input); const b = await store.create({ ...input, name: 'B' });
    for (const state of ['background', 'sleep']) {
      await expect(store.setState(a.id, state)).rejects.toThrow('active_workspace');
      expect((await new WorkspaceStore(file).list()).map(w => w.state)).toEqual(['active', 'background']);
    }
    await store.setState(b.id, 'sleep'); await store.activate(b.id); await store.setState(a.id, 'sleep');
    expect((await new WorkspaceStore(file).list()).map(w => w.state)).toEqual(['sleep', 'active']);
  });
  it('creates an active workspace when recovering a legacy list with none active', async () => {
    const file = await setup(); const store = new WorkspaceStore(file); await store.create(input);
    const data = JSON.parse(await readFile(file, 'utf8')); data.workspaces[0].state = 'sleep'; await writeFile(file, JSON.stringify(data));
    const next = await store.create({ ...input, name: 'B' });
    expect(next.state).toBe('active'); expect((await store.list()).map(w => w.state)).toEqual(['sleep', 'active']);
  });

  it('preserves previously accepted long names until they are explicitly renamed', async () => {
    const file = await setup(); const store = new WorkspaceStore(file); const ws = await store.create(input);
    const data = JSON.parse(await readFile(file, 'utf8')); data.workspaces[0].name = '옛'.repeat(150); await writeFile(file, JSON.stringify(data));
    const reopened = new WorkspaceStore(file);
    expect((await reopened.list())[0].name).toBe('옛'.repeat(150));
    await reopened.update(ws.id, { settings: { aiScope: { tabs: true, files: false, terminal: false } } });
    expect((await reopened.list())[0].name).toBe('옛'.repeat(150));
    await expect(reopened.update(ws.id, { name: '새'.repeat(101) })).rejects.toThrow();
    expect((await reopened.update(ws.id, { name: '정상 이름' })).name).toBe('정상 이름');
    expect((await new WorkspaceStore(file).list())[0].name).toBe('정상 이름');
  });
  it('persists personal scripts and validates their shared contract', async () => {
    const file = await setup(); const store = new WorkspaceStore(file);
    const script = { id: 'build', name: 'Build', command: 'npm run build', autoStart: false, requiresApproval: true };
    const ws = await store.create({ ...input, settings: { ...input.settings, scripts: [script] } });
    expect((await new WorkspaceStore(file).list())[0].settings.scripts).toEqual([script]);
    await expect(store.update(ws.id, { settings: { scripts: [script, script] } })).rejects.toThrow();
    expect((await store.list())[0].settings.scripts).toEqual([script]);
  });

});
