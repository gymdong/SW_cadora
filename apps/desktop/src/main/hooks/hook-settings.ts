import { isAbsolute, win32 } from 'node:path';

const names = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'] as const;

/** Prepare a merge without writing a user's settings file or invoking a shell. */
export function mergeHookSettings(settings: unknown, relayPath: string): Record<string, unknown> {
  if ((!isAbsolute(relayPath) && !win32.isAbsolute(relayPath)) || /["'`$%!?&|<>^()]/.test(relayPath) || [...relayPath].some((char) => char.charCodeAt(0) < 32) || (isAbsolute(relayPath) && relayPath.includes('\\') && process.platform !== 'win32')) throw new Error('Unsafe relay path');
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid Hook settings');
  const original = settings as Record<string, unknown>;
  if (original.hooks !== undefined && (!original.hooks || typeof original.hooks !== 'object' || Array.isArray(original.hooks))) throw new Error('Invalid Hook settings');
  const hooks = { ...(original.hooks as Record<string, unknown> | undefined) };
  const command = `node "${relayPath.replace(/\\/g, '/')}"`;
  for (const name of names) {
    const entries = hooks[name] ?? [];
    if (!Array.isArray(entries)) throw new Error('Invalid Hook settings');
    const matcher = name === 'PostToolUse' ? 'Edit|Write|MultiEdit' : undefined;
    const alreadyInstalled = entries.some((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      const value = entry as Record<string, unknown>;
      return value.matcher === matcher && Array.isArray(value.hooks) && value.hooks.some((hook: unknown) => !!hook && typeof hook === 'object' && (hook as Record<string, unknown>).type === 'command' && (hook as Record<string, unknown>).command === command);
    });
    if (!alreadyInstalled) hooks[name] = [...entries, { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] }];
  }
  return { ...original, hooks };
}
