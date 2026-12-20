/**
 * 터미널·에이전트에 넘길 환경변수(보안: API 키 유출 방지).
 * 앱 프로세스의 환경을 통째로 넘기지 않고 허용 목록만 넘긴다. 그래서 개발 도구가 앱에 남긴
 * ELECTRON_*, NODE_OPTIONS, npm_* 같은 값이나 다른 프로그램의 토큰이 자식 프로세스로 새지 않는다.
 * 워크스페이스에 저장한 환경변수(복호화한 값)는 그 워크스페이스의 프로세스에만 더한다.
 */
const ALLOW = [
  'SystemRoot', 'windir', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'USERDOMAIN',
  'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
  'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'PSModulePath', 'SystemDrive', 'COMPUTERNAME',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'USER', 'LOGNAME',
  'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY',
  // macOS: 사용자별 임시 폴더와 문자 인코딩
  'TMPDIR', 'LC_CTYPE',
];
const ALLOW_LOWER = new Set(ALLOW.map((k) => k.toLowerCase()));

/**
 * 프록시·인증서 설정: 학교·회사 프록시나 백신의 HTTPS 검사 환경에서 claude·npm·git이 동작하려면 필요하다.
 * 사용자 환경에 있으면 넘기고, 워크스페이스 환경변수로 바꿔 쓸 수도 있다(대소문자 구분 없이 비교).
 */
const PASS_THROUGH = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

/**
 * 개발 도구 설치 경로(값이 폴더 경로인 변수): JDK·Android SDK·Go·Rust·nvm 같은 도구를 터미널과 에이전트가 찾게 한다.
 * 비밀값이 아니라서 사용자 환경에 있으면 넘기고, 워크스페이스 환경변수로 바꿔 쓸 수도 있다.
 */
const TOOL_PATHS = [
  'JAVA_HOME', 'JDK_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'GOROOT', 'GOPATH', 'CARGO_HOME', 'RUSTUP_HOME',
  'NVM_HOME', 'NVM_SYMLINK', 'NVM_DIR', 'PNPM_HOME', 'VOLTA_HOME', 'BUN_INSTALL', 'DENO_INSTALL', 'PYENV', 'PYENV_ROOT',
  'PYENV_HOME', 'GRADLE_HOME', 'MAVEN_HOME', 'M2_HOME', 'DOTNET_ROOT', 'FLUTTER_ROOT', 'VCPKG_ROOT', 'ChocolateyInstall', 'SCOOP',
];
const PASS_LOWER = new Set([...PASS_THROUGH, ...TOOL_PATHS].map((k) => k.toLowerCase()));

/** Windows: 이 변수가 있으면 cmd.exe·CreateProcess가 실행 파일을 현재 폴더에서 먼저 찾지 않는다. */
export const EXE_CWD_GUARD = 'NoDefaultCurrentDirectoryInExePath';

/** Cadora가 정하는 값: 워크스페이스 환경변수로 덮어쓸 수 없다. */
const RESERVED_EXTRA = [EXE_CWD_GUARD, 'CADORA_HOOK_URL', 'CADORA_HOOK_TOKEN', 'CADORA_RUN_ID'];
const RESERVED_LOWER = new Set([...ALLOW, ...RESERVED_EXTRA].map((k) => k.toLowerCase()));

/** 워크스페이스 환경변수로 쓸 수 없는 이름(PATH 같은 시스템 값, Cadora가 넣는 값). */
export function isReservedEnvName(name: string): boolean {
  return RESERVED_LOWER.has(name.toLowerCase());
}

export function baseEnv(source: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    const key = k.toLowerCase();
    if (typeof v === 'string' && (ALLOW_LOWER.has(key) || PASS_LOWER.has(key))) out[k] = v;
  }
  // macOS: Finder로 켠 앱에는 LANG이 없어서 셸·Claude Code가 C 로캘(ASCII)로 뜨고 한글이 깨진다. 터미널 앱처럼 UTF-8을 정해 준다.
  if (platform === 'darwin' && !out['LANG'] && !out['LC_ALL'] && !out['LC_CTYPE']) out['LANG'] = 'en_US.UTF-8';
  out['TERM'] = out['TERM'] || 'xterm-256color';
  out['COLORTERM'] = 'truecolor';
  return out;
}

/**
 * 값을 넣는다. Windows는 환경변수 이름의 대소문자를 가리지 않아서, 대소문자만 다른 이름이 둘 남으면
 * 어느 값이 쓰일지 알 수 없다. 그래서 Windows에서는 같은 이름(대소문자 무시)을 먼저 지운다.
 */
export function setEnvVar(env: Record<string, string>, name: string, value: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') for (const k of Object.keys(env)) if (k.toLowerCase() === name.toLowerCase()) delete env[k];
  env[name] = value;
}

/** 워크스페이스 환경변수를 더한다. 시스템 값(PATH 등)과 Cadora가 정하는 값은 덮어쓰지 않는다. */
export function withWorkspaceEnv(base: Record<string, string>, extra: Record<string, string>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (isReservedEnvName(k)) continue;
    setEnvVar(out, k, v, platform);
  }
  return out;
}

let exeGuardAddedByApp = false;

/**
 * Windows: 앱 프로세스의 실행 파일 찾기에서 현재 폴더를 빼도록 표시한다(앱이 띄우는 where.exe·taskkill 등).
 * 사용자가 이미 정해 둔 값은 건드리지 않는다. 앱이 넣은 값은 외부 앱(launchEnv)에 넘기지 않는다.
 */
export function guardExeLookup(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32') return;
  if (Object.keys(env).some((k) => k.toLowerCase() === EXE_CWD_GUARD.toLowerCase())) return;
  env[EXE_CWD_GUARD] = '1';
  exeGuardAddedByApp = true;
}

/** guardExeLookup이 사용자 대신 넣은 값인지(외부 앱 환경에서 뺄지 정할 때 쓴다). */
export function exeGuardAddedByCadora(): boolean {
  return exeGuardAddedByApp;
}
