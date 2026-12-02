/** 이 함수들은 문자열 경계만 확인한다. 실제 파일 접근 전에는 호출 측에서 realpath를 검증해야 한다. */
type AbsolutePath = { root: string; parts: string[]; windows: boolean };

function parseAbsolute(input: string): AbsolutePath | null {
  if (input.includes('\0')) return null;
  const value = input.replace(/\\/g, '/');
  const drive = /^([a-zA-Z]:)\//.exec(value);
  const unc = /^\/\/([^/]+)\/([^/]+)(?:\/|$)/.exec(value);
  let root: string;
  let remaining: string;
  let windows: boolean;
  if (drive) {
    root = drive[1]!;
    remaining = value.slice(drive[0].length);
    windows = true;
  } else if (unc) {
    if (unc[1] === '?' || unc[1] === '.' || unc[1] === '..' || unc[2] === '.' || unc[2] === '..') return null;
    root = `//${unc[1]}/${unc[2]}`;
    remaining = value.slice(unc[0].length);
    windows = true;
  } else if (value.startsWith('/') && !value.startsWith('//')) {
    root = '/';
    remaining = value.slice(1);
    windows = false;
  } else return null;
  const parts: string[] = [];
  for (const part of remaining.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      if (windows && (part.includes(':') || /[. ]$/.test(part))) return null;
      parts.push(part);
    }
  }
  return { root, parts, windows };
}

/** 정규화된 프로젝트 상대경로 또는 프로젝트 바깥을 뜻하는 null을 반환한다. */
export function toRelative(absolutePath: string, projectRoot: string): string | null {
  const file = parseAbsolute(absolutePath);
  const root = parseAbsolute(projectRoot);
  if (!file || !root || file.windows !== root.windows) return null;
  const equal = (a: string, b: string) => root.windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (!equal(file.root, root.root) || file.parts.length <= root.parts.length) return null;
  if (!root.parts.every((part, index) => equal(part, file.parts[index]!))) return null;
  return file.parts.slice(root.parts.length).join('/');
}

export function dirKey(relativePath: string): string {
  const parts = relativePath.split('/');
  if (parts.length >= 3) return `${parts.slice(0, 2).join('/')}/`;
  if (parts.length === 2) return `${parts[0]}/`;
  return './';
}
