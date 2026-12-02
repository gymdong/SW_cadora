import { z } from 'zod';

/** 선행·후행 공백 제거 후 Unicode 코드 포인트 수를 검사한다. */
const boundedText = (max: number) => z.string().trim().refine((text) => {
  const length = [...text].length;
  return length >= 1 && length <= max;
});
export const workspaceNameSchema = boundedText(100);
export const taskTitleSchema = boundedText(200);

/** 쿼리로 전달하는 limit은 비어 있지 않은 10진 정수여야 한다. */
function listLimit(defaultValue: number, max: number) {
  return z.string().regex(/^[0-9]+$/).refine((text) => Number.isSafeInteger(Number(text)) && Number(text) >= 1 && Number(text) <= max).transform(Number).optional().transform((value) => value ?? defaultValue);
}
export const eventLimitSchema = listLimit(100, 500);
export const configHistoryLimitSchema = listLimit(20, 100);
