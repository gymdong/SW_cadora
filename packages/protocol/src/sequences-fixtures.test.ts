import { describe, expect, it } from 'vitest';
import cases from '../fixtures/sequences.json';
import { seqSchema } from './index';

describe('서버와 공유하는 순번 계약', () => {
  it.each(cases)('$value', ({ value, valid }) => {
    expect(seqSchema.safeParse(value).success).toBe(valid);
  });
});
