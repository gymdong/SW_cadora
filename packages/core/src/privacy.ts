/** 송신 전 검사 결과에는 검사 이름과 통과 여부만 포함하며 입력 원문은 반환하지 않는다. */
export interface PrivacyCheckResult {
  label: string;
  ok: boolean;
}

/**
 * JSON 직렬화 가능한 이벤트를 프로토타입과 API의 금지 항목 기준으로 검사한다.
 * 서버(PrivacyCheck.java)와 같은 판정이며, 긴 입력에서도 입력 길이에 비례해 끝나도록
 * 이메일은 연속 구간의 첫 글자에서만 시작하고 URL 비밀번호 칸은 '/'를 넘지 않는다.
 */
export function privacyCheck(payload: unknown): PrivacyCheckResult[] {
  const serialized = JSON.stringify(payload || {});
  return [
    { label: '코드 본문', ok: !/"(old_string|new_string|content|diff|code|patch)":/.test(serialized) },
    { label: '프롬프트 원문', ok: !/"prompt":/.test(serialized) },
    { label: 'OS 절대경로', ok: !/(?:^|[^A-Za-z0-9+.-])[A-Za-z]:(\\\\|\/)|\/Users\/|\/home\//.test(serialized) && !/(?<!\\)\\\\\\\\[^\\"]+\\\\/.test(serialized) },
    { label: '토큰 · 비밀값', ok: !/\bsk-[A-Za-z0-9_-]{8,}|\bghp_[A-Za-z0-9]{10,}|:\/\/[^:\s/@"]+:[^@\s"/]+@/.test(serialized) },
    { label: '쿠키 · 이메일', ok: !/cookie/i.test(serialized) && !/(?<![\w.+-])[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(serialized) },
  ];
}
