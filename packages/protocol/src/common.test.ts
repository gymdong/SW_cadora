import { describe, expect, it } from 'vitest';
import { apiErrorSchema, seqSchema } from './index';

describe('공통 API 타입', () => {
  it('큰 순번을 정밀도 손실 없이 10진 문자열로 유지한다', () => {
    expect(seqSchema.parse('9007199254740993')).toBe('9007199254740993');
    expect(seqSchema.parse('0')).toBe('0');
    expect(seqSchema.parse('9223372036854775807')).toBe('9223372036854775807');
    for (const value of [0, -1, '', '-1', '1.0', '1e3', ' 1', '00', '01', '9223372036854775808']) {
      expect(seqSchema.safeParse(value).success).toBe(false);
    }
  });

  it('문서의 오류 봉투를 검증한다', () => {
    expect(apiErrorSchema.safeParse({ error: { code: 'config_conflict', message: 'stale', details: { current: 13 } } }).success).toBe(true);
    expect(apiErrorSchema.safeParse({ error: { code: '', message: 'error' } }).success).toBe(false);
    expect(apiErrorSchema.safeParse({ error: { code: 'forbidden' } }).success).toBe(false);
  });
});
