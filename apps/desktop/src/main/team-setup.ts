/**
 * 팀 워크스페이스 준비(FR-09): 팀 저장소 받기(git clone)와 팀 AI 규칙 파일 쓰기.
 * - 저장소 주소·브랜치는 화면이 준 값이 아니라 main이 팀 서버에서 다시 읽은 값을 쓴다. https만 받고, 셸 없이 git을 직접 실행한다.
 * - git 출력은 오류 종류를 가르는 데만 쓰고 화면·팀 서버로 보내지 않는다(주소·이 PC 경로가 들어 있을 수 있다).
 * - AI 규칙은 정해진 파일 이름(CLAUDE.md 등)에만 쓴다. 바로가기(심볼릭 링크·정션)로 된 파일·폴더에는 쓰지 않는다.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { AuthError } from './auth';
import { isAiRulesPath, isBranch, isCloneUrl } from './team';
import { safeFolderName } from './workspaces';
import { hasHidden } from '../shared/text';

const isCode = (e: unknown, code: string) => typeof e === 'object' && e !== null && (e as NodeJS.ErrnoException).code === code;

/** 저장소 주소의 마지막 이름으로 폴더 이름을 만든다(https://github.com/org/my-app.git → my-app). */
export function repoFolderName(url: string): string {
  let last = '';
  try {
    last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    last = decodeURIComponent(last);
  } catch {
    /* 아래 기본 이름 */
  }
  return safeFolderName(last.replace(/\.git$/i, '').replace(/^[.\-\s]+/, ''));
}

/**
 * git clone 인자. 주소·브랜치는 검사한 값만 받고, 옵션으로 읽히지 않게 --branch=와 -- 뒤에 둔다.
 * https 외의 전송 방식(ext::, file://, ssh 등)은 git 설정으로도 막는다(하위 모듈 포함).
 */
export function cloneArgs(url: string, branch: string | null, target: string): string[] {
  if (!isCloneUrl(url)) throw new AuthError('invalid_input', '저장소 주소가 https://로 시작해야 받을 수 있어요.');
  if (branch !== null && !isBranch(branch)) throw new AuthError('invalid_input', '기준 브랜치 이름이 올바르지 않아요.');
  return [
    '-c',
    'protocol.allow=never',
    '-c',
    'protocol.https.allow=always',
    '-c',
    'core.longpaths=true',
    'clone',
    '--no-recurse-submodules',
    ...(branch ? [`--branch=${branch}`] : []),
    '--',
    url,
    target,
  ];
}

/** git 오류 출력으로 안내 문장을 고른다. 출력 원문은 돌려주지 않는다. */
export function cloneFailure(stderr: string, code: number | null): AuthError {
  const s = stderr.toLowerCase();
  if (/repository not found|authentication failed|could not read username|terminal prompts disabled|returned error: 40[13]|access denied/.test(s)) {
    return new AuthError('repo_access', '저장소에 들어가지 못했어요. 비공개 저장소면 이 PC의 Git에 GitHub 로그인이 필요해요. 주소도 확인해 주세요.');
  }
  if (/remote branch .* not found/.test(s)) return new AuthError('branch_missing', '팀 설정의 기준 브랜치를 저장소에서 찾지 못했어요. 팀장에게 브랜치 이름을 확인해 달라고 하세요.');
  if (/could not resolve host|unable to access|failed to connect|timed out|connection was reset/.test(s)) {
    return new AuthError('network', '저장소 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
  }
  if (/already exists and is not an empty directory/.test(s)) return new AuthError('target_exists', '같은 이름의 폴더가 이미 있어요. 다른 위치를 고르세요.');
  return new AuthError('clone_failed', `저장소를 받지 못했어요${code !== null ? ` (git 종료 코드 ${code})` : ''}.`);
}

const gitMissing = () => new AuthError('git_missing', 'Git을 찾지 못했어요. Git을 설치한 뒤 다시 시도하거나, 이미 받은 폴더를 고르세요.');

function killChild(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    // git은 git-remote-https를 따로 띄운다. 자식까지 함께 끝낸다(pid로만).
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
  } else child.kill();
}

const defaultSpawn = (args: string[], cwd: string): ChildProcess =>
  spawn('git', args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

export interface ClonerDeps {
  spawnGit?: (args: string[], cwd: string) => ChildProcess;
  timeoutMs?: number;
}

/** 저장소 받기. 한 번에 하나만 받는다. 실패·취소하면 이번에 만든 폴더를 지운다. */
export class RepoCloner {
  private child: ChildProcess | null = null;
  private cancelled = false;

  constructor(private readonly deps: ClonerDeps = {}) {}

  get busy(): boolean {
    return this.child !== null;
  }

  async clone(url: string, branch: string | null, parentDir: string): Promise<{ path: string }> {
    if (this.child) throw new AuthError('busy', '이미 저장소를 받는 중이에요.');
    if (typeof parentDir !== 'string' || !isAbsolute(parentDir)) throw new AuthError('invalid_input', '받을 위치가 올바르지 않아요.');
    const parent = resolve(parentDir);
    await fs.mkdir(parent, { recursive: true });
    if (!(await fs.stat(parent)).isDirectory()) throw new AuthError('invalid_input', '받을 위치가 폴더가 아니에요.');
    const target = join(parent, repoFolderName(url));
    const args = cloneArgs(url, branch, target);
    let existed = false;
    try {
      const st = await fs.lstat(target);
      existed = true;
      if (!st.isDirectory() || st.isSymbolicLink() || (await fs.readdir(target)).length > 0) {
        throw new AuthError('target_exists', `받을 위치에 ${basename(target)} 폴더가 이미 있어요. 다른 위치를 고르거나 그 폴더를 "이미 받은 폴더"로 고르세요.`);
      }
    } catch (e) {
      if (!isCode(e, 'ENOENT')) throw e instanceof AuthError ? e : new AuthError('target_exists', '받을 위치를 확인하지 못했어요.');
    }
    this.cancelled = false;
    try {
      await new Promise<void>((done, fail) => {
        let child: ChildProcess;
        try {
          child = (this.deps.spawnGit ?? defaultSpawn)(args, parent);
        } catch {
          fail(gitMissing());
          return;
        }
        this.child = child;
        let settled = false;
        let err = '';
        const finish = (e: AuthError | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.child = null;
          if (e) fail(e);
          else done();
        };
        child.stderr?.on('data', (d: Buffer) => {
          if (err.length < 65536) err += d.toString('utf8');
        });
        const timer = setTimeout(() => {
          this.cancelled = true;
          killChild(child);
        }, this.deps.timeoutMs ?? 10 * 60_000);
        child.on('error', (e) => finish(isCode(e, 'ENOENT') ? gitMissing() : new AuthError('clone_failed', '저장소를 받지 못했어요.')));
        child.on('close', (code) => {
          if (code === 0 && !this.cancelled) finish(null);
          else finish(this.cancelled ? new AuthError('cancelled', '저장소 받기를 멈췄어요.') : cloneFailure(err, code));
        });
      });
    } catch (e) {
      if (!existed) await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
    return { path: target };
  }

  cancel(): void {
    if (this.child) {
      this.cancelled = true;
      killChild(this.child);
    }
  }
}

/**
 * 팀 AI 규칙을 워크스페이스 폴더에 쓴다. 정해진 파일 이름만 쓰고, 중간 폴더나 파일이 바로가기면 쓰지 않는다.
 * 이미 있으면 overwrite일 때만 바꾼다('exists'를 돌려주면 화면이 덮어쓸지 다시 묻는다).
 */
export async function writeAiRulesFile(root: string, relPath: string, content: string, overwrite: boolean): Promise<'written' | 'exists'> {
  if (!isAiRulesPath(relPath)) throw new AuthError('invalid_input', 'AI 규칙 파일 이름이 허용된 이름이 아니에요.');
  if (typeof content !== 'string' || !content) throw new AuthError('invalid_input', 'AI 규칙 내용이 비어 있어요.');
  if (hasHidden(content, true)) throw new AuthError('unsafe_content', 'AI 규칙에 화면에 보이지 않는 글자가 있어 쓰지 않았어요. 팀장에게 규칙을 다시 저장해 달라고 하세요.');
  if (!isAbsolute(root)) throw new AuthError('invalid_input', '워크스페이스 폴더가 올바르지 않아요.');
  const base = resolve(root);
  if (!(await fs.stat(base)).isDirectory()) throw new AuthError('invalid_input', '워크스페이스 폴더를 찾지 못했어요.');
  const parts = relPath.split('/');
  let dir = base;
  for (const p of parts.slice(0, -1)) {
    dir = join(dir, p);
    try {
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new AuthError('unsafe_path', `${p} 폴더가 바로가기라서 쓰지 않았어요.`);
    } catch (e) {
      if (e instanceof AuthError) throw e;
      if (!isCode(e, 'ENOENT')) throw new AuthError('write_failed', 'AI 규칙 파일을 쓰지 못했어요.');
      await fs.mkdir(dir);
    }
  }
  const target = join(dir, parts[parts.length - 1] as string);
  try {
    const st = await fs.lstat(target);
    if (!st.isFile() || st.isSymbolicLink()) throw new AuthError('unsafe_path', '같은 이름의 바로가기나 폴더가 있어서 쓰지 않았어요.');
    if (!overwrite) return 'exists';
  } catch (e) {
    if (e instanceof AuthError) throw e;
    if (!isCode(e, 'ENOENT')) throw new AuthError('write_failed', 'AI 규칙 파일을 쓰지 못했어요.');
  }
  await fs.writeFile(target, content, 'utf8');
  return 'written';
}
