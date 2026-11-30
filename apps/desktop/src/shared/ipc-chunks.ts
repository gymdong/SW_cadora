/**
 * 긴 문자열을 IPC 메시지 하나에 담을 수 있는 크기로 나눈다(순서대로 보내면 원래 문자열이 된다).
 * UTF-16 서로게이트 쌍(이모지 등)은 둘로 쪼개지 않는다. 쪼개면 받는 쪽에서 깨진 글자(U+FFFD)가 된다.
 */
export function splitForIpc(text: string, max: number): string[] {
  if (!Number.isInteger(max) || max < 2) throw new RangeError('max는 2 이상의 정수여야 해요.');
  if (text.length <= max) return [text];
  const parts: string[] = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(i + max, text.length);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
    }
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}
