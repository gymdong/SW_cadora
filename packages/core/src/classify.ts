export type Category = 'db-schema' | 'dependency' | 'infra' | 'test' | 'api' | 'ui' | 'docs' | 'code';
export type Classification = { cat: Category; label: string; shared?: true } | { excluded: 'outside' | 'ignored' | 'sensitive'; reason: string };

const categories: Record<Category, { label: string; shared?: true }> = {
  'db-schema': { label: 'DB 스키마', shared: true }, dependency: { label: '의존성', shared: true },
  infra: { label: '인프라 · 환경', shared: true }, test: { label: '테스트' }, api: { label: 'API' },
  ui: { label: 'UI' }, docs: { label: '문서' }, code: { label: '코드' },
};
const ignored = [/(^|\/)(node_modules|\.git|dist|build|out|release|coverage|\.next)\//i];
const sensitive = [/(^|\/)\.env$/i, /(^|\/)\.env\.(?!example$)[^/]+$/i, /\.(pem|key|p12|pfx)$/i, /(^|\/)id_(rsa|ed25519)/i, /(^|\/)secrets?\//i, /(^|\/)credentials/i];
const classifiers: ReadonlyArray<readonly [Category, (path: string) => boolean]> = [
  ['db-schema', (p) => /(^|\/)schema\.prisma$/.test(p) || /(^|\/)migrations?\//.test(p) || /\.sql$/.test(p)],
  ['dependency', (p) => /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml)$/.test(p)],
  ['infra', (p) => /(^|\/)(docker-compose(\.[\w-]+)?\.ya?ml|compose\.ya?ml|Dockerfile)$/.test(p) || /^(infra|deploy)\//.test(p) || /(^|\/)\.env\.example$/.test(p) || /^\.github\/workflows\//.test(p)],
  ['test', (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /^(tests?|__tests__)\//.test(p)],
  ['api', (p) => /^src\/(api|auth|routes|server|services|mail)\//.test(p)],
  ['ui', (p) => /^src\/(pages|components|app|styles|ui)\//.test(p) || /\.(tsx|jsx|css|scss)$/.test(p)],
  // .txt는 문서로 보되 CMake 빌드 파일(CMakeLists.txt)은 코드로 남긴다.
  ['docs', (p) => /\.(md|mdx)$/.test(p) || /^docs\//.test(p) || (/\.txt$/.test(p) && !/(^|\/)CMakeLists\.txt$/.test(p))],
];

export function classify(path: string | null): Classification {
  if (!path || path.includes('\\') || path.includes('\0') || path.includes(':') || path.startsWith('/') || path.split('/').some((part) => !part || part === '.' || part === '..')) {
    return { excluded: 'outside', reason: '유효한 프로젝트 상대경로가 아님 — 공유하지 않음' };
  }
  if (ignored.some((rule) => rule.test(path))) return { excluded: 'ignored', reason: '기본 감시 제외 경로' };
  if (sensitive.some((rule) => rule.test(path))) return { excluded: 'sensitive', reason: '민감 파일 — 경로·내용 모두 전송하지 않음' };
  const category = classifiers.find(([, matches]) => matches(path))?.[0] ?? 'code';
  return { cat: category, ...categories[category] };
}
