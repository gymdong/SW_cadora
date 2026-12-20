import { describe, expect, it } from 'vitest';
import { isAllowedAppNavigation, isAppSenderUrl, isExternalHttpUrl, normalizeUrlInput } from './security';

describe('isExternalHttpUrl', () => {
  it.each(['https://github.com/gymdong/SW_cadora', 'http://localhost:3000/', 'HTTPS://EXAMPLE.COM'])(
    'allows %s',
    (url) => {
      expect(isExternalHttpUrl(url)).toBe(true);
    },
  );

  it.each([
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'cadora://invite/abc',
    'ms-settings:privacy',
    'not a url',
    '',
  ])('blocks %s', (url) => {
    expect(isExternalHttpUrl(url)).toBe(false);
  });
});

describe('isAllowedAppNavigation', () => {
  const dev = 'http://localhost:5173/';

  it('allows reloads from the dev server origin', () => {
    expect(isAllowedAppNavigation('http://localhost:5173/index.html', dev)).toBe(true);
  });

  it('blocks other origins during development', () => {
    expect(isAllowedAppNavigation('http://localhost:5174/', dev)).toBe(false);
    expect(isAllowedAppNavigation('https://example.com/', dev)).toBe(false);
  });

  it('blocks every navigation in packaged builds, including file URLs', () => {
    expect(isAllowedAppNavigation('file:///C:/Users/me/evil.html', undefined)).toBe(false);
    expect(isAllowedAppNavigation('http://localhost:5173/', undefined)).toBe(false);
  });
});

describe('isAppSenderUrl', () => {
  const file = 'file:///C:/Users/u/cadora/apps/desktop/out/renderer/index.html';
  it('배포 빌드: 앱의 renderer/index.html만 허용한다', () => {
    expect(isAppSenderUrl(file, undefined, file)).toBe(true);
    expect(isAppSenderUrl(`${file}#team`, undefined, file)).toBe(true);
    expect(isAppSenderUrl('file:///C:/Users/u/Downloads/evil.html', undefined, file)).toBe(false);
    expect(isAppSenderUrl('https://example.com/', undefined, file)).toBe(false);
  });
  it('개발 모드: Vite 개발 서버 출처만 허용한다', () => {
    expect(isAppSenderUrl('http://localhost:5173/#home', 'http://localhost:5173', file)).toBe(true);
    expect(isAppSenderUrl('http://localhost:5174/', 'http://localhost:5173', file)).toBe(false);
    expect(isAppSenderUrl('https://accounts.google.com/', 'http://localhost:5173', file)).toBe(false);
  });
  it('잘못된 주소는 거부한다', () => {
    expect(isAppSenderUrl('not a url', undefined, file)).toBe(false);
  });
});

describe('normalizeUrlInput(주소창 입력)', () => {
  it('scheme 없이 쓴 이 PC 주소는 http, 나머지는 https로 연다', () => {
    expect(normalizeUrlInput('localhost:3000')).toBe('http://localhost:3000');
    expect(normalizeUrlInput(' localhost:5173/login?x=1 ')).toBe('http://localhost:5173/login?x=1');
    expect(normalizeUrlInput('localhost')).toBe('http://localhost');
    expect(normalizeUrlInput('127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(normalizeUrlInput('[::1]:4000/v1')).toBe('http://[::1]:4000/v1');
    expect(normalizeUrlInput('app.localhost:3000')).toBe('http://app.localhost:3000');
    expect(normalizeUrlInput('example.com')).toBe('https://example.com');
    expect(normalizeUrlInput('example.com:8443/a')).toBe('https://example.com:8443/a');
    expect(normalizeUrlInput('localhost.example.com')).toBe('https://localhost.example.com');
    expect(normalizeUrlInput('http://example.com')).toBe('http://example.com');
    expect(normalizeUrlInput('https://localhost:3000')).toBe('https://localhost:3000');
  });

  it('http·https가 아닌 입력은 결과도 열 수 있는 주소가 되지 않는다', () => {
    for (const raw of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'data:text/html,x', 'about:blank', 'chrome://settings']) {
      expect(isExternalHttpUrl(normalizeUrlInput(raw)), raw).toBe(false);
    }
  });
});
