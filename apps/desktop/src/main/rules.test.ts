import { describe, expect, it } from 'vitest';
import { classify, isValidEnvName, maskValue, NESTED_EXCLUDED_RE, toRelative } from './rules';

describe('toRelative', () => {
  it('Windows 경로를 워크스페이스 기준 상대경로로 바꾼다(대소문자 무시, 한글·공백)', () => {
    expect(toRelative('C:\\Users\\u\\작업 폴더\\src\\a.ts', 'c:\\users\\u\\작업 폴더')).toBe('src/a.ts');
    expect(toRelative('C:/Users/u/proj/prisma/schema.prisma', 'C:\\Users\\u\\proj\\')).toBe('prisma/schema.prisma');
  });
  it('폴더 밖이나 .. 로 빠져나가는 경로는 null', () => {
    expect(toRelative('C:\\Users\\u\\other\\a.ts', 'C:\\Users\\u\\proj')).toBeNull();
    expect(toRelative('C:\\Users\\u\\proj\\..\\other\\a.ts', 'C:\\Users\\u\\proj')).toBeNull();
    expect(toRelative('C:\\Users\\u\\project2\\a.ts', 'C:\\Users\\u\\proj')).toBeNull();
    expect(toRelative('C:\\Users\\u\\proj', 'C:\\Users\\u\\proj')).toBeNull();
    expect(toRelative('', 'C:\\x')).toBeNull();
  });
  it('POSIX 경로도 처리한다', () => {
    expect(toRelative('/home/u/proj/src/x.ts', '/home/u/proj')).toBe('src/x.ts');
  });
});

describe('classify', () => {
  it('공유 영향 파일을 분류한다', () => {
    expect(classify('prisma/schema.prisma')).toMatchObject({ cat: 'db-schema', shared: true });
    expect(classify('package.json')).toMatchObject({ cat: 'dependency', shared: true });
    expect(classify('docker-compose.yml')).toMatchObject({ cat: 'infra', shared: true });
    expect(classify('src/auth/login.ts')).toMatchObject({ cat: 'api' });
    expect(classify('README.md')).toMatchObject({ cat: 'docs' });
  });
  it('.txt는 문서로 분류하되 CMakeLists.txt는 코드, 앞 규칙(의존성·테스트)이 먼저다', () => {
    expect(classify('notes/memo.txt')).toMatchObject({ cat: 'docs', label: '문서' });
    expect(classify('CMakeLists.txt')).toMatchObject({ cat: 'code' });
    expect(classify('native/CMakeLists.txt')).toMatchObject({ cat: 'code' });
    expect(classify('docs/CMakeLists.txt')).toMatchObject({ cat: 'docs' });
    expect(classify('requirements.txt')).toMatchObject({ cat: 'dependency', shared: true });
    expect(classify('tests/data/input.txt')).toMatchObject({ cat: 'test' });
  });
  it('감시 제외 경로와 민감 파일은 이벤트를 만들지 않는다', () => {
    expect(classify('node_modules/x/index.js').excluded).toBe('ignored');
    expect(classify('.git/HEAD').excluded).toBe('ignored');
    expect(classify('.env').excluded).toBe('sensitive');
    expect(classify('apps/api/.env.local').excluded).toBe('sensitive');
    expect(classify('certs/dev.pem').excluded).toBe('sensitive');
    expect(classify('.ssh/id_ed25519').excluded).toBe('sensitive');
    expect(classify(null).excluded).toBe('outside');
  });
  it('모노레포·하위 저장소의 node_modules·.git·빌드 결과는 깊이와 상관없이 뺀다', () => {
    for (const p of ['packages/web/node_modules/react/index.js', 'vendor/lib/.git/HEAD', 'apps/web/.next/cache/x', 'packages/ui/dist/index.js', 'packages/ui/coverage/lcov.info']) {
      expect(classify(p).excluded, p).toBe('ignored');
    }
    // build·out·release는 맨 위만 뺀다(소스 폴더 이름으로도 쓰인다). .github·.gitignore는 감시한다.
    expect(classify('build/app.js').excluded).toBe('ignored');
    expect(classify('scripts/build/run.ts').excluded).toBeUndefined();
    expect(classify('.github/workflows/ci.yml')).toMatchObject({ cat: 'infra' });
    expect(classify('.gitignore').excluded).toBeUndefined();
    expect(classify('src/distance.ts').excluded).toBeUndefined();
  });
  it('감시기(@parcel/watcher)에 넘기는 패턴은 Windows·macOS 구분자 모두에서 폴더와 그 안을 뺀다', () => {
    for (const p of ['node_modules', 'packages\\web\\node_modules', 'packages\\web\\node_modules\\react\\index.js', 'packages/web/node_modules/x', 'sub\\.git\\HEAD', 'a/dist']) {
      expect(NESTED_EXCLUDED_RE.test(p), p).toBe(true);
    }
    for (const p of ['src\\app.ts', '.github\\workflows\\ci.yml', 'src/distance.ts', 'my_node_modules/x', '.gitignore']) {
      expect(NESTED_EXCLUDED_RE.test(p), p).toBe(false);
    }
    expect(NESTED_EXCLUDED_RE.flags).toBe(''); // @parcel/watcher는 플래그가 있는 정규식을 받지 않는다
  });
  it('민감 파일·제외 경로는 대소문자를 가리지 않는다(Windows는 .ENV와 .env가 같은 파일)', () => {
    for (const p of ['.ENV', '.Env.local', 'KEY.PEM', 'certs/Server.Key', 'Secrets/a.txt', 'config/Credentials.json', '.ssh/ID_RSA'])
      expect(classify(p).excluded, p).toBe('sensitive');
    for (const p of ['Node_Modules/x/index.js', 'packages/a/.GIT/config', 'Release/app.dll', 'Build/x.obj', 'packages/a/Dist/x.js'])
      expect(classify(p).excluded, p).toBe('ignored');
    expect(classify('src/Build/index.ts').excluded).toBeUndefined(); // 맨 위가 아니면 소스 폴더 이름일 수 있다
  });

  it('.env.example은 민감 파일이 아니라 인프라 변경이다', () => {
    expect(classify('.env.example')).toMatchObject({ cat: 'infra' });
  });
});

describe('환경변수 가리기', () => {
  it('비밀값 이름은 값을 전혀 보이지 않는다', () => {
    expect(maskValue('OPENAI_API_KEY', 'sk-proj-abcdefghijklmnop')).toBe('••••••••');
    expect(maskValue('DATABASE_URL', 'postgres://a:b@h/db')).toBe('••••••••');
  });
  it('비밀처럼 보이지 않는 이름이어도 값을 전혀 보이지 않는다', () => {
    expect(maskValue('CLAUDE_AUTH', 'sk-ant-abcdef')).toBe('••••••••');
    expect(maskValue('NODE_ENV', 'development')).toBe('••••••••');
  });
  it('이름 형식을 검사한다', () => {
    expect(isValidEnvName('OPENAI_API_KEY')).toBe(true);
    expect(isValidEnvName('1BAD')).toBe(false);
    expect(isValidEnvName('BAD-NAME')).toBe(false);
    expect(isValidEnvName('A=B')).toBe(false);
  });
});
