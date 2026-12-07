/**
 * 화면에 보이지 않거나 글자 순서를 바꿔 보이게 하는 글자: 제어 문자(C0 · DEL · C1), 방향 표시(LRM · RLM · ALM · 방향 덮어쓰기 · 격리),
 * 폭 없는 글자(ZWSP · ZWJ · BOM 등). 팀장이 정한 명령 · AI 규칙을 확인 창에 보여 줄 때, 보인 내용과 실제로 실행 · 저장되는 내용이 달라지지 않게 거절한다.
 * multiline이면 탭 · 줄바꿈(\t \n \r)은 허용한다(AI 규칙 같은 여러 줄 글).
 */
export function hasHidden(s: string, multiline = false): boolean {
  for (const c of s) {
    const n = c.codePointAt(0) ?? 0;
    if (multiline && (n === 9 || n === 10 || n === 13)) continue;
    if (hiddenCode(n)) return true;
  }
  return false;
}

/** hasHidden이 거절하는 글자인가(코드 값으로 판단한다). */
export function hiddenCode(n: number): boolean {
  return (
    n < 32 ||
    (n >= 0x7f && n <= 0x9f) ||
    n === 0x61c ||
    n === 0xfeff ||
    (n >= 0x200b && n <= 0x200f) ||
    (n >= 0x202a && n <= 0x202e) ||
    (n >= 0x2060 && n <= 0x2064) ||
    (n >= 0x2066 && n <= 0x2069)
  );
}

/** 숨은 글자를 공백으로 바꾼다(팀에 보내는 작업 제목 · 에이전트 입력창에 넣는 알림 문장). */
export function stripHidden(s: string): string {
  let out = '';
  for (const c of s) out += hiddenCode(c.codePointAt(0) ?? 0) ? ' ' : c;
  return out;
}
