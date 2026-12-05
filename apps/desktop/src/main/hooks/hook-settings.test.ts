import { expect, it } from 'vitest';
import { mergeHookSettings } from './hook-settings';

it('preserves user hooks and settings and adds each relay only once', () => {
  const input = { permissions: { allow: ['Read'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'user-command' }] }] } };
  const result = mergeHookSettings(input, 'C:\\Program Files\\Cadora\\hook-relay.cjs');
  expect(input.hooks.Stop).toHaveLength(1);
  expect(result.permissions).toEqual(input.permissions);
  expect((result.hooks as Record<string, unknown[]>).Stop).toHaveLength(2);
  expect(mergeHookSettings(result, 'C:\\Program Files\\Cadora\\hook-relay.cjs')).toEqual(result);
  expect((result.hooks as Record<string, unknown[]>).PostToolUse).toEqual([{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: 'node "C:/Program Files/Cadora/hook-relay.cjs"' }] }]);
});

it('rejects unsafe commands and malformed settings without mutating input', () => {
  for (const path of ['relative.cjs', '/tmp/$(touch bad).cjs', 'C:\\%SECRET%\\relay.cjs', '/tmp/evil".cjs']) {
    expect(() => mergeHookSettings({}, path)).toThrow('Unsafe relay path');
  }
  const input = { hooks: { Stop: 'invalid' } };
  expect(() => mergeHookSettings(input, '/app/hook-relay.cjs')).toThrow('Invalid Hook settings');
  expect(input).toEqual({ hooks: { Stop: 'invalid' } });
});
