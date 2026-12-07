import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

// Windows: Herdr 서버는 launcher로 띄운다(Cadora의 핸들을 물려받지 않게). launcher가 실패를 알려도 서버가 떴으면 바로 띄우지 않는다.
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (orig) => ({ ...(await orig<typeof import('node:child_process')>()), spawn: spawnMock }));
import { HerdrRuntime } from './herdr';

type Inner = { exe: string; status: (s: string) => Promise<{ running: boolean; socket: string | null }>; ensureServer: (s: string) => Promise<string> };
const failing = async () => {
  throw new Error('launcher 종료 코드 -1');
};

describe('Herdr 서버 띄우기(Windows launcher)', () => {
  it('launcher가 실패를 알려도 서버가 뜨면 바로 띄우지 않는다(핸들을 물려받는 서버 · 같은 세션 서버 둘 방지)', async () => {
    spawnMock.mockReset();
    const rt = new HerdrRuntime({ bundledDir: null, dataDir: tmpdir(), platform: 'win32', launch: failing });
    const inner = rt as unknown as Inner;
    let calls = 0;
    inner.exe = 'herdr.exe';
    inner.status = async () => (++calls >= 3 ? { running: true, socket: 'cadora-test' } : { running: false, socket: null });
    await expect(inner.ensureServer('cadora-test')).resolves.toBeTruthy();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('서버가 끝내 뜨지 않으면 그때 바로 띄운다', async () => {
    spawnMock.mockReset();
    let spawned = false;
    spawnMock.mockImplementation(() => {
      spawned = true;
      return { on: () => undefined, unref: () => undefined };
    });
    const rt = new HerdrRuntime({ bundledDir: null, dataDir: tmpdir(), platform: 'win32', launch: failing });
    const inner = rt as unknown as Inner;
    inner.exe = 'herdr.exe';
    inner.status = async () => (spawned ? { running: true, socket: 'cadora-test' } : { running: false, socket: null });
    await expect(inner.ensureServer('cadora-test')).resolves.toBeTruthy();
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });
});
