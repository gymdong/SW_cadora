/** 작업 제목과 마스킹 규칙은 prototype/sim.js를 기준으로 한다. */
const STOPWORDS = new Set(['구현', '작업', '기능', '수정', '추가', '개발', '만들기', '처리', '및', '개선']);

function titleTokens(title: string): Set<string> {
  const words = title.toLowerCase().split(/[\s·,./\-_()[\]]+/).filter((word) => word && !STOPWORDS.has(word));
  const tokens = new Set<string>();
  for (const word of words) {
    if (/^[a-z0-9]+$/.test(word) || word.length === 1) {
      tokens.add(word);
    } else {
      for (let i = 0; i < word.length - 1; i++) tokens.add(word.slice(i, i + 2));
    }
  }
  return tokens;
}

export function titleSimilarity(a: string, b: string): number {
  const first = titleTokens(a);
  const second = titleTokens(b);
  if (!first.size || !second.size) return 0;
  let intersection = 0;
  for (const token of first) if (second.has(token)) intersection++;
  return intersection / (first.size + second.size - intersection);
}

const BRANCH_DICT: readonly (readonly [string, string])[] = [
  ['비밀번호', 'password'], ['재설정', 'reset'], ['회원가입', 'signup'], ['로그인', 'login'],
  ['인증', 'auth'], ['회원', 'member'], ['폼', 'form'], ['메일', 'mail'], ['결제', 'payment'],
  ['검색', 'search'], ['프로필', 'profile'], ['알림', 'notification'], ['대시보드', 'dashboard'],
  ['게시판', 'board'], ['댓글', 'comment'], ['업로드', 'upload'], ['관리자', 'admin'],
  ['스키마', 'schema'], ['테스트', 'test'], ['배포', 'deploy'], ['문서', 'docs'], ['채팅', 'chat'],
  ['api', 'api'], ['ui', 'ui'],
];

export function suggestBranch(title: string, fallbackN = 1): string {
  const text = title.toLowerCase();
  const hits: { index: number; length: number; slug: string }[] = [];
  for (const [word, slug] of BRANCH_DICT) {
    let index = text.indexOf(word);
    while (index !== -1) {
      hits.push({ index, length: word.length, slug });
      index = text.indexOf(word, index + word.length);
    }
  }
  hits.sort((a, b) => a.index - b.index || b.length - a.length);
  const picked: string[] = [];
  let end = -1;
  for (const hit of hits) {
    if (hit.index < end) continue;
    if (!picked.includes(hit.slug)) picked.push(hit.slug);
    end = hit.index + hit.length;
  }
  return `feature/${picked.slice(0, 2).join('-') || `task-${fallbackN || 1}`}`;
}

export function maskSecrets(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-••••••••')
    .replace(/\bghp_[A-Za-z0-9]{10,}/g, 'ghp_••••••••')
    .replace(/\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/([^:\s/@]+):([^@\s]+)@/g, '$1://$2:••••••@');
}

export function maskEnv(name: string, value: string): string {
  return /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|DATABASE_URL|PRIVATE)/i.test(name) ? '••••••••' : maskSecrets(value);
}
