import { describe, expect, it, vi } from 'vitest';

// @parcel/watcher(네이티브) 대신: 구독이 언제 끝날지 시험이 정한다.
const mock = vi.hoisted(() => {
  const state = { resolvers: [] as Array<(s: { unsubscribe: () => Promise<void> }) => void> };
  const subscribe = vi.fn(() => new Promise((resolve) => state.resolvers.push(resolve)));
  return { state, subscribe };
});
vi.mock('@parcel/watcher', () => ({ default: { subscribe: mock.subscribe } }));

const { ProjectWatcher, watcherBackend } = await import('./watcher');

describe('파일 변경 감시', () => {
  it('구독을 기다리는 사이 워크스페이스를 지우면, 늦게 끝난 구독도 바로 푼다', async () => {
    const w = new ProjectWatcher();
    const started = w.watch('ws1', 'C:\\ws1');
    await w.unwatch('ws1');
    const unsubscribe = vi.fn(async () => {});
    mock.state.resolvers.shift()!({ unsubscribe });
    await started;
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('watch가 겹쳐 불려도 한 번만 구독한다', async () => {
    mock.subscribe.mockClear();
    const w = new ProjectWatcher();
    const a = w.watch('ws2', 'C:\\ws2');
    const b = w.watch('ws2', 'C:\\ws2');
    expect(mock.subscribe).toHaveBeenCalledTimes(1);
    const unsubscribe = vi.fn(async () => {});
    mock.state.resolvers.shift()!({ unsubscribe });
    await Promise.all([a, b]);
    await w.unwatch('ws2');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('감시 방식을 운영체제별로 정해서 넘긴다(watchman을 셸로 찾아보지 않게)', async () => {
    expect(watcherBackend('win32')).toBe('windows');
    expect(watcherBackend('darwin')).toBe('fs-events');
    expect(watcherBackend('linux')).toBe('inotify');
    expect(watcherBackend('aix')).toBeUndefined();
    mock.subscribe.mockClear();
    const w = new ProjectWatcher();
    const started = w.watch('ws3', 'C:\\ws3');
    const opts = (mock.subscribe.mock.calls[0] as unknown[] | undefined)?.[2] as { backend?: string } | undefined;
    expect(opts?.backend).toBe(watcherBackend());
    expect(opts?.backend).toBeDefined();
    mock.state.resolvers.shift()!({ unsubscribe: async () => {} });
    await started;
    await w.unwatch('ws3');
  });
});
