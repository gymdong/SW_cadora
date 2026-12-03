import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveProjectFile } from './project-path';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('감시 경로의 실제 경계', () => {
  it('실제 파일과 삭제된 상대경로만 허용하고 민감 파일과 외부 경로는 제외한다', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'cadora-path-')); roots.push(temp);
    const project = join(temp, 'project'); await mkdir(join(project, 'src'), { recursive: true });
    await writeFile(join(project, 'src', 'ok.ts'), '');
    expect(await resolveProjectFile(project, join(project, 'src', 'ok.ts'))).toBe('src/ok.ts');
    expect(await resolveProjectFile(project, join(project, 'src', 'deleted.ts'))).toBe('src/deleted.ts');
    expect(await resolveProjectFile(project, join(project, '.env'))).toBeNull();
    expect(await resolveProjectFile(project, join(temp, 'other.ts'))).toBeNull();
  });
  it('프로젝트 내부 또는 외부를 가리키는 디렉터리 링크와 그 안의 삭제 파일을 제외한다', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'cadora-path-')); roots.push(temp);
    const project = join(temp, 'project'); const outside = join(temp, 'outside');
    await mkdir(join(project, 'actual'), { recursive: true }); await mkdir(outside);
    await writeFile(join(outside, 'secret.ts'), '');
    await symlink(outside, join(project, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(join(project, 'actual'), join(project, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(await resolveProjectFile(project, join(project, 'external', 'secret.ts'))).toBeNull();
    expect(await resolveProjectFile(project, join(project, 'external', 'deleted.ts'))).toBeNull();
    expect(await resolveProjectFile(project, join(project, 'alias', 'deleted.ts'))).toBeNull();
  });
  it.runIf(process.platform !== 'win32')('민감 파일 별칭과 끊어진 파일 링크를 제외한다', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'cadora-path-')); roots.push(temp);
    const project = join(temp, 'project'); await mkdir(project);
    await writeFile(join(project, '.env'), '');
    await symlink(join(project, '.env'), join(project, 'visible.txt'));
    await symlink(join(temp, 'missing'), join(project, 'dangling.txt'));
    expect(await resolveProjectFile(project, join(project, 'visible.txt'))).toBeNull();
    expect(await resolveProjectFile(project, join(project, 'dangling.txt'))).toBeNull();
  });
});
