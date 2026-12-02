import { describe, expect, it } from 'vitest';
import cases from '../fixtures/snapshot.json';
import { snapshotSchema } from './index';

describe('서버와 공유하는 스냅샷 계약', () => {
  it.each(cases)('$name', ({ value, valid }) => expect(snapshotSchema.safeParse(value).success).toBe(valid));
});
