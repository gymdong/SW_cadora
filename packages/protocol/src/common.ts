import { z } from 'zod';

/** REST와 WebSocket의 이벤트 순번은 숫자가 아닌 10진 문자열이다. */
const MAX_SEQ = '9223372036854775807';
export const seqSchema = z.string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((value) => value.length < MAX_SEQ.length || (value.length === MAX_SEQ.length && value <= MAX_SEQ));
export type Seq = z.infer<typeof seqSchema>;

/** API §0 공통 오류 봉투. code는 향후 추가될 오류를 위해 문자열로 유지한다. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
