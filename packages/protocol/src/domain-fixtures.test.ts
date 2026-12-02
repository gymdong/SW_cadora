import { describe, expect, it } from 'vitest';
import cases from '../fixtures/domain.json';
import { memberSchema, userSchema, workspaceSchema } from './index';

describe('서버와 공유하는 도메인 계약', () => {
  it.each(cases)('$kind', ({ kind, value, valid }) => {
    const schema = kind === 'user' ? userSchema : kind === 'workspace' ? workspaceSchema : memberSchema;
    expect(schema.safeParse(value).success).toBe(valid);
  });
});
