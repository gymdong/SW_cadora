import { describe, expect, it } from 'vitest';
import { splitForIpc } from './ipc-chunks';

describe('IPC 크기로 나누기(터미널 붙여넣기)', () => {
  it('짧으면 그대로 한 조각', () => {
    expect(splitForIpc('', 4)).toEqual(['']);
    expect(splitForIpc('abcd', 4)).toEqual(['abcd']);
  });
  it('길면 max 이하 조각으로 나누고, 이어 붙이면 원래 문자열', () => {
    const big = 'x'.repeat(70000);
    const parts = splitForIpc(big, 32768);
    expect(parts.map((p) => p.length)).toEqual([32768, 32768, 4464]);
    expect(parts.join('')).toBe(big);
  });
  it('서로게이트 쌍(이모지)을 경계에서 쪼개지 않는다', () => {
    const s = 'ab😀cd😀'; // 😀 = 2 code units
    const parts = splitForIpc(s, 3);
    expect(parts.join('')).toBe(s);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(3);
      expect(/[\ud800-\udbff]$/.test(p)).toBe(false);
      expect(/^[\udc00-\udfff]/.test(p)).toBe(false);
    }
  });
  it('max가 너무 작으면 거부', () => {
    expect(() => splitForIpc('abc', 1)).toThrow(RangeError);
  });
});
