import { describe, expect, it } from 'vitest';
import { baseEnv, EXE_CWD_GUARD, guardExeLookup, isReservedEnvName, withWorkspaceEnv } from './env';
import { launchEnv } from './apps';

describe('자식 프로세스 환경변수', () => {
  it('허용 목록만 넘긴다(앱 쪽 비밀값·Electron·Node 옵션은 넘기지 않는다)', () => {
    const env = baseEnv({
      PATH: 'C:\\Windows',
      SystemRoot: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\u',
      OPENAI_API_KEY: 'sk-proj-leak',
      GITHUB_TOKEN: 'ghp_leak',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--require evil.js',
      npm_config_token: 'leak',
    });
    expect(env['PATH']).toBe('C:\\Windows');
    expect(env['USERPROFILE']).toBe('C:\\Users\\u');
    for (const k of ['OPENAI_API_KEY', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'npm_config_token']) expect(env).not.toHaveProperty(k);
  });
  it('macOS: TMPDIR·LC_CTYPE을 넘기고, 로캘이 없으면 UTF-8(LANG)을 정한다', () => {
    const mac = baseEnv({ PATH: '/usr/bin', TMPDIR: '/var/folders/x/T/', HOME: '/Users/u', OPENAI_API_KEY: 'sk-leak' }, 'darwin');
    expect(mac).toMatchObject({ PATH: '/usr/bin', TMPDIR: '/var/folders/x/T/', HOME: '/Users/u', LANG: 'en_US.UTF-8' });
    expect(mac).not.toHaveProperty('OPENAI_API_KEY');
    expect(baseEnv({ LANG: 'ko_KR.UTF-8' }, 'darwin')['LANG']).toBe('ko_KR.UTF-8');
    expect(baseEnv({ LC_CTYPE: 'UTF-8' }, 'darwin')).not.toHaveProperty('LANG');
    expect(baseEnv({ PATH: 'C:\\Windows' }, 'win32')).not.toHaveProperty('LANG');
  });
  it('워크스페이스 값은 더하되 PATH 같은 시스템 값은 덮어쓰지 않는다', () => {
    const env = withWorkspaceEnv({ PATH: 'C:\\Windows' }, { OPENAI_API_KEY: 'sk-x', PATH: 'C:\\evil' });
    expect(env['OPENAI_API_KEY']).toBe('sk-x');
    expect(env['PATH']).toBe('C:\\Windows');
  });
  it('프록시·인증서 설정은 넘긴다(학교·회사 네트워크에서 claude·npm·git이 동작하게)', () => {
    const env = baseEnv({ PATH: 'C:\\Windows', HTTPS_PROXY: 'http://proxy:8080', no_proxy: 'localhost', NODE_EXTRA_CA_CERTS: 'C:\\ca.pem', GITHUB_TOKEN: 'ghp_leak' });
    expect(env).toMatchObject({ HTTPS_PROXY: 'http://proxy:8080', no_proxy: 'localhost', NODE_EXTRA_CA_CERTS: 'C:\\ca.pem' });
    expect(env).not.toHaveProperty('GITHUB_TOKEN');
  });

  it('개발 도구 설치 경로(JAVA_HOME 등)는 넘기고, 워크스페이스 값으로 바꿀 수 있다', () => {
    const src = { PATH: 'C:\\Windows', JAVA_HOME: 'C:\\jdk-21', NVM_HOME: 'C:\\nvm', ChocolateyInstall: 'C:\\choco', OPENAI_API_KEY: 'sk-leak', AWS_SECRET_ACCESS_KEY: 'leak' };
    const env = baseEnv(src);
    expect(env).toMatchObject({ JAVA_HOME: 'C:\\jdk-21', NVM_HOME: 'C:\\nvm', ChocolateyInstall: 'C:\\choco' });
    for (const k of ['OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY']) expect(env).not.toHaveProperty(k);
    for (const n of ['JAVA_HOME', 'java_home', 'GOPATH']) expect(isReservedEnvName(n), n).toBe(false);
    expect(withWorkspaceEnv(env, { JAVA_HOME: 'D:\\jdk-17' }, 'win32')['JAVA_HOME']).toBe('D:\\jdk-17');
  });

  it('시스템 값과 Cadora가 정하는 값은 워크스페이스 환경변수로 바꿀 수 없다(대소문자 무시)', () => {
    for (const n of ['PATH', 'Path', 'ComSpec', 'SystemRoot', EXE_CWD_GUARD, 'nodefaultcurrentdirectoryinexepath', 'CADORA_HOOK_TOKEN']) expect(isReservedEnvName(n), n).toBe(true);
    for (const n of ['OPENAI_API_KEY', 'HTTPS_PROXY', 'DATABASE_URL']) expect(isReservedEnvName(n), n).toBe(false);
    const env = withWorkspaceEnv({ Path: 'C:\\Windows' }, { PATH: 'C:\\evil', path: 'C:\\evil2', [EXE_CWD_GUARD]: '0' }, 'win32');
    expect(env).toEqual({ Path: 'C:\\Windows' });
  });

  it('Windows에서는 대소문자만 다른 이름을 하나로 합친다(워크스페이스 값이 이긴다)', () => {
    const env = withWorkspaceEnv({ https_proxy: 'http://old:1' }, { HTTPS_PROXY: 'http://new:2' }, 'win32');
    expect(env).toEqual({ HTTPS_PROXY: 'http://new:2' });
    const mac = withWorkspaceEnv({ https_proxy: 'http://old:1' }, { HTTPS_PROXY: 'http://new:2' }, 'darwin');
    expect(mac).toEqual({ https_proxy: 'http://old:1', HTTPS_PROXY: 'http://new:2' });
  });

  it('Windows 앱 프로세스에 실행 파일 찾기 보호를 켜되, 사용자가 정한 값은 두고 외부 앱에는 넘기지 않는다', () => {
    const env: NodeJS.ProcessEnv = { PATH: 'C:\\Windows' };
    guardExeLookup(env, 'darwin');
    expect(env).not.toHaveProperty(EXE_CWD_GUARD);
    guardExeLookup(env, 'win32');
    expect(env[EXE_CWD_GUARD]).toBe('1');
    expect(launchEnv(env, true)).not.toHaveProperty(EXE_CWD_GUARD);
    const mine: NodeJS.ProcessEnv = { nodefaultcurrentdirectoryinexepath: 'yes' };
    guardExeLookup(mine, 'win32');
    expect(mine).toEqual({ nodefaultcurrentdirectoryinexepath: 'yes' });
    expect(launchEnv(mine, false)).toEqual({ nodefaultcurrentdirectoryinexepath: 'yes' });
  });
});
