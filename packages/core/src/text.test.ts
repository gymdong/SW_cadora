import { describe, expect, it } from 'vitest';
import { maskEnv, maskSecrets, suggestBranch, titleSimilarity } from './index';

describe('작업 제목 규칙', () => {
  it('불용어만 있으면 유사도는 0이고 동일한 의미 단어는 1이다', () => {
    expect(titleSimilarity('구현 작업', '작업 구현')).toBe(0);
    expect(titleSimilarity('회원가입 API 구현', '회원가입 API 개발')).toBe(1);
    expect(titleSimilarity('회원가입', '결제')).toBe(0);
  });

  it('제목 순서와 긴 단어를 우선해 브랜치를 제안한다', () => {
    expect(suggestBranch('회원가입 API 구현')).toBe('feature/signup-api');
    expect(suggestBranch('로그인 로그인')).toBe('feature/login');
    expect(suggestBranch('새 기능', 7)).toBe('feature/task-7');
  });
});

describe('로컬 마스킹', () => {
  it('지원하는 토큰과 연결 문자열의 비밀번호를 가린다', () => {
    expect(maskSecrets('sk-12345678 ghp_1234567890 mysql://user:password@db'))
      .toBe('sk-•••••••• ghp_•••••••• mysql://user:••••••@db');
  });

  it('민감한 환경변수는 전체 값을 가리고 나머지는 알려진 비밀 패턴을 가린다', () => {
    expect(maskEnv('MY_TOKEN', 'secret-value')).toBe('••••••••');
    expect(maskEnv('MESSAGE', 'sk-12345678')).toBe('sk-••••••••');
  });
});
