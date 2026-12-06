import { expect, it, vi } from 'vitest';
import { TerminalController, type TerminalStream } from './terminal-controller';

function makeStream() {
  let dataListener: (data: string) => void = () => {};
  let exitListener: () => void = () => {};
  const disposeData = vi.fn(); const disposeExit = vi.fn();
  const stream: TerminalStream = {
    write: vi.fn(), resize: vi.fn(), close: vi.fn(async () => {}),
    onData: (listener) => { dataListener = listener; return { dispose: disposeData }; },
    onExit: (listener) => { exitListener = listener; return { dispose: disposeExit }; },
  };
  return { stream, data: (value: string) => dataListener(value), exit: () => exitListener(), disposeData, disposeExit };
}

it('routes data, ownership and terminal operations without affecting another session', async () => {
  const first = makeStream(); const second = makeStream();
  const openStream = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  const emit = vi.fn(); const controller = new TerminalController(openStream, emit);
  const a = await controller.open('window-a', { wsId: 'workspace', shell: 'cmd' });
  const b = await controller.open('window-b', { runId: 'run' });
  expect(openStream).toHaveBeenNthCalledWith(2, 'window-b', { runId: 'run' });
  first.data('hello');
  expect(emit).toHaveBeenCalledWith('window-a', { type: 'terminal:data', termId: a.termId, data: 'hello' });
  controller.write('window-b', a.termId, 'private');
  expect(first.stream.write).not.toHaveBeenCalled();
  expect(emit).toHaveBeenLastCalledWith('window-b', expect.objectContaining({ type: 'terminal:error', code: 'not_found' }));
  controller.resize('window-a', a.termId, 0, 24);
  expect(emit).toHaveBeenLastCalledWith('window-a', expect.objectContaining({ type: 'terminal:error', code: 'invalid_request' }));
  controller.resize('window-a', a.termId, 100, 30);
  expect(first.stream.resize).toHaveBeenCalledWith(100, 30);
  await controller.close('window-a', a.termId);
  expect(first.disposeData).toHaveBeenCalledOnce(); expect(first.disposeExit).toHaveBeenCalledOnce();
  controller.write('window-b', b.termId, 'still running');
  expect(second.stream.write).toHaveBeenCalledWith('still running');
  second.exit();
  await expect(controller.close('window-b', b.termId)).rejects.toThrow('not found');
});

it('does not leak runtime errors and keeps a session usable after close failure', async () => {
  const item = makeStream();
  vi.mocked(item.stream.write).mockImplementation(() => { throw new Error('/private/path'); });
  vi.mocked(item.stream.close).mockRejectedValueOnce(new Error('/private/path'));
  const emit = vi.fn(); const controller = new TerminalController(async () => item.stream, emit);
  const { termId } = await controller.open('owner', { wsId: 'ws' });
  controller.write('owner', termId, 'data');
  expect(emit).toHaveBeenLastCalledWith('owner', expect.objectContaining({ code: 'internal_error', message: 'Terminal operation failed' }));
  await expect(controller.close('owner', termId)).rejects.toThrow('Unable to close terminal');
  controller.resize('owner', termId, 80, 24);
  expect(item.stream.resize).toHaveBeenCalledWith(80, 24);
  await controller.close('owner', termId);
  await expect(controller.open('owner', { wsId: 'ws', runId: 'run' })).rejects.toThrow('Invalid terminal target');
});

it('rejects an open when the stream exits during subscription', async () => {
  const item = makeStream();
  item.stream.onExit = (listener) => { listener(); return { dispose: item.disposeExit }; };
  const controller = new TerminalController(async () => item.stream, vi.fn());

  await expect(controller.open('owner', { wsId: 'ws' })).rejects.toThrow('Unable to open terminal');
  expect(item.disposeData).toHaveBeenCalledOnce();
  expect(item.disposeExit).toHaveBeenCalledOnce();
  expect(item.stream.close).toHaveBeenCalledOnce();
});
