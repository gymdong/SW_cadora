import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => paths.userData || tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('./events', () => ({ emit: () => undefined }));

const { safeFolderName, WorkspaceManager } = await import('./workspaces');

describe('워크스페이스 목록 파일(workspaces.json)', () => {
  it('깨진 파일이면 빈 목록으로 시작하되 읽지 못했다고 알리고, 처음 저장하기 전에 원래 파일을 옆에 남긴다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadora-ws-store-'));
    paths.userData = dir;
    try {
      const file = join(dir, 'workspaces.json');
      const broken = '\0'.repeat(64); // 전원이 꺼진 뒤 흔한 모양(내용 대신 0으로 찬 파일)
      writeFileSync(file, broken);
      const m = new WorkspaceManager();
      expect(m.all()).toEqual([]);
      expect(m.loadFailed).toBe(true);
      m.create({ name: '새 작업', type: '과제', localPath: join(dir, 'ws') });
      const kept = readdirSync(dir).filter((f) => f.startsWith('workspaces.json.broken-'));
      expect(kept).toHaveLength(1);
      expect(readFileSync(join(dir, kept[0]!), 'utf8')).toBe(broken);
      expect(JSON.parse(readFileSync(file, 'utf8')).workspaces).toHaveLength(1);
      // 파일이 없으면(처음 켬) 읽지 못한 것이 아니다
      paths.userData = join(dir, 'fresh');
      expect(new WorkspaceManager().loadFailed).toBe(false);
    } finally {
      paths.userData = '';
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('워크스페이스 폴더 이름', () => {
  it('Windows 장치 이름은 확장자·대소문자와 관계없이 앞에 _를 붙인다', () => {
    const names = ['CON', 'con', 'Prn', 'AUX', 'NUL', 'NUL.txt', 'aux.tar.gz', 'COM1', 'com0', 'LPT9', 'lpt¹', 'COM³', 'CON.', 'CON ', 'conin$', 'CONOUT$'];
    for (const n of names) expect(safeFolderName(n), n).toMatch(/^_/);
    expect(safeFolderName('NUL.txt')).toBe('_NUL.txt');
    expect(safeFolderName('CON.')).toBe('_CON');
    expect(safeFolderName('con')).toBe('_con');
  });

  it('장치 이름이 들어 있을 뿐인 이름은 그대로 둔다', () => {
    for (const n of ['CONTROL', 'console', 'COM10', 'LPT', 'nul-test', 'my con', 'aux_files', '콘솔']) expect(safeFolderName(n)).toBe(n);
  });

  it('금지 문자·끝의 점과 공백을 정리하고 길이를 60자로 제한한다', () => {
    expect(safeFolderName('a<b>c:d')).toBe('a b c d');
    expect(safeFolderName('보고서...  ')).toBe('보고서');
    expect(safeFolderName('...')).toBe('workspace');
    expect(safeFolderName('가'.repeat(80))).toHaveLength(60);
    expect(safeFolderName(`${'가'.repeat(59)}. 끝`)).toBe('가'.repeat(59));
  });
});
