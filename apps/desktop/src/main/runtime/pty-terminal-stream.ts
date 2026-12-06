import type { TerminalStream } from './terminal-controller';
import type { PtyRuntime } from './pty-runtime';

/** Opens a shell owned by a workspace; agent attachment has different close semantics. */
export async function openPtyTerminal(runtime: PtyRuntime, wsId: string, shell?: 'powershell' | 'cmd'): Promise<TerminalStream> {
  const { handle } = await runtime.openTerminal(wsId, shell);
  return {
    write: (data) => runtime.write(wsId, handle, data),
    resize: (cols, rows) => runtime.resize(wsId, handle, cols, rows),
    onData: (listener) => runtime.onData(wsId, handle, listener),
    onExit: (listener) => runtime.onExit(wsId, handle, listener),
    close: () => runtime.stop(wsId, handle),
  };
}
