/**
 * 받은 파일을 저장할 이름 정하기.
 * - 웹 페이지가 준 파일 이름에서 경로·예약 문자를 뺀다(폴더 밖으로 저장되지 않게).
 * - 받는 중인 파일 경로를 잡아 둔다: 같은 이름을 거의 동시에 받으면(두 번 클릭, 같은 이름 첨부 두 개)
 *   둘 다 아직 디스크에 없어서 같은 경로를 고르고, 늦게 끝난 쪽이 먼저 받은 파일을 덮어썼다.
 */
import { existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

export function sanitizeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const s = basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  return s.slice(0, 180) || 'download';
}

export class DownloadPaths {
  private readonly reserved = new Set<string>();

  constructor(
    private readonly exists: (p: string) => boolean = existsSync,
    // Windows(NTFS)는 대소문자를 가리지 않는다: Report.pdf와 report.pdf는 같은 파일이다.
    private readonly ignoreCase: boolean = process.platform === 'win32',
  ) {}

  private key(p: string): string {
    return this.ignoreCase ? p.toLowerCase() : p;
  }

  /** dir 안에서 비어 있는 이름(이름 (1).확장자 …)을 골라 잡아 둔다. 다운로드가 끝나면(성공·취소·실패 모두) release한다. */
  reserve(dir: string, fileName: string): string {
    const ext = extname(fileName);
    const stem = fileName.slice(0, fileName.length - ext.length);
    let p = join(dir, fileName);
    for (let i = 1; (this.exists(p) || this.reserved.has(this.key(p))) && i < 1000; i++) p = join(dir, `${stem} (${i})${ext}`);
    this.reserved.add(this.key(p));
    return p;
  }

  release(p: string): void {
    this.reserved.delete(this.key(p));
  }
}
