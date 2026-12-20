import { describe, expect, it } from 'vitest';
import { browserShortcut, nextZoom, ZOOM_MAX, ZOOM_MIN, type KeyInput } from './browser-keys';

const key = (k: string, code: string, mods: Partial<KeyInput> = {}): KeyInput => ({ type: 'keyDown', key: k, code, control: false, meta: false, alt: false, shift: false, ...mods });

describe('웹페이지 확대 단계', () => {
  it('Chrome과 같은 단계로 오르내리고 50%~300%를 넘지 않는다', () => {
    expect(nextZoom(1, 'in')).toBe(1.1);
    expect(nextZoom(1.1, 'in')).toBe(1.25);
    expect(nextZoom(1, 'out')).toBe(0.9);
    expect(nextZoom(0.67, 'out')).toBe(0.5);
    expect(nextZoom(ZOOM_MAX, 'in')).toBe(ZOOM_MAX);
    expect(nextZoom(ZOOM_MIN, 'out')).toBe(ZOOM_MIN);
    expect(nextZoom(1.3, 'in')).toBe(1.5);
    expect(nextZoom(1.3, 'out')).toBe(1.25);
    expect(nextZoom(9, 'out')).toBe(2.5);
    expect(nextZoom(2.5, 'reset')).toBe(1);
    expect(nextZoom(Number.NaN, 'in')).toBe(1);
  });
});

describe('브라우저 단축키', () => {
  it('F11: 웹페이지만 보기(웹페이지·앱 화면 모두)', () => {
    expect(browserShortcut(key('F11', 'F11'), 'page')).toBe('toggle-focus');
    expect(browserShortcut(key('F11', 'F11'), 'app')).toBe('toggle-focus');
    expect(browserShortcut({ ...key('F11', 'F11'), type: 'keyUp' }, 'page')).toBeNull();
  });

  it('Ctrl +/−/0 확대, 한글 입력 상태(물리 키)와 숫자 키패드도', () => {
    expect(browserShortcut(key('=', 'Equal', { control: true }), 'page')).toBe('zoom-in');
    expect(browserShortcut(key('+', 'Equal', { control: true, shift: true }), 'page')).toBe('zoom-in');
    expect(browserShortcut(key('+', 'NumpadAdd', { control: true }), 'app')).toBe('zoom-in');
    expect(browserShortcut(key('-', 'Minus', { control: true }), 'page')).toBe('zoom-out');
    expect(browserShortcut(key('0', 'Digit0', { control: true }), 'page')).toBe('zoom-reset');
    expect(browserShortcut(key('ㄱ', 'KeyR', { control: true }), 'page')).toBe('reload');
  });

  it('F5·Ctrl+R 새로고침은 웹페이지 안에서만(앱 화면은 그대로)', () => {
    expect(browserShortcut(key('F5', 'F5'), 'page')).toBe('reload');
    expect(browserShortcut(key('r', 'KeyR', { control: true }), 'page')).toBe('reload');
    expect(browserShortcut(key('F5', 'F5'), 'app')).toBeNull();
    expect(browserShortcut(key('r', 'KeyR', { control: true }), 'app')).toBeNull();
  });

  it('Ctrl+Shift+−(Ctrl+_)는 터미널 실행 취소에 쓰이므로 가로채지 않는다', () => {
    expect(browserShortcut(key('_', 'Minus', { control: true, shift: true }), 'app')).toBeNull();
    expect(browserShortcut(key('_', 'Minus', { control: true, shift: true }), 'page')).toBeNull();
    expect(browserShortcut(key('-', 'NumpadSubtract', { control: true }), 'app')).toBe('zoom-out');
  });

  it('나머지 키(Esc·Ctrl+C·Alt 조합·글자)는 가로채지 않는다', () => {
    for (const k of [key('Escape', 'Escape'), key('c', 'KeyC', { control: true }), key('=', 'Equal', { control: true, alt: true }), key('a', 'KeyA'), key('0', 'Digit0'), key('r', 'KeyR', { control: true, shift: true })]) {
      expect(browserShortcut(k, 'page')).toBeNull();
    }
  });
});
