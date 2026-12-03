import { z } from 'zod';

/** main과 preload 사이에서만 사용하며 renderer에는 성공값 또는 오류를 전달한다. */
export const ipcErrorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export const ipcEnvelopeSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: ipcErrorSchema }),
]);
export type IpcError = z.infer<typeof ipcErrorSchema>;
export type IpcEnvelope<T> = { ok: true; value: T } | { ok: false; error: IpcError };

/** IPC 응답은 Electron 예외 직렬화에 의존하지 않고 성공값을 반환하거나 오류 객체를 던진다. */
export function unwrapIpcEnvelope<T>(payload: unknown, valueSchema: z.ZodType<T>): T {
  const envelope = ipcEnvelopeSchema.safeParse(payload);
  if (!envelope.success) throw { code: 'internal_error', message: '잘못된 IPC 응답입니다.' } satisfies IpcError;
  if (!envelope.data.ok) throw envelope.data.error;
  const value = valueSchema.safeParse(envelope.data.value);
  if (!value.success) throw { code: 'internal_error', message: '잘못된 IPC 응답입니다.' } satisfies IpcError;
  return value.data;
}
