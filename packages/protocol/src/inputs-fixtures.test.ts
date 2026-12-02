import { describe, expect, it } from 'vitest';
import cases from '../fixtures/inputs.json';
import { configHistoryLimitSchema, eventLimitSchema, workspaceNameSchema } from './index';

describe('서버와 공유하는 입력 제한 사례', () => {
  it.each(cases)('$kind: $value', ({ kind, value, valid, normalized }) => {
    const schema = kind === 'name' ? workspaceNameSchema : kind === 'eventLimit' ? eventLimitSchema : configHistoryLimitSchema;
    const result = schema.safeParse(value);
    expect(result.success).toBe(valid);
    if (result.success) expect(result.data).toBe(normalized);
  });
});
