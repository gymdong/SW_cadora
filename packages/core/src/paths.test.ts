import { describe, expect, it } from 'vitest';
import { classify, dirKey, toRelative } from './index';

describe('프로젝트 경계와 파일 분류', () => {
  it('Windows 경로를 정규화하고 드라이브·폴더 경계를 지킨다', () => {
    expect(toRelative('C:\\WORK\\app\\src\\..\\schema.prisma', 'c:\\work\\app')).toBe('schema.prisma');
    expect(toRelative('C:\\work\\app\\..\\secret', 'C:\\work\\app')).toBeNull();
    expect(toRelative('C:\\work\\app-other\\file', 'C:\\work\\app')).toBeNull();
    expect(toRelative('D:\\work\\app\\file', 'C:\\work\\app')).toBeNull();
    expect(toRelative('C:\\work\\app\\file:secret', 'C:\\work\\app')).toBeNull();
    expect(toRelative('\\\\?\\C:\\work\\app\\a.ts', '\\\\?\\C:\\work\\app')).toBeNull();
  });
  it('UNC와 POSIX 경로를 비교하며 POSIX에서는 대소문자를 구분한다', () => {
    expect(toRelative('\\\\SERVER\\Share\\repo\\src\\a.ts', '\\\\server\\share\\repo')).toBe('src/a.ts');
    expect(toRelative('/Work/app/a.ts', '/work/app')).toBeNull();
    expect(toRelative('/work/app/src/../a.ts', '/work/app')).toBe('a.ts');
  });
  it('민감 파일과 잘못된 상대경로를 거부하고 주요 파일을 분류한다', () => {
    expect(classify('../.env')).toMatchObject({ excluded: 'outside' });
    expect(classify('config/.env')).toMatchObject({ excluded: 'sensitive' });
    expect(classify('config/.ENV')).toMatchObject({ excluded: 'sensitive' });
    expect(classify('src/.git/config')).toMatchObject({ excluded: 'ignored' });
    expect(classify('src/file:stream')).toMatchObject({ excluded: 'outside' });
    expect(classify('node_modules/a/file.js')).toMatchObject({ excluded: 'ignored' });
    expect(classify('prisma/schema.prisma')).toMatchObject({ cat: 'db-schema' });
    expect(classify('package.json')).toMatchObject({ cat: 'dependency' });
    expect(classify('docker-compose.yml')).toMatchObject({ cat: 'infra' });
    expect(dirKey('src/api/users.ts')).toBe('src/api/');
  });
});
