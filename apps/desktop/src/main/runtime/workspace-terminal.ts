import type { PtyRuntime } from './pty-runtime';
import { openPtyTerminal } from './pty-terminal-stream';
import type { TerminalTarget } from './terminal-input';

/** The workspace owner must resolve and authorize IDs in main, never from renderer paths. */
export function workspaceTerminalOpener(
  authorize: (owner: string, wsId: string) => Promise<boolean>,
  runtimeFor: (wsId: string) => PtyRuntime,
) {
  return async (owner: string, target: TerminalTarget) => {
    if (!('wsId' in target) || !await authorize(owner, target.wsId)) throw new Error('Terminal not found');
    const stream = await openPtyTerminal(runtimeFor(target.wsId), target.wsId, target.shell);
    try {
      if (!await authorize(owner, target.wsId)) throw new Error('Terminal not found');
      return stream;
    } catch (error) {
      await stream.close();
      throw error;
    }
  };
}
