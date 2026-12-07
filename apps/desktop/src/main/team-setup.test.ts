import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('./events', () => ({ emit: () => undefined }));
const { cloneArgs, cloneFailure, repoFolderName, RepoCloner, writeAiRulesFile } = await import('./team-setup');

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cadora-setup-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** git 대신 쓰는 가짜 프로세스: 인자를 받아 두고 정해진 종료 코드·오류 출력으로 끝난다. */
function fakeGit(code: number, stderr = '', onSpawn?: (args: string[]) => void) {
  return (args: string[]) => {
    onSpawn?.(args);
    const child = new EventEmitter() as unknown as ChildProcess & EventEmitter;
    const err = new EventEmitter();
    Object.assign(child, { stderr: err, pid: undefined, kill: () => true });
    setTimeout(() => {
      if (stderr) err.emit('data', Buffer.from(stderr));
      if (code === 0) mkdirSync(args[args.length - 1] as string, { recursive: true });
      child.emit('close', code);
    }, 5);
    return child;
  };
}

describe('저장소 받기', () => {
  it('폴더 이름과 git 인자: https만, 옵션으로 읽히지 않게', () => {
    expect(repoFolderName('https://github.com/org/my-app.git')).toBe('my-app');
    expect(repoFolderName('https://github.com/org/CON.git')).toBe('_CON');
    expect(repoFolderName('https://github.com/org/..')).toBe('workspace');
    const a = cloneArgs('https://github.com/org/app.git', 'main', '/x/app');
    expect(a).toEqual(['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'core.longpaths=true', 'clone', '--no-recurse-submodules', '--branch=main', '--', 'https://github.com/org/app.git', '/x/app']);
    expect(() => cloneArgs('ext::sh -c touch% /tmp/x', null, '/x')).toThrow();
    expect(() => cloneArgs('https://github.com/org/app.git', '-uhack', '/x')).toThrow();
  });

  it('오류 출력은 안내 문장으로만 바꾼다(원문을 돌려주지 않는다)', () => {
    expect(cloneFailure("remote: Repository not found.\nfatal: repository 'https://github.com/x/y/' not found", 128).code).toBe('repo_access');
    expect(cloneFailure('fatal: unable to access ...: Could not resolve host: github.com', 128).code).toBe('network');
    expect(cloneFailure('warning: Could not find remote branch dev to clone.\nfatal: Remote branch dev not found in upstream origin', 128).code).toBe('branch_missing');
    const other = cloneFailure('fatal: something C:\\Users\\me\\secret', 128);
    expect(other.message).not.toContain('Users');
  });

  it('받은 폴더 경로를 돌려주고, 실패하면 이번에 만든 폴더를 지운다', async () => {
    const parent = tmp();
    let seen: string[] = [];
    const ok = new RepoCloner({ spawnGit: fakeGit(0, '', (a) => (seen = a)) });
    expect(await ok.clone('https://github.com/org/app.git', 'main', parent)).toEqual({ path: join(parent, 'app') });
    expect(seen.slice(-2)).toEqual(['https://github.com/org/app.git', join(parent, 'app')]);
    // 같은 이름의 폴더가 비어 있지 않으면 받지 않는다
    writeFileSync(join(parent, 'app', 'x.txt'), 'x');
    await expect(ok.clone('https://github.com/org/app.git', 'main', parent)).rejects.toMatchObject({ code: 'target_exists' });
    const bad = new RepoCloner({
      spawnGit: (args) => {
        mkdirSync(args[args.length - 1] as string, { recursive: true });
        return fakeGit(128, 'fatal: Authentication failed')(args);
      },
    });
    await expect(bad.clone('https://github.com/org/other.git', null, parent)).rejects.toMatchObject({ code: 'repo_access' });
    expect(existsSync(join(parent, 'other'))).toBe(false);
  });
});

describe('AI 규칙 쓰기', () => {
  it('정해진 파일만 쓰고, 이미 있으면 덮어쓸지 먼저 묻는다', async () => {
    const root = tmp();
    expect(await writeAiRulesFile(root, 'CLAUDE.md', '# 규칙', false)).toBe('written');
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('# 규칙');
    expect(await writeAiRulesFile(root, 'CLAUDE.md', '# 새 규칙', false)).toBe('exists');
    expect(await writeAiRulesFile(root, 'CLAUDE.md', '# 새 규칙', true)).toBe('written');
    expect(await writeAiRulesFile(root, '.github/copilot-instructions.md', 'x', false)).toBe('written');
    for (const bad of ['.claude/settings.json', '../CLAUDE.md', '.git/hooks/post-checkout', 'C:/x/CLAUDE.md']) {
      await expect(writeAiRulesFile(root, bad, 'x', true)).rejects.toThrow();
    }
  });

  it('바로가기(심볼릭 링크)로 된 파일에는 쓰지 않는다', async () => {
    const root = tmp();
    const outside = join(tmp(), 'outside.txt');
    writeFileSync(outside, 'keep');
    try {
      symlinkSync(outside, join(root, 'AGENTS.md'));
    } catch {
      return; // 이 PC에서 링크를 만들 권한이 없으면(Windows 일반 계정) 건너뛴다
    }
    await expect(writeAiRulesFile(root, 'AGENTS.md', 'x', true)).rejects.toMatchObject({ code: 'unsafe_path' });
    expect(readFileSync(outside, 'utf8')).toBe('keep');
  });
});
