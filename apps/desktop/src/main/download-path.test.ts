import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DownloadPaths, sanitizeFileName } from './download-path';

const DIR = join('ws', '자료');

describe('받은 파일 이름', () => {
  it('같은 이름을 거의 동시에 받으면 서로 다른 경로(먼저 받은 파일을 덮어쓰지 않음)', () => {
    const paths = new DownloadPaths(() => false, true);
    expect(paths.reserve(DIR, '과제.pdf')).toBe(join(DIR, '과제.pdf'));
    expect(paths.reserve(DIR, '과제.pdf')).toBe(join(DIR, '과제 (1).pdf'));
    expect(paths.reserve(DIR, '과제.pdf')).toBe(join(DIR, '과제 (2).pdf'));
  });
  it('끝난 다운로드의 이름은 다시 쓸 수 있다(디스크에 없을 때 — 취소·실패)', () => {
    const paths = new DownloadPaths(() => false, true);
    const a = paths.reserve(DIR, 'a.zip');
    paths.release(a);
    expect(paths.reserve(DIR, 'a.zip')).toBe(a);
  });
  it('디스크에 이미 있는 이름은 건너뛴다', () => {
    const onDisk = new Set([join(DIR, 'a.zip'), join(DIR, 'a (1).zip')]);
    const paths = new DownloadPaths((p) => onDisk.has(p), true);
    expect(paths.reserve(DIR, 'a.zip')).toBe(join(DIR, 'a (2).zip'));
  });
  it('Windows처럼 대소문자를 가리지 않는 경우 Report.pdf와 report.pdf는 같은 이름', () => {
    const paths = new DownloadPaths(() => false, true);
    paths.reserve(DIR, 'Report.pdf');
    expect(paths.reserve(DIR, 'report.pdf')).toBe(join(DIR, 'report (1).pdf'));
    const posix = new DownloadPaths(() => false, false);
    posix.reserve(DIR, 'Report.pdf');
    expect(posix.reserve(DIR, 'report.pdf')).toBe(join(DIR, 'report.pdf'));
  });
  it('파일 이름에서 경로·예약 문자를 뺀다', () => {
    expect(sanitizeFileName('../../evil.txt')).toBe('evil.txt');
    expect(sanitizeFileName('a<b>c?.txt')).toBe('a_b_c_.txt');
    expect(sanitizeFileName('...')).toBe('download');
  });
});
