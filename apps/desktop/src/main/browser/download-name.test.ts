import { describe, expect, it } from 'vitest';
import { downloadName } from './download-name';

describe('downloadName', () => {
  it('preserves ordinary names and strips path components from either platform', () => {
    expect(downloadName('보고서 2026.txt')).toBe('보고서 2026.txt');
    expect(downloadName('../folder\\report.txt')).toBe('report.txt');
  });
  it('handles invalid Windows characters, trailing dots, and device names', () => {
    expect(downloadName('a:b?.txt ')).toBe('a_b_.txt');
    expect(downloadName('CON.txt')).toBe('_CON.txt');
    expect(downloadName('lpt9')).toBe('_lpt9');
    expect(downloadName('...')).toBe('download');
    expect(downloadName('')).toBe('download');
  });
});
