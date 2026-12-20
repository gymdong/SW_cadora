/**
 * 외부 앱 바로 열기(PRD FR-17 Discord 바로가기, "코드 편집은 VS Code 같은 외부 앱에서").
 * 이 PC에 설치돼 있으면 바로 실행하고, 없으면 false를 돌려준다(화면이 설치 안내를 띄운다).
 *
 * 보안
 * - 화면은 앱 이름('vscode' | 'discord')과 워크스페이스 ID만 보낸다. 실행 파일·인자·폴더는 main이 정한다.
 * - 실행 파일은 정해진 설치 위치와, PATH에 있는 VS Code의 bin\code.cmd 옆 Code.exe만 쓴다.
 *   code.cmd(배치 파일)는 cmd.exe를 거쳐야 해서 폴더 이름의 &·%·^ 같은 문자로 명령이 끼어들 수 있다. 그래서 Code.exe를 직접 띄운다.
 * - macOS: /Applications·~/Applications의 앱 번들만 찾고 /usr/bin/open -a <번들> [폴더]로 연다(셸을 거치지 않는다).
 * - vscode:// · discord:// 주소(프로토콜)로는 열지 않는다. 설치 안 됨 → 공식 다운로드 페이지(고정 주소)만 연다.
 * - 환경변수(launchEnv): 사용자 환경은 그대로 넘기고 Cadora·Electron·Node·npm·VS Code가 남긴 값만 뺀다.
 *   허용 목록(env.ts baseEnv)을 쓰지 않는 이유: Cadora가 VS Code의 첫 인스턴스를 띄우면 VS Code가 닫힐 때까지
 *   모든 창·터미널이 그 환경을 물려받는다(JAVA_HOME 등이 사라짐). 워크스페이스 비밀 환경변수는 process.env에 없으므로
 *   여기로 새지 않는다(터미널·에이전트에만 withWorkspaceEnv로 넣는다).
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { EXE_CWD_GUARD, exeGuardAddedByCadora } from './env';

export const EXTERNAL_APPS = ['vscode', 'discord'] as const;
export type ExternalApp = (typeof EXTERNAL_APPS)[number];

/** 설치 안 됨일 때 여는 공식 다운로드 페이지. 화면이 주소를 보내지 않고 앱 이름만 보낸다. */
export const DOWNLOAD_PAGES: Record<ExternalApp, string> = {
  vscode: 'https://code.visualstudio.com/download',
  discord: 'https://discord.com/download',
};

export interface LaunchPlan {
  file: string;
  args: string[];
  cwd: string;
}

const DROP_PREFIX = ['electron_', 'npm_', 'cadora_', 'vscode_', 'chrome_'];
const DROP_EXACT = new Set(['node_options', 'node_env', 'init_cwd', 'term_program', 'term_program_version']);

/**
 * 외부 앱에 넘길 환경변수. Windows 환경변수 이름은 대소문자를 가리지 않으므로 소문자로 비교한다.
 * Cadora가 앱 프로세스에 넣은 NoDefaultCurrentDirectoryInExePath(env.ts guardExeLookup)는 빼서,
 * VS Code 터미널 등 사용자의 다른 프로그램 동작은 바꾸지 않는다(사용자가 직접 정한 값은 그대로 넘긴다).
 */
export function launchEnv(source: NodeJS.ProcessEnv = process.env, dropExeGuard = exeGuardAddedByCadora()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (typeof v !== 'string') continue;
    const key = k.toLowerCase();
    if (DROP_EXACT.has(key) || DROP_PREFIX.some((p) => key.startsWith(p))) continue;
    if (dropExeGuard && key === EXE_CWD_GUARD.toLowerCase()) continue;
    out[k] = v;
  }
  return out;
}

export interface FindDeps {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  isFile: (p: string) => boolean;
  isDir: (p: string) => boolean;
}

function envGet(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) if (k.toLowerCase() === want && typeof v === 'string' && v) return v;
  return undefined;
}

/** 드라이브 문자나 \\server\share로 시작하는 Windows 전체 경로만 받는다. */
const isFullWinPath = (p: string) => /^[A-Za-z]:\\/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p);

/** macOS: 앱 번들을 /Applications → ~/Applications 순서로 찾는다(HOME은 절대경로일 때만). */
function findMacBundle(d: FindDeps, names: readonly string[]): string | null {
  const home = envGet(d.env, 'HOME');
  const roots = ['/Applications', home && posix.isAbsolute(home) ? posix.join(home, 'Applications') : ''].filter(Boolean);
  for (const name of names) {
    for (const r of roots) {
      const p = posix.join(r, `${name}.app`);
      if (d.isDir(p)) return p;
    }
  }
  return null;
}

const OPEN = '/usr/bin/open';

/** VS Code 실행 파일(Windows: Code.exe, macOS: 앱 번들). 정식판 → Insiders 순서, 각각 설치 위치 → PATH 순서로 찾는다. */
export function findVsCode(d: FindDeps): string | null {
  if (d.platform === 'darwin') return findMacBundle(d, ['Visual Studio Code', 'Visual Studio Code - Insiders']);
  if (d.platform !== 'win32') return null;
  const local = envGet(d.env, 'LOCALAPPDATA');
  const roots = [local ? win32.join(local, 'Programs') : '', envGet(d.env, 'ProgramFiles') ?? '', envGet(d.env, 'ProgramFiles(x86)') ?? ''].filter((r) => r && isFullWinPath(r));
  const pathDirs = (envGet(d.env, 'PATH') ?? '')
    .split(';')
    .map((p) => p.trim().replace(/^"(.*)"$/, '$1'))
    .filter((p) => p && isFullWinPath(p) && win32.basename(p).toLowerCase() === 'bin');
  const editions: Array<[folder: string, exe: string, cmd: string]> = [
    ['Microsoft VS Code', 'Code.exe', 'code.cmd'],
    ['Microsoft VS Code Insiders', 'Code - Insiders.exe', 'code-insiders.cmd'],
  ];
  for (const [folder, exe, cmd] of editions) {
    for (const r of roots) {
      const p = win32.join(r, folder, exe);
      if (d.isFile(p)) return p;
    }
    // PATH에 VS Code의 bin 폴더가 있으면(설치할 때 "PATH에 추가" 기본값) 그 위 폴더의 실행 파일을 쓴다.
    for (const dir of pathDirs) {
      const p = win32.join(win32.dirname(dir), exe);
      if (d.isFile(win32.join(dir, cmd)) && d.isFile(p)) return p;
    }
  }
  return null;
}

/** Discord(정식판 → PTB → Canary). 바탕화면 바로가기와 같은 방법(Update.exe --processStart)으로 띄운다. */
export function findDiscord(d: FindDeps): LaunchPlan | null {
  if (d.platform === 'darwin') {
    const bundle = findMacBundle(d, ['Discord', 'Discord PTB', 'Discord Canary']);
    return bundle ? { file: OPEN, args: ['-a', bundle], cwd: '/' } : null;
  }
  if (d.platform !== 'win32') return null;
  const local = envGet(d.env, 'LOCALAPPDATA');
  if (!local || !isFullWinPath(local)) return null;
  for (const [folder, exe] of [
    ['Discord', 'Discord.exe'],
    ['DiscordPTB', 'DiscordPTB.exe'],
    ['DiscordCanary', 'DiscordCanary.exe'],
  ] as const) {
    const dir = win32.join(local, folder);
    const updater = win32.join(dir, 'Update.exe');
    if (d.isFile(updater)) return { file: updater, args: ['--processStart', exe], cwd: dir };
  }
  return null;
}

/** 어떤 실행 파일을 어떤 인자로 띄울지 정한다. 없으면 null. folder는 main이 워크스페이스에서 찾은 값만 받는다. */
export function planLaunch(app: ExternalApp, folder: string | null, d: FindDeps): LaunchPlan | null {
  if (app === 'discord') return findDiscord(d);
  const exe = findVsCode(d);
  if (!exe) return null;
  if (d.platform === 'darwin') {
    if (folder === null) return { file: OPEN, args: ['-a', exe], cwd: '/' };
    // 절대경로라 '-'로 시작할 수 없다(open이 옵션으로 읽지 않는다).
    if (!posix.isAbsolute(folder) || !d.isDir(folder)) throw new Error('워크스페이스 폴더를 찾지 못했어요. 폴더가 옮겨졌거나 지워졌는지 확인해 주세요.');
    return { file: OPEN, args: ['-a', exe, folder], cwd: folder };
  }
  if (folder === null) return { file: exe, args: [], cwd: win32.dirname(exe) };
  // 전체 경로라 '-'로 시작할 수 없다(Code.exe가 옵션으로 읽지 않는다).
  if (!isFullWinPath(folder) || !d.isDir(folder)) throw new Error('워크스페이스 폴더를 찾지 못했어요. 폴더가 옮겨졌거나 지워졌는지 확인해 주세요.');
  return { file: exe, args: [folder], cwd: folder };
}

type SpawnFn = (file: string, args: string[], opts: SpawnOptions) => ChildProcess;

export class AppLauncher {
  private readonly deps: FindDeps;
  private readonly spawn: SpawnFn;

  constructor(o: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; spawn?: SpawnFn; isFile?: (p: string) => boolean; isDir?: (p: string) => boolean } = {}) {
    const stat = (p: string) => {
      try {
        return statSync(p);
      } catch {
        return null;
      }
    };
    this.deps = {
      env: o.env ?? process.env,
      platform: o.platform ?? process.platform,
      isFile: o.isFile ?? ((p) => stat(p)?.isFile() === true),
      isDir: o.isDir ?? ((p) => stat(p)?.isDirectory() === true),
    };
    this.spawn = o.spawn ?? nodeSpawn;
  }

  /** 화면 표시용: 설치돼 있는지만 알려 준다(설치 경로는 화면에 보내지 않는다). */
  detect(): Record<ExternalApp, boolean> {
    return { vscode: findVsCode(this.deps) !== null, discord: findDiscord(this.deps) !== null };
  }

  /** 설치돼 있으면 띄우고 true. 설치돼 있지 않으면 false. 누를 때마다 다시 찾는다(앱을 켠 뒤 설치해도 된다). */
  async open(app: ExternalApp, folder: string | null): Promise<boolean> {
    const plan = planLaunch(app, folder, this.deps);
    if (!plan) return false;
    await new Promise<void>((resolve, reject) => {
      const child = this.spawn(plan.file, plan.args, {
        cwd: plan.cwd,
        env: launchEnv(this.deps.env),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.once('error', (err) => reject(new Error(`${app === 'vscode' ? 'VS Code' : 'Discord'}를 실행하지 못했어요 (${err.message})`)));
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
    return true;
  }
}
