import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { classify, toRelative } from '@cadora/core';

/**
 * 로컬 파일 감시 이벤트의 경로만 검사한다. 파일 읽기 권한을 부여하는 함수가 아니다.
 * 링크가 포함된 경로는 외부 이탈과 민감 파일 별칭 노출을 막기 위해 제외한다.
 * 존재하지 않는 삭제 경로도 가장 가까운 기존 부모까지 확인한다.
 */
export async function resolveProjectFile(projectRoot: string, candidate: string): Promise<string | null> {
  if (!isAbsolute(projectRoot) || !isAbsolute(candidate)) return null;
  const root = resolve(projectRoot);
  const file = resolve(candidate);
  const logical = toRelative(file, root);
  if (!logical || 'excluded' in classify(logical)) return null;
  try {
    const actualRoot = await realpath(root);
    const missing: string[] = [];
    let current = file;
    let actual: string;
    while (true) {
      try {
        // lstat가 성공한 링크의 realpath가 실패하면(끊어진 링크 등) 전체를 거부한다.
        await lstat(current);
        actual = await realpath(current);
        break;
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') return null;
        // lstat가 존재한다고 알린 링크는 제거된 파일과 구분해야 한다.
        try { await lstat(current); return null; }
        catch (check) { if (!(check instanceof Error) || !('code' in check) || check.code !== 'ENOENT') return null; }
        const parent = dirname(current);
        if (parent === current) return null;
        missing.unshift(current.slice(parent.length).replace(/^[\\/]+/, ''));
        current = parent;
      }
    }
    const actualFile = join(actual, ...missing);
    const physical = toRelative(actualFile, actualRoot);
    if (!physical || 'excluded' in classify(physical)) return null;
    // Windows는 경로 대소문자를 구분하지 않는다. 이 비교는 심볼릭 링크 별칭을 거부한다.
    const equal = process.platform === 'win32' ? logical.toLowerCase() === physical.toLowerCase() : logical === physical;
    return equal ? logical : null;
  } catch {
    return null;
  }
}
