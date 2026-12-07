import { describe, expect, it } from 'vitest';
import { hasHidden } from './text';

const ch = (n: number) => String.fromCodePoint(n);

describe('hasHidden', () => {
  it('보통 명령 · 한글 · 이모지는 통과', () => {
    expect(hasHidden('npm run dev -- --port 3000')).toBe(false);
    expect(hasHidden('echo "안녕 👋" && git status')).toBe(false);
  });
  it('제어 문자(줄바꿈 · CR · ESC · DEL · C1)를 찾는다', () => {
    for (const n of [0, 9, 10, 13, 27, 127, 0x9b]) expect(hasHidden(`echo a${ch(n)}b`)).toBe(true);
  });
  it('방향 바꾸기 · 폭 없는 글자를 찾는다', () => {
    for (const n of [0x61c, 0x200b, 0x200d, 0x200e, 0x202e, 0x2066, 0x2069, 0x2060, 0xfeff]) expect(hasHidden(`echo a${ch(n)}b`)).toBe(true);
  });
  it('여러 줄 글은 탭 · 줄바꿈만 허용', () => {
    expect(hasHidden('# 규칙\n\t- 한국어로\r\n', true)).toBe(false);
    expect(hasHidden(`# 규칙\n${ch(0x202e)}숨김`, true)).toBe(true);
    expect(hasHidden(`a${ch(27)}[2K`, true)).toBe(true);
  });
});
