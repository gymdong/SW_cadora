import { describe, expect, it } from 'vitest';
import { privacyCheck } from './index';
import cases from '../fixtures/privacy.json';

describe('전송 전 개인정보 검사', () => {
  it.each(cases)('$name', ({ payload, rejected }) => {
    expect(privacyCheck(payload).filter((item) => !item.ok).map((item) => item.label)).toEqual(rejected);
  });
});
