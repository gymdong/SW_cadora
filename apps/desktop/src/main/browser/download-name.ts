import { basename } from 'node:path';

/** Use a single filename that is valid on both Windows and POSIX. */
export function downloadName(suggested: string): string {
  let name = [...basename(suggested.replaceAll('\\', '/'))]
    .map(char => char.charCodeAt(0) < 32 || '<>:"|?*'.includes(char) ? '_' : char).join('')
    .replace(/[. ]+$/g, '');
  if (!name || name === '.' || name === '..') name = 'download';
  // Windows reserves device names even when followed by an extension.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  return name;
}
