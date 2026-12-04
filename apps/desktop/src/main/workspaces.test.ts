import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('./events', () => ({ emit: () => undefined }));

const { safeFolderName } = await import('./workspaces');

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
