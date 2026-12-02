import { describe, expect, it } from 'vitest';
import cases from '../fixtures/errors.json';
import { apiErrorSchema } from './index';

describe('서버와 공유하는 REST 오류 계약', () => {
  it.each(cases)('$value', ({ value, valid }) => expect(apiErrorSchema.safeParse(value).success).toBe(valid));
});
