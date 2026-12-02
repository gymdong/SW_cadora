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
