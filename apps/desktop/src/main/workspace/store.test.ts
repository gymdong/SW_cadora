import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
const failure = vi.hoisted(() => ({ rename: false }));
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, rename: async (...args: Parameters<typeof original.rename>) => {
    if (failure.rename) { failure.rename = false; throw new Error('simulated rename failure'); }
    return original.rename(...args);
  } };
});
import { WorkspaceStore } from './store';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
async function setup() { const dir = await mkdtemp(join(tmpdir(), 'cadora-test-')); dirs.push(dir); return join(dir, 'workspaces.json'); }
const input = { name: 'A', type: 'CUSTOM', settings: { localPath: 'C:\\work', downloadDir: 'C:\\work\\자료', partition: '', privateTabs: [], env: [], aiScope: { tabs: false, files: false, terminal: false } } };
describe('WorkspaceStore', () => {
  it('serializes concurrent instances for the same file without losing private settings or links', async () => {
    const file = await setup(); const dir = dirname(file); const first = new WorkspaceStore(file); const second = new WorkspaceStore(join(dir, '.', 'workspaces.json'));
    const personal = await first.create(input);
    const [teamA, teamB, duplicate] = await Promise.all([
      first.linkTeam({ remoteId: 'team-a', name: 'A', type: 'CUSTOM', localPath: dir }),
      second.linkTeam({ remoteId: 'team-b', name: 'B', type: 'CUSTOM', localPath: dir }),
      second.linkTeam({ remoteId: 'team-a', name: 'ignored', type: 'CUSTOM', localPath: dir }),
      first.update(personal.id, { settings: { privateTabs: [{ id: 'private', title: 'private', url: 'https://example.com' }] } }),
    ]);
    expect(duplicate.id).toBe(teamA.id); expect(teamA.id).not.toBe(teamB.id);
    const reopened = new WorkspaceStore(file); const saved = await reopened.list();
    expect(saved).toHaveLength(3); expect(saved.find(ws => ws.id === personal.id)?.settings.privateTabs[0]?.id).toBe('private');
    expect((await reopened.findTeam('team-a'))?.id).toBe(teamA.id); expect((await reopened.findTeam('team-b'))?.id).toBe(teamB.id);
  });
  it('keeps previous data and clears temporary files after a failed save, then retries', async () => {
    const file = await setup(); const dir = dirname(file); const first = new WorkspaceStore(file); const second = new WorkspaceStore(file);
    const personal = await first.create(input); const before = await readFile(file, 'utf8');
    failure.rename = true;
    await expect(first.linkTeam({ remoteId: 'team-a', name: 'Team', type: 'CUSTOM', localPath: dir })).rejects.toThrow('simulated rename failure');
    expect(await readFile(file, 'utf8')).toBe(before);
    expect((await readdir(dir)).filter(name => name.endsWith('.tmp'))).toEqual([]);
    const linked = await second.linkTeam({ remoteId: 'team-a', name: 'Team', type: 'CUSTOM', localPath: dir });
    expect((await new WorkspaceStore(file).list()).map(ws => ws.id)).toEqual([personal.id, linked.id]);
    expect(JSON.parse(before).workspaces[0]).toEqual((await first.list())[0]);
  });
  it('links and finds a team once across concurrent calls and restart without replacing its private layer', async () => {
    const file = await setup(); const localPath = dirname(file); const store = new WorkspaceStore(file);
    const personal = await store.create(input);
    const team = { remoteId: 'team_cuid', name: ' Team ', type: 'DEV_TEAM', localPath };
    const [a, b] = await Promise.all([store.linkTeam(team), store.linkTeam(team)]);
    expect(a).toEqual(b); expect(a.id).not.toBe(a.remoteId); expect(a.kind).toBe('team');
    expect(a.settings).toEqual({ localPath, downloadDir: join(localPath, '자료'), partition: `persist:ws_${a.id}`, privateTabs: [], env: [], aiScope: { tabs: false, files: false, terminal: false } });
    const privateTabs = [{ id: 'private', title: 'private title', url: 'https://example.com/' }];
    await store.update(a.id, { settings: { privateTabs } });
    const reopened = new WorkspaceStore(file);
    expect((await reopened.findTeam(team.remoteId))?.settings.privateTabs).toEqual(privateTabs);
    expect((await reopened.linkTeam({ ...team, name: 'Other', localPath: join(localPath, 'missing') })).settings.privateTabs).toEqual(privateTabs);
    expect((await reopened.list()).map(ws => ws.id)).toEqual([personal.id, a.id]);
    expect(await reopened.findTeam('missing')).toBeUndefined();
  });
  it('rejects invalid paths, remote ids and unrecognized private or credential fields without persisting', async () => {
    const file = await setup(); const dir = dirname(file); const store = new WorkspaceStore(file);
    const team = { remoteId: 'team', name: 'Team', type: 'CUSTOM', localPath: dir };
    await writeFile(join(dir, 'regular-file'), 'data');
    for (const invalid of [
      { ...team, localPath: 'relative' }, { ...team, localPath: ' ' }, { ...team, localPath: `${dir}\0bad` },
      { ...team, localPath: join(dir, 'regular-file') }, { ...team, localPath: join(dir, 'missing') },
      { ...team, remoteId: ' ' }, { ...team, remoteId: 'team\nsecret' }, { ...team, token: 'secret' },
      { ...team, privateTabs: [{ id: 'x', title: 'private', url: 'https://example.com' }] },
    ]) await expect(store.linkTeam(invalid)).rejects.toThrow();
    expect(await store.list()).toEqual([]);
    expect(await readFile(file, 'utf8').then(() => true, () => false)).toBe(false);
  });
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
