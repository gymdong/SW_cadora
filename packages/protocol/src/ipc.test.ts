import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ipcEnvelopeSchema, unwrapIpcEnvelope } from './index';

describe('IPC 응답 전송 형식', () => {
  it('성공과 직렬화 가능한 오류를 구분한다', () => {
    expect(ipcEnvelopeSchema.safeParse({ ok: true, value: { id: '1' } }).success).toBe(true);
    expect(ipcEnvelopeSchema.safeParse({ ok: false, error: { code: 'forbidden', message: '권한이 없습니다.' } }).success).toBe(true);
    expect(ipcEnvelopeSchema.safeParse({ ok: false, error: { message: 'error' } }).success).toBe(false);
    expect(ipcEnvelopeSchema.safeParse({ ok: true, value: 1, error: {} }).success).toBe(false);
  });
  it('preload가 성공값을 반환하고 실패를 원문 없는 오류 객체로 전달한다', () => {
    expect(unwrapIpcEnvelope({ ok: true, value: { id: 'ws1' } }, z.object({ id: z.string() }))).toEqual({ id: 'ws1' });
    expect(() => unwrapIpcEnvelope({ ok: false, error: { code: 'forbidden', message: 'denied' } }, z.string())).toThrowError();
    try { unwrapIpcEnvelope({ ok: true, value: 'private payload' }, z.number()); }
    catch (error) { expect(error).toEqual({ code: 'internal_error', message: '잘못된 IPC 응답입니다.' }); }
  });
});
