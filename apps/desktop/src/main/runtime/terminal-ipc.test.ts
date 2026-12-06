import { EventEmitter } from 'node:events';
import type { IpcMain, WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { registerTerminalIpc } from './terminal-ipc';
import type { TerminalStream } from './terminal-controller';

it('rejects untrusted frames, enforces workspace access and cleans up on window destruction', async () => {
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const ipc = {
    handle: (name: string, fn: (...args: never[]) => unknown) => handlers.set(name, fn),
    on: (name: string, fn: (...args: never[]) => unknown) => handlers.set(name, fn),
  } as unknown as IpcMain;
  const frame = {}; const childFrame = {};
  const contents = Object.assign(new EventEmitter(), { id: 42, mainFrame: frame, isDestroyed: () => false, send: vi.fn() });
  const stream: TerminalStream = { write: vi.fn(), resize: vi.fn(), close: vi.fn(async () => {}), onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }) };
  const boundary = registerTerminalIpc(ipc, async (_owner, target) => {
    if (!('wsId' in target) || target.wsId !== 'allowed') throw new Error('Terminal not found');
    return stream;
  });
  boundary.add(contents as unknown as WebContents);
  const invoke = async (name: string, ...args: unknown[]) => handlers.get(name)!(...args as never[]) as Promise<{ ok: boolean; value?: { termId: string }; error?: { code: string } }>;
  const event = { sender: contents, senderFrame: frame };
  expect((await invoke('cadora:terminal:open', { sender: contents, senderFrame: childFrame }, { wsId: 'allowed' })).error?.code).toBe('forbidden');
  expect((await invoke('cadora:terminal:open', { sender: { id: 42 }, senderFrame: frame }, { wsId: 'allowed' })).error?.code).toBe('forbidden');
  expect((await invoke('cadora:terminal:open', event, { wsId: 'other' })).error?.code).toBe('not_found');
  const opened = await invoke('cadora:terminal:open', event, { wsId: 'allowed' });
  expect(opened.ok).toBe(true); const id = opened.value!.termId;
  const otherFrame = {}; const other = Object.assign(new EventEmitter(), { id: 43, mainFrame: otherFrame, isDestroyed: () => false, send: vi.fn() });
  boundary.add(other as unknown as WebContents);
  expect((await invoke('cadora:terminal:close', { sender: other, senderFrame: otherFrame }, id)).error?.code).toBe('not_found');
  handlers.get('cadora:terminal:write')!({ sender: contents, senderFrame: childFrame } as never, id as never, 'bad' as never);
  expect(stream.write).not.toHaveBeenCalled();
  handlers.get('cadora:terminal:write')!(event as never, id as never, 'ok' as never);
  expect(stream.write).toHaveBeenCalledWith('ok');
  handlers.get('cadora:terminal:resize')!(event as never, id as never, 0 as never, 20 as never);
  expect(contents.send).toHaveBeenCalledWith('terminal:error', expect.objectContaining({ code: 'invalid_request', termId: id }));
  contents.emit('destroyed');
  await vi.waitFor(() => expect(stream.close).toHaveBeenCalledOnce());
  expect((await invoke('cadora:terminal:close', event, id)).error?.code).toBe('forbidden');
});

it('closes a pending stream if its window is destroyed before open completes', async () => {
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const ipc = { handle: (name: string, fn: (...args: never[]) => unknown) => handlers.set(name, fn), on: () => {} } as unknown as IpcMain;
  const frame = {}; const contents = Object.assign(new EventEmitter(), { id: 7, mainFrame: frame, isDestroyed: () => false, send: vi.fn() });
  let resolve!: (stream: TerminalStream) => void;
  const stream: TerminalStream = { write() {}, resize() {}, close: vi.fn(async () => {}), onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }) };
  registerTerminalIpc(ipc, () => new Promise((done) => { resolve = done; })).add(contents as unknown as WebContents);
  const pending = handlers.get('cadora:terminal:open')!({ sender: contents, senderFrame: frame } as never, { wsId: 'ws' } as never) as Promise<unknown>;
  contents.emit('destroyed'); resolve(stream);
  await pending;
  expect(stream.close).toHaveBeenCalledOnce();
});
