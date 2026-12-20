/**
 * macOS: Finder·Dock으로 켠 앱은 launchd의 최소 PATH(/usr/bin:/bin:/usr/sbin:/sbin)만 받는다.
 * 그래서 Homebrew·npm·~/.local/bin에 설치한 claude·node를 찾지 못한다(터미널에서 켰을 때만 찾는 문제).
 * 사용자의 로그인 셸을 한 번 띄워 PATH만 읽어 온다(VS Code가 셸 환경을 읽는 방식과 같다).
 *
 * 보안
 * - PATH 말고는 읽지도 합치지도 않는다. 셸 설정 파일(.zshrc 등)이 export하는 API 키가 앱 환경으로 들어오지 않는다.
 * - 절대경로 항목만 쓴다. '.'이나 상대경로는 버린다(워크스페이스 폴더의 실행 파일이 claude·node 대신 실행되지 않게).
 * - 셸에는 입력을 보내지 않고(stdin을 바로 닫음) 정해진 시간이 지나면 SIGKILL로 끝낸다(대화형 셸은 SIGTERM을 무시한다).
 *   실패하면 원래 PATH를 그대로 쓴다. 앱 창은 이 결과를 기다리지 않고 뜬다(index.ts).
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';

const START = '__CADORA_PATH_START__';
const END = '__CADORA_PATH_END__';

/** 로그인 셸 경로: $SHELL → 사용자 계정에 등록된 셸. 절대경로가 아니면 쓰지 않는다. */
export function userShell(env: NodeJS.ProcessEnv = process.env): string | null {
  const fromEnv = env['SHELL'];
  if (fromEnv && isAbsolute(fromEnv)) return fromEnv;
  try {
    const sh = userInfo().shell;
    if (sh && isAbsolute(sh)) return sh;
  } catch {
    // 계정 정보를 읽지 못하는 환경
  }
  return null;
}

/** 셸 출력에서 표시 사이의 PATH만 꺼낸다. 셸 설정 파일이 앞뒤로 무엇을 출력해도 표시 사이만 본다. */
export function parseShellPath(out: string): string | null {
  const end = out.lastIndexOf(END);
  if (end < 0) return null;
  const start = out.lastIndexOf(START, end);
  if (start < 0) return null;
  const entries = out
    .slice(start + START.length, end)
    .trim()
    .split(':')
    .filter((p) => p.startsWith('/'));
  return entries.length ? entries.join(':') : null;
}

/** 셸 PATH를 앞에 두고, 지금 PATH에만 있던 항목을 뒤에 붙인다. 중복과 상대경로는 뺀다. */
export function mergePath(shellPath: string, current: string | undefined): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of [...shellPath.split(':'), ...(current ?? '').split(':')]) {
    if (!p.startsWith('/') || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out.join(':');
}

type Run = (file: string, args: string[], env: Record<string, string>, timeoutMs: number) => Promise<string | null>;

/** 셸을 띄워 출력을 받는다. 끝 표시가 나오면 바로 돌려주고, 시간이 지나면 SIGKILL로 끄고 null을 돌려준다. */
export const runShell: Run = (file, args, env, timeoutMs) =>
  new Promise((resolve) => {
    let settled = false;
    let seen = '';
    const finish = (v: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      resolve(v);
    };
    const child = execFile(file, args, { env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8' }, (_err, stdout) => {
      // 셸 설정 파일의 명령 하나가 실패해서 종료 코드가 0이 아니어도 PATH는 출력됐을 수 있다. 끝 표시가 있으면 쓴다.
      const out = String(stdout ?? '');
      finish(out.includes(END) ? out : null);
    });
    // 셸이 띄운 백그라운드 프로그램이 출력 파이프를 붙잡고 있으면 셸이 끝나도 위 콜백이 오지 않는다.
    // 끝 표시가 보이면 바로 쓰고, 그래도 시간이 지나면 더 기다리지 않는다.
    child.stdout?.on('data', (d: string | Buffer) => {
      seen += String(d);
      if (seen.includes(END)) finish(seen);
    });
    // finish는 비동기로만 불리므로(execFile 콜백·data 이벤트) 그때는 guard가 정해져 있다.
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, timeoutMs + 1000);
    child.stdin?.end();
  });

/**
 * 로그인·대화형 셸(-ilc)로 PATH를 읽는다. .zprofile(Homebrew)과 .zshrc(nvm 등)를 모두 거친다.
 * PATH 출력은 셸 문법에 기대지 않도록 /usr/bin/printenv로 한다(zsh·bash·fish 공통).
 */
export async function loginShellPath(o: { shell: string | null; env?: NodeJS.ProcessEnv; timeoutMs?: number; run?: Run }): Promise<string | null> {
  if (!o.shell || !isAbsolute(o.shell) || (!o.run && !existsSync(o.shell))) return null;
  const src = o.env ?? process.env;
  // 셸이 쓸 최소 환경만 넘긴다(앱 쪽 값·토큰은 넘기지 않는다). oh-my-zsh 자동 업데이트 질문은 끈다.
  const env: Record<string, string> = { TERM: 'dumb', DISABLE_AUTO_UPDATE: 'true' };
  for (const k of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'PATH']) {
    const v = src[k];
    if (typeof v === 'string' && v) env[k] = v;
  }
  const script = `/bin/echo ${START}; /usr/bin/printenv PATH; /bin/echo ${END}`;
  const out = await (o.run ?? runShell)(o.shell, ['-ilc', script], env, o.timeoutMs ?? 5000);
  return out === null ? null : parseShellPath(out);
}

/** macOS에서만: 앱의 PATH(env.PATH)를 로그인 셸의 PATH로 보충한다. 바꿨으면 true. */
export async function fixPathFromLoginShell(o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; run?: Run } = {}): Promise<boolean> {
  const env = o.env ?? process.env;
  if ((o.platform ?? process.platform) !== 'darwin') return false;
  const shellPath = await loginShellPath({ shell: userShell(env), env, run: o.run });
  if (!shellPath) return false;
  env['PATH'] = mergePath(shellPath, env['PATH']);
  return true;
}
