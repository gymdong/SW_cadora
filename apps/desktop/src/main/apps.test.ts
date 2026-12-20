import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { AppLauncher, findDiscord, findVsCode, launchEnv, planLaunch, type FindDeps } from './apps';

const HOME = 'C:\\Users\\student';
const LOCAL = `${HOME}\\AppData\\Local`;
const USER_CODE = `${LOCAL}\\Programs\\Microsoft VS Code\\Code.exe`;

function deps(files: string[], env: NodeJS.ProcessEnv = {}, dirs: string[] = []): FindDeps {
  const f = new Set(files.map((p) => p.toLowerCase()));
  const d = new Set(dirs.map((p) => p.toLowerCase()));
  return {
    env: { LOCALAPPDATA: LOCAL, ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', PATH: 'C:\\Windows\\system32', ...env },
    platform: 'win32',
    isFile: (p) => f.has(p.toLowerCase()),
    isDir: (p) => d.has(p.toLowerCase()),
  };
}

describe('외부 앱 찾기(VS Code · Discord)', () => {
  it('VS Code: 사용자 설치 → 시스템 설치 순서, 없으면 null', () => {
    expect(findVsCode(deps([USER_CODE]))).toBe(USER_CODE);
    expect(findVsCode(deps(['C:\\Program Files\\Microsoft VS Code\\Code.exe']))).toBe('C:\\Program Files\\Microsoft VS Code\\Code.exe');
    expect(findVsCode(deps([]))).toBeNull();
    expect(findVsCode({ ...deps([USER_CODE]), platform: 'linux' })).toBeNull();
  });

  it('VS Code: PATH의 ...\\bin\\code.cmd 옆 Code.exe를 쓴다(code.cmd 자체는 실행하지 않는다)', () => {
    const custom = 'D:\\Tools\\VSCode';
    const d = deps([`${custom}\\bin\\code.cmd`, `${custom}\\Code.exe`], { PATH: `C:\\Windows\\system32;"${custom}\\bin";relative\\bin` });
    expect(findVsCode(d)).toBe(`${custom}\\Code.exe`);
    // bin 폴더가 아니거나, Code.exe가 없거나, 상대 경로면 쓰지 않는다
    expect(findVsCode(deps([`${custom}\\code.cmd`, 'D:\\Code.exe'], { PATH: custom }))).toBeNull();
    expect(findVsCode(deps([`${custom}\\bin\\code.cmd`], { PATH: `${custom}\\bin` }))).toBeNull();
    expect(findVsCode(deps(['relative\\bin\\code.cmd', 'relative\\Code.exe'], { PATH: 'relative\\bin' }))).toBeNull();
  });

  it('VS Code Insiders는 정식판이 없을 때만', () => {
    const ins = `${LOCAL}\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe`;
    expect(findVsCode(deps([ins]))).toBe(ins);
    expect(findVsCode(deps([ins, USER_CODE]))).toBe(USER_CODE);
  });

  it('Discord: Update.exe --processStart (정식판 → PTB → Canary)', () => {
    expect(findDiscord(deps([`${LOCAL}\\Discord\\Update.exe`]))).toEqual({ file: `${LOCAL}\\Discord\\Update.exe`, args: ['--processStart', 'Discord.exe'], cwd: `${LOCAL}\\Discord` });
    expect(findDiscord(deps([`${LOCAL}\\DiscordPTB\\Update.exe`]))?.args).toEqual(['--processStart', 'DiscordPTB.exe']);
    expect(findDiscord(deps([]))).toBeNull();
    expect(findDiscord(deps([`relative\\Discord\\Update.exe`], { LOCALAPPDATA: 'relative' }))).toBeNull();
  });

  it('VS Code 실행 계획: 폴더는 전체 경로이고 있어야 한다. 시연(폴더 없음)은 인자 없이', () => {
    const folder = `${HOME}\\Documents\\Cadora\\알고리즘 & 과제 %PATH% ^2`;
    expect(planLaunch('vscode', folder, deps([USER_CODE], {}, [folder]))).toEqual({ file: USER_CODE, args: [folder], cwd: folder });
    expect(planLaunch('vscode', null, deps([USER_CODE]))).toEqual({ file: USER_CODE, args: [], cwd: `${LOCAL}\\Programs\\Microsoft VS Code` });
    expect(() => planLaunch('vscode', folder, deps([USER_CODE]))).toThrow('폴더');
    expect(() => planLaunch('vscode', '--inspect=9229', deps([USER_CODE], {}, ['--inspect=9229']))).toThrow('폴더');
    expect(planLaunch('vscode', folder, deps([], {}, [folder]))).toBeNull();
  });

  it('macOS: /Applications → ~/Applications의 앱 번들을 셸 없이 /usr/bin/open -a로 연다', () => {
    const mac = (dirs: string[], env: NodeJS.ProcessEnv = { HOME: '/Users/student' }): FindDeps => {
      const d = new Set(dirs);
      return { env, platform: 'darwin', isFile: () => false, isDir: (p) => d.has(p) };
    };
    const CODE = '/Applications/Visual Studio Code.app';
    const USER_INSIDERS = '/Users/student/Applications/Visual Studio Code - Insiders.app';
    expect(findVsCode(mac([CODE]))).toBe(CODE);
    expect(findVsCode(mac([USER_INSIDERS]))).toBe(USER_INSIDERS);
    expect(findVsCode(mac([USER_INSIDERS, CODE]))).toBe(CODE);
    expect(findVsCode(mac([]))).toBeNull();
    // HOME이 절대경로가 아니면 ~/Applications는 찾지 않는다
    expect(findVsCode(mac(['relative/Applications/Visual Studio Code.app'], { HOME: 'relative' }))).toBeNull();
    expect(findDiscord(mac(['/Applications/Discord.app']))).toEqual({ file: '/usr/bin/open', args: ['-a', '/Applications/Discord.app'], cwd: '/' });
    expect(findDiscord(mac(['/Applications/Discord PTB.app']))?.args).toEqual(['-a', '/Applications/Discord PTB.app']);
    expect(findDiscord(mac([]))).toBeNull();

    const folder = '/Users/student/Documents/Cadora/알고리즘 & 과제 $(id) `x`';
    expect(planLaunch('vscode', folder, mac([CODE, folder]))).toEqual({ file: '/usr/bin/open', args: ['-a', CODE, folder], cwd: folder });
    expect(planLaunch('vscode', null, mac([CODE]))).toEqual({ file: '/usr/bin/open', args: ['-a', CODE], cwd: '/' });
    expect(() => planLaunch('vscode', folder, mac([CODE]))).toThrow('폴더');
    expect(() => planLaunch('vscode', '-n', mac([CODE, '-n']))).toThrow('폴더');
    expect(planLaunch('vscode', folder, mac([folder]))).toBeNull();
    // 다른 OS(Linux)는 아직 찾지 않는다
    expect(findVsCode({ ...mac([CODE]), platform: 'linux' })).toBeNull();
  });
});

describe('외부 앱 환경변수', () => {
  it('사용자 환경(JAVA_HOME·PATH)은 넘기고 Cadora·Electron·Node·npm·VS Code 값은 뺀다(대소문자 무시)', () => {
    const env = launchEnv({
      PATH: 'C:\\Windows',
      JAVA_HOME: 'C:\\jdk',
      ELECTRON_RUN_AS_NODE: '1',
      electron_no_attach_console: '1',
      NODE_OPTIONS: '--require x',
      node_env: 'development',
      npm_config__authToken: 'npm_secret',
      CADORA_GITHUB_CLIENT_ID: 'x',
      VSCODE_IPC_HOOK_CLI: '\\\\.\\pipe\\x',
      CHROME_CRASHPAD_PIPE_NAME: 'x',
      INIT_CWD: 'C:\\repo',
      TERM_PROGRAM: 'vscode',
      UNDEFINED_VALUE: undefined,
    });
    expect(env).toEqual({ PATH: 'C:\\Windows', JAVA_HOME: 'C:\\jdk' });
  });
});

describe('AppLauncher', () => {
  function fakeSpawn(result: 'spawn' | 'error') {
    const calls: Array<{ file: string; args: string[]; opts: SpawnOptions }> = [];
    const fn = (file: string, args: string[], opts: SpawnOptions) => {
      calls.push({ file, args, opts });
      const child = new EventEmitter() as ChildProcess;
      (child as unknown as { unref: () => void }).unref = () => undefined;
      setTimeout(() => (result === 'spawn' ? child.emit('spawn') : child.emit('error', new Error('EACCES'))), 0);
      return child;
    };
    return { fn, calls };
  }

  it('설치돼 있으면 셸 없이 실행 파일을 직접 띄우고, 없으면 false', async () => {
    const folder = `${HOME}\\Documents\\Cadora\\asd`;
    const sp = fakeSpawn('spawn');
    const files = new Set([USER_CODE.toLowerCase()]);
    const l = new AppLauncher({
      env: { LOCALAPPDATA: LOCAL, PATH: 'C:\\Windows', JAVA_HOME: 'C:\\jdk', CADORA_FAKE_GITHUB: 'http://127.0.0.1:1', NODE_OPTIONS: '--x' },
      platform: 'win32',
      spawn: sp.fn,
      isFile: (p) => files.has(p.toLowerCase()),
      isDir: (p) => p === folder,
    });
    expect(l.detect()).toEqual({ vscode: true, discord: false });
    await expect(l.open('vscode', folder)).resolves.toBe(true);
    expect(sp.calls[0]).toMatchObject({ file: USER_CODE, args: [folder], opts: { cwd: folder, detached: true, stdio: 'ignore' } });
    expect(sp.calls[0]!.opts.shell).toBeUndefined();
    expect(sp.calls[0]!.opts.env).toEqual({ LOCALAPPDATA: LOCAL, PATH: 'C:\\Windows', JAVA_HOME: 'C:\\jdk' });
    await expect(l.open('discord', null)).resolves.toBe(false);
    expect(sp.calls).toHaveLength(1);
  });

  it('실행에 실패하면 이유를 알려 준다', async () => {
    const l = new AppLauncher({ env: { LOCALAPPDATA: LOCAL }, platform: 'win32', spawn: fakeSpawn('error').fn, isFile: (p) => p === `${LOCAL}\\Discord\\Update.exe`, isDir: () => false });
    await expect(l.open('discord', null)).rejects.toThrow('Discord를 실행하지 못했어요');
  });
});
