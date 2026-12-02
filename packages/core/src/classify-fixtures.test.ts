import { describe, expect, it } from 'vitest';
import cases from '../fixtures/classify.json';
import { classify } from './index';

describe('서버와 공유하는 파일 분류 사례', () => {
  it.each(cases)('$path', (item) => {
    const result = classify(item.path);
    if (item.category) expect(result).toMatchObject({ cat: item.category });
    else expect(result).toMatchObject({ excluded: item.excluded });
  });
});
