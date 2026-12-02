import { describe, expect, it } from 'vitest';
import cases from '../fixtures/config.json';
import { sharedConfigSchema, viewerConfigSchema } from './index';

describe('서버와 공유하는 설정 공개 계약', () => {
  it.each(cases)('$kind', ({ kind, value, valid }) => {
    expect((kind === 'shared' ? sharedConfigSchema : viewerConfigSchema).safeParse(value).success).toBe(valid);
  });
});
