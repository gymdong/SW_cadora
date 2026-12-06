/**
 * 로컬 JSON 저장소(ARCHITECTURE §3: Windows 네이티브 빌드를 피해 JSON 파일을 쓴다).
 * 쓰기는 임시 파일에 쓴 뒤 이름을 바꿔서, 쓰는 중에 앱이 꺼져도 기존 파일이 깨지지 않게 한다.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

/** JSON 파일 읽기. 없거나 읽지 못하면 fallback. */
export function readJson<T>(file: string, fallback: T): T {
  return readJsonFile(file, fallback).value;
}

/**
 * JSON 파일 읽기. 파일이 없으면 fallback(ok: true). 있는데 읽거나 풀지 못하면(깨짐·잠김) fallback과 ok: false.
 * 부르는 쪽이 "비어 있음"과 "읽지 못함"을 구분하게 한다(읽지 못한 것을 비어 있다고 보고 다른 것을 정리하면 안 된다).
 */
export function readJsonFile<T>(file: string, fallback: T): { value: T; ok: boolean } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    return { value: fallback, ok: (e as NodeJS.ErrnoException).code === 'ENOENT' };
  }
  try {
    return { value: JSON.parse(text) as T, ok: true };
  } catch {
    return { value: fallback, ok: false };
  }
}

/** 임시 파일에 쓰고 디스크에 내린(fsync) 뒤 이름을 바꾼다: 쓰는 중이나 바로 뒤에 전원이 꺼져도 빈 파일이 남지 않게. */
export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, JSON.stringify(value, null, 2), null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
