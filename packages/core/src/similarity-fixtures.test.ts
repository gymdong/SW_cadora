import { describe, expect, it } from 'vitest';
import { titleSimilarity } from './index';
import cases from '../fixtures/title-similarity.json';

describe('서버와 공유하는 제목 유사도 사례', () => {
  it.each(cases)('$a / $b', ({ a, b, expected }) => {
    expect(titleSimilarity(a, b)).toBeCloseTo(expected, 12);
  });
});
