import { describe, expect, it } from 'vitest';
import { POPUP_SIZE, POPUP_STEP, loadErrorMessage, popupBounds } from './browser-ui';

describe('페이지를 열지 못했을 때 안내', () => {
  it('흔한 오류는 원인에 맞는 안내를, 모르는 번호는 일반 안내를 보여 준다', () => {
    expect(loadErrorMessage(-105)).toContain('주소를 찾지 못했어요'); // ERR_NAME_NOT_RESOLVED
    expect(loadErrorMessage(-102)).toContain('연결을 거부'); // ERR_CONNECTION_REFUSED
    expect(loadErrorMessage(-106)).toContain('인터넷'); // ERR_INTERNET_DISCONNECTED
    expect(loadErrorMessage(-118)).toContain('응답하지 않아요'); // ERR_CONNECTION_TIMED_OUT
    expect(loadErrorMessage(-202)).toContain('인증서'); // ERR_CERT_AUTHORITY_INVALID
    expect(loadErrorMessage(-201)).toContain('인증서'); // ERR_CERT_DATE_INVALID
    expect(loadErrorMessage(-312)).toContain('포트'); // ERR_UNSAFE_PORT(예: :1, :25, :6000)
    expect(loadErrorMessage(-999)).toBe('페이지를 열지 못했어요.');
    expect(loadErrorMessage(-300)).toBe('페이지를 열지 못했어요.');
  });
});

describe('팝업 창 자리', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const parent = { x: 100, y: 50, width: 1400, height: 900 };

  it('앱 창 가운데에 두고, 열린 팝업 수만큼 비켜 놓는다', () => {
    const first = popupBounds(parent, area, 0);
    expect(first).toEqual({ x: 100 + (1400 - 520) / 2, y: 50 + (900 - 720) / 2, ...POPUP_SIZE });
    const third = popupBounds(parent, area, 2);
    expect(third.x - first.x).toBe(2 * POPUP_STEP);
    expect(third.y - first.y).toBe(2 * POPUP_STEP);
    const all = [0, 1, 2, 3, 4].map((i) => popupBounds(parent, area, i));
    expect(new Set(all.map((b) => `${b.x},${b.y}`)).size).toBe(5);
  });

  it('화면(작업 영역) 밖으로 나가지 않고, 작은 화면에서는 창을 줄인다', () => {
    const small = { x: 0, y: 0, width: 1366, height: 728 };
    const b = popupBounds({ x: 0, y: 0, width: 1366, height: 728 }, small, 4);
    expect(b.height).toBe(720);
    expect(b.y + b.height).toBeLessThanOrEqual(small.y + small.height);
    expect(b.x + b.width).toBeLessThanOrEqual(small.x + small.width);
    const tiny = popupBounds(parent, { x: 0, y: 0, width: 400, height: 500 }, 0);
    expect(tiny).toEqual({ x: 0, y: 0, width: 400, height: 500 });
    // 두 번째 모니터(왼쪽·음수 좌표)에서도 그 모니터 안에 둔다
    const left = { x: -1920, y: 0, width: 1920, height: 1040 };
    const l = popupBounds({ x: -1800, y: 100, width: 1200, height: 800 }, left, 1);
    expect(l.x).toBeGreaterThanOrEqual(left.x);
    expect(l.x + l.width).toBeLessThanOrEqual(left.x + left.width);
  });
});
