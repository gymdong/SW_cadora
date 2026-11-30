/**
 * 워크스페이스 브라우저의 단축키와 확대 단계(Electron 없이 판단만 하는 순수 함수라 단위 테스트로 검증한다).
 * - 웹페이지 안에 키보드 초점이 있어도 동작해야 해서 main의 before-input-event에서 판단한다.
 * - Cadora가 쓰는 키만 가로챈다. Esc 등 나머지는 웹페이지로 그대로 보낸다(사이트가 쓴다).
 */

/** Chrome과 같은 확대 단계. 50%~300% 밖으로는 가지 않는다. */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
export const ZOOM_MIN = ZOOM_STEPS[0];
export const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];

export type ZoomDir = 'in' | 'out' | 'reset';

export function nextZoom(current: number, dir: ZoomDir): number {
  if (dir === 'reset' || !Number.isFinite(current)) return 1;
  const cur = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, current));
  if (dir === 'in') return ZOOM_STEPS.find((s) => s > cur + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001) ?? ZOOM_MIN;
}

export type BrowserShortcut = 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'toggle-focus' | 'reload';

/** Electron Input 중 판단에 쓰는 부분. */
export interface KeyInput {
  type: string;
  key: string;
  code: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

/**
 * 키 입력 → Cadora 단축키. 해당 없으면 null(웹페이지·앱 화면으로 그대로 보낸다).
 * F11: 웹페이지만 보기 · Ctrl +/−/0: 확대·축소·100% · F5·Ctrl+R: 새로고침(웹페이지 안에서만).
 * 한글 입력 상태에서도 되도록 key와 code(물리 키)를 함께 본다.
 */
export function browserShortcut(i: KeyInput, where: 'page' | 'app'): BrowserShortcut | null {
  if (i.type !== 'keyDown') return null;
  const mod = i.control || i.meta;
  if (i.key === 'F11' && !mod && !i.alt) return 'toggle-focus';
  if (where === 'page' && i.key === 'F5' && !mod && !i.alt) return 'reload';
  if (!mod || i.alt) return null;
  if (i.key === '=' || i.key === '+' || i.code === 'Equal' || i.code === 'NumpadAdd') return 'zoom-in';
  // Ctrl+Shift+−(Ctrl+_)는 가로채지 않는다: 터미널(bash·Claude Code 입력)에서 실행 취소로 쓴다.
  if (!i.shift && (i.key === '-' || i.code === 'Minus' || i.code === 'NumpadSubtract')) return 'zoom-out';
  if (!i.shift && (i.key === '0' || i.code === 'Digit0' || i.code === 'Numpad0')) return 'zoom-reset';
  if (where === 'page' && !i.shift && (i.key === 'r' || i.key === 'R' || i.code === 'KeyR')) return 'reload';
  return null;
}
