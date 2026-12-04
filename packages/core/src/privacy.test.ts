import { describe, expect, it } from 'vitest';
import { privacyCheck } from './index';
import cases from '../fixtures/privacy.json';

describe('전송 전 개인정보 검사', () => {
  it.each(cases)('$name', ({ payload, rejected }) => {
    expect(privacyCheck(payload).filter((item) => !item.ok).map((item) => item.label)).toEqual(rejected);
  });

  it('긴 적대적 입력도 입력 길이에 비례해 끝난다', () => {
    for (const input of ['a'.repeat(1_000_000), '://a:'.repeat(200_000), 'a@'.repeat(500_000), 'x'.repeat(900_000) + '@a']) {
      const start = Date.now();
      privacyCheck({ detail: input });
      expect(Date.now() - start).toBeLessThan(2_000);
    }
  });
});
