import { describe, expect, it } from 'vitest';
import { terminalData, terminalId, terminalSize, terminalTarget } from './terminal-input';

describe('untrusted terminal IPC input', () => {
  it('accepts only the two documented target shapes', () => {
    expect(terminalTarget({ runId: 'run' })).toEqual({ runId: 'run' });
    expect(terminalTarget({ wsId: 'workspace', shell: 'cmd' })).toEqual({ wsId: 'workspace', shell: 'cmd' });
    for (const input of [null, [], {}, { runId: '' }, { runId: 'run', wsId: 'ws' }, { wsId: 'ws', shell: 'bash' }, { wsId: 'ws', command: 'anything' }]) {
      expect(() => terminalTarget(input)).toThrow();
    }
  });
  it('rejects invalid identifiers, data and dimensions', () => {
    for (const value of [null, '', 1]) expect(() => terminalId(value)).toThrow();
    expect(terminalData('')).toBe('');
    expect(() => terminalData(null)).toThrow();
    for (const size of [[0, 1], [1, 1001], [1.5, 2], [Infinity, 1], ['80', 24]]) expect(() => terminalSize(...size as [unknown, unknown])).toThrow();
    expect(terminalSize(80, 24)).toEqual({ cols: 80, rows: 24 });
  });
});
