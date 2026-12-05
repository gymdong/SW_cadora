/**
 * 내장 브라우저 화면 규칙(Electron 없이 시험할 수 있게 따로 둔다).
 * - 페이지를 열지 못했을 때 보여 줄 안내 문구(Chromium 네트워크 오류 번호 → 한국어).
 * - 팝업 창(로그인 창 등)을 앱 창 가운데에서 하나씩 비켜 띄울 자리.
 */
import type { Rect } from '../shared/bridge';

/** Chromium 오류 번호(net_error_list.h)별 안내. 없는 번호는 일반 안내를 쓴다. */
export function loadErrorMessage(code: number): string {
  switch (code) {
    case -105: // ERR_NAME_NOT_RESOLVED
    case -137: // ERR_NAME_RESOLUTION_FAILED
      return '주소를 찾지 못했어요. 주소가 맞는지 확인해 주세요.';
    case -102: // ERR_CONNECTION_REFUSED
      return '서버가 연결을 거부했어요. 서버가 켜져 있는지 확인해 주세요.';
    case -106: // ERR_INTERNET_DISCONNECTED
    case -21: // ERR_NETWORK_CHANGED
      return '인터넷 연결을 확인해 주세요.';
    case -7: // ERR_TIMED_OUT
    case -118: // ERR_CONNECTION_TIMED_OUT
      return '서버가 응답하지 않아요.';
    case -100: // ERR_CONNECTION_CLOSED
    case -101: // ERR_CONNECTION_RESET
    case -104: // ERR_CONNECTION_FAILED
    case -109: // ERR_ADDRESS_UNREACHABLE
    case -324: // ERR_EMPTY_RESPONSE
      return '서버와 연결하지 못했어요.';
    case -107: // ERR_SSL_PROTOCOL_ERROR
    case -113: // ERR_SSL_VERSION_OR_CIPHER_MISMATCH
    case -501: // ERR_INSECURE_RESPONSE
      return '보안 연결을 만들지 못했어요.';
    case -312: // ERR_UNSAFE_PORT
      return '브라우저가 보안상 막아 둔 포트라 열 수 없어요. 다른 포트를 써 주세요.';
    case -310: // ERR_TOO_MANY_REDIRECTS
      return '이 페이지가 다른 주소로 너무 많이 넘겨요.';
    case -10: // ERR_ACCESS_DENIED
    case -20: // ERR_BLOCKED_BY_CLIENT
    case -27: // ERR_BLOCKED_BY_RESPONSE
      return '이 페이지는 열 수 없게 막혀 있어요.';
    default:
      // -200 ~ -299: 인증서 오류(만료·이름 불일치·믿을 수 없는 발급자 등)
      if (code <= -200 && code > -300) return '보안 인증서에 문제가 있어 열지 않았어요.';
      return '페이지를 열지 못했어요.';
  }
}

/** 팝업 창 기본 크기(로그인 창 기준). 화면이 더 작으면 줄인다. */
export const POPUP_SIZE = { width: 520, height: 720 };
/** 팝업을 하나 더 열 때마다 오른쪽 아래로 비키는 거리(px). */
export const POPUP_STEP = 32;

/**
 * 팝업 창 자리: 앱 창 가운데에 두고, 이미 열린 팝업 수(index)만큼 비켜 놓는다. 화면(작업 영역) 밖으로 나가지 않게 한다.
 * 전에는 자리를 정하지 않아 여러 개가 화면 가운데에 정확히 겹쳐 떴다.
 */
export function popupBounds(parent: Rect, area: Rect, index: number): Rect {
  const width = Math.min(POPUP_SIZE.width, area.width);
  const height = Math.min(POPUP_SIZE.height, area.height);
  const offset = POPUP_STEP * Math.max(0, index);
  const clamp = (v: number, min: number, max: number) => Math.round(Math.min(Math.max(v, min), max));
  return {
    x: clamp(parent.x + (parent.width - width) / 2 + offset, area.x, area.x + area.width - width),
    y: clamp(parent.y + (parent.height - height) / 2 + offset, area.y, area.y + area.height - height),
    width,
    height,
  };
}
