import { describe, expect, it } from 'vitest';
import { fixPathFromLoginShell, loginShellPath, mergePath, parseShellPath, runShell, userShell } from './shell-path';

const S = '__CADORA_PATH_START__';
const E = '__CADORA_PATH_END__';

describe('macOS 로그인 셸 PATH', () => {
  it('표시 사이의 PATH만 꺼내고, 절대경로 항목만 남긴다', () => {
    const noisy = `Last login: today\nwelcome ${S} fake\n${S}\n/opt/homebrew/bin:.:bin:/Users/u/.local/bin:\n${E}\nbye`;
    expect(parseShellPath(noisy)).toBe('/opt/homebrew/bin:/Users/u/.local/bin');
    expect(parseShellPath('no markers')).toBeNull();
    expect(parseShellPath(`${S}\n.:relative\n${E}`)).toBeNull();
  });

  it('셸 PATH를 앞에 두고 기존 항목은 중복 없이 뒤에 붙인다', () => {
    expect(mergePath('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin:.:/usr/sbin')).toBe('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin');
    expect(mergePath('/a', undefined)).toBe('/a');
  });

  it('셸은 -ilc로 PATH만 출력하게 하고, 앱 쪽 비밀값은 셸에 넘기지 않는다', async () => {
    const calls: Array<{ file: string; args: string[]; env: Record<string, string>; timeoutMs: number }> = [];
    const run = async (file: string, args: string[], env: Record<string, string>, timeoutMs: number) => {
      calls.push({ file, args, env, timeoutMs });
      return `${S}\n/opt/homebrew/bin:/usr/bin\n${E}\n`;
    };
    const env = { HOME: '/Users/u', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin', OPENAI_API_KEY: 'sk-leak', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require x' };
    await expect(loginShellPath({ shell: '/bin/zsh', env, run })).resolves.toBe('/opt/homebrew/bin:/usr/bin');
    expect(calls[0]!.file).toBe('/bin/zsh');
    expect(calls[0]!.args[0]).toBe('-ilc');
    expect(calls[0]!.args[1]).toContain('/usr/bin/printenv PATH');
    expect(calls[0]!.timeoutMs).toBeGreaterThan(0);
    expect(calls[0]!.env).toMatchObject({ HOME: '/Users/u', PATH: '/usr/bin:/bin', TERM: 'dumb' });
    for (const k of ['OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) expect(calls[0]!.env).not.toHaveProperty(k);
    // 상대경로 셸이나 셸 없음은 실행하지 않는다
    await expect(loginShellPath({ shell: 'zsh', env, run })).resolves.toBeNull();
    await expect(loginShellPath({ shell: null, env, run })).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('macOS에서만 PATH를 바꾸고, 셸이 실패하면 원래 PATH를 그대로 둔다', async () => {
    const ok = async () => `${S}\n/opt/homebrew/bin:/usr/bin\n${E}`;
    const mac = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } as NodeJS.ProcessEnv;
    await expect(fixPathFromLoginShell({ platform: 'darwin', env: mac, run: ok })).resolves.toBe(true);
    expect(mac['PATH']).toBe('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin');

    const win = { SHELL: '/bin/zsh', PATH: 'C:\\Windows' } as NodeJS.ProcessEnv;
    await expect(fixPathFromLoginShell({ platform: 'win32', env: win, run: ok })).resolves.toBe(false);
    expect(win['PATH']).toBe('C:\\Windows');

    const failed = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
    await expect(fixPathFromLoginShell({ platform: 'darwin', env: failed, run: async () => null })).resolves.toBe(false);
    expect(failed['PATH']).toBe('/usr/bin:/bin');
  });

  it('로그인 셸은 $SHELL(절대경로)을 먼저 쓴다', () => {
    expect(userShell({ SHELL: '/bin/zsh' })).toBe('/bin/zsh');
    expect(userShell({ SHELL: 'zsh' })).not.toBe('zsh');
  });
});

// 실제 셸로 확인한다(macOS·Linux). Windows에는 /bin/sh가 없어 건너뛴다.
describe.skipIf(process.platform === 'win32')('셸 실행(runShell)', () => {
  it('SIGTERM을 무시하는 셸도 시간이 지나면 끝내고 기다리지 않는다', async () => {
    const t0 = Date.now();
    const out = await runShell('/bin/sh', ['-c', "trap '' TERM; sleep 5"], { PATH: '/usr/bin:/bin' }, 300);
    expect(out).toBeNull();
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('백그라운드 작업이 출력 파이프를 붙잡고 있어도 끝 표시가 나오면 바로 돌려준다', async () => {
    const t0 = Date.now();
    const script = 'sleep 5 & /bin/echo __CADORA_PATH_START__; /bin/echo /opt/tool/bin:/usr/bin; /bin/echo __CADORA_PATH_END__';
    const out = await runShell('/bin/sh', ['-c', script], { PATH: '/usr/bin:/bin' }, 4000);
    expect(parseShellPath(out ?? '')).toBe('/opt/tool/bin:/usr/bin');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
