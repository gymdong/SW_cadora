export type TerminalTarget = { runId: string } | { wsId: string; shell?: 'powershell' | 'cmd' };

/** Validate untrusted IPC values before resolving ownership or invoking a runtime. */
export function terminalTarget(value: unknown): TerminalTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid terminal target');
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length === 1 && keys[0] === 'runId' && typeof input.runId === 'string' && input.runId.length > 0) return { runId: input.runId };
  if (keys.includes('wsId') && keys.every((key) => key === 'wsId' || key === 'shell') && typeof input.wsId === 'string' && input.wsId.length > 0 &&
    (input.shell === undefined || input.shell === 'powershell' || input.shell === 'cmd')) {
    return input.shell === undefined ? { wsId: input.wsId } : { wsId: input.wsId, shell: input.shell };
  }
  throw new Error('Invalid terminal target');
}

export function terminalId(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('Invalid terminal ID');
  return value;
}

export function terminalData(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid terminal input');
  return value;
}

export function terminalSize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  if (typeof cols !== 'number' || typeof rows !== 'number' || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 1000) throw new Error('Invalid terminal size');
  return { cols, rows };
}
