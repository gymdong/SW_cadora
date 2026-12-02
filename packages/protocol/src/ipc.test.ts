import { describe, expect, it } from 'vitest';
import { ipcEnvelopeSchema } from './index';

describe('IPC 응답 전송 형식', () => {
  it('성공과 직렬화 가능한 오류를 구분한다', () => {
    expect(ipcEnvelopeSchema.safeParse({ ok: true, value: { id: '1' } }).success).toBe(true);
    expect(ipcEnvelopeSchema.safeParse({ ok: false, error: { code: 'forbidden', message: '권한이 없습니다.' } }).success).toBe(true);
    expect(ipcEnvelopeSchema.safeParse({ ok: false, error: { message: 'error' } }).success).toBe(false);
    expect(ipcEnvelopeSchema.safeParse({ ok: true, value: 1, error: {} }).success).toBe(false);
  });
});
