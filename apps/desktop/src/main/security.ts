/**
 * 앱 화면(renderer) 창의 이동·새 창 정책. Electron API 없이 판단만 하는 순수 함수라 단위 테스트로 검증한다.
 *
 * - 앱 화면은 다른 페이지로 이동하지 않는다. 웹 페이지는 워크스페이스 브라우저(#26, WebContentsView)에서 연다.
 * - 화면 안의 링크 중 http·https만 사용자의 기본 브라우저로 넘긴다. file:, javascript:, data: 등은 막는다.
 */

/** 기본 브라우저로 넘겨도 되는 주소인지: http·https만 허용한다. */
export function isExternalHttpUrl(rawUrl: string): boolean {
  try {
    const { protocol } = new URL(rawUrl);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** 이 PC의 개발 서버 주소(localhost:3000, 127.0.0.1:8080 등): 주소창에 scheme 없이 쓰면 http로 연다. */
const LOOPBACK_INPUT = /^(localhost|[a-z0-9-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i;

/**
 * 주소창·새 탭 입력을 주소로 바꾼다. "://"가 있으면 그대로 두고, 없으면 이 PC 주소는 http, 나머지는 https를 붙인다.
 * (예전에는 "localhost:3000"의 "localhost:"를 scheme으로 보아 열지 못했다.) 결과가 http·https인지는 isExternalHttpUrl로 따로 검사한다.
 */
export function normalizeUrlInput(raw: string): string {
  const s = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  return `${LOOPBACK_INPUT.test(s) ? 'http' : 'https'}://${s}`;
}

/**
 * IPC를 보낸 화면이 Cadora 앱 화면인지(보안: 웹 페이지가 window.cadora 기능을 부르지 못하게).
 * 개발 중에는 Vite 개발 서버 출처, 배포 빌드에서는 앱에 들어 있는 renderer/index.html 파일만 허용한다.
 */
export function isAppSenderUrl(senderUrl: string, devServerUrl: string | undefined, rendererFileUrl: string): boolean {
  try {
    const u = new URL(senderUrl);
    if (devServerUrl) return u.origin === new URL(devServerUrl).origin;
    const expected = new URL(rendererFileUrl);
    return u.protocol === 'file:' && decodeURIComponent(u.pathname) === decodeURIComponent(expected.pathname);
  } catch {
    return false;
  }
}

/**
 * 앱 화면 창이 그대로 이동해도 되는 주소인지.
 * 개발 중에는 Vite 개발 서버의 새로고침(HMR)이 같은 출처로 이동하므로 허용하고,
 * 배포 빌드(file://)에서는 어떤 이동도 허용하지 않는다.
 */
export function isAllowedAppNavigation(targetUrl: string, devServerUrl: string | undefined): boolean {
  if (!devServerUrl) return false;
  try {
    return new URL(targetUrl).origin === new URL(devServerUrl).origin;
  } catch {
    return false;
  }
}
