// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from './App';
import { TeamPanel } from './TeamPanel';

it('retains a received invite while logged out and previews it after authentication', async () => {
  let receiveInvite: (code: string) => void = () => {};
  let authChanged: (status: string) => void = () => {};
  const me = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ displayName: 'User' });
  const previewInvite = vi.fn().mockResolvedValue({ workspaceName: 'Team', inviterName: 'Alice', role: 'MEMBER', expiresAt: 'later' });
  Object.defineProperty(window, 'cadora', { configurable: true, value: {
    onInviteReceived: (callback: typeof receiveInvite) => { receiveInvite = callback; return () => {}; },
    onAuthChanged: (callback: typeof authChanged) => { authChanged = callback; return () => {}; },
    team: { me, previewInvite, listRemoteWorkspaces: vi.fn().mockResolvedValue([]) },
  } });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(App)); });
  await act(async () => { receiveInvite('abc'); });
  expect(container.textContent).toContain('초대를 확인하려면 먼저 로그인하세요');
  expect(previewInvite).not.toHaveBeenCalled();
  await act(async () => { authChanged('authenticated'); });
  expect(previewInvite).toHaveBeenCalledWith('abc');
  expect(container.textContent).toContain('Team · Alice · MEMBER');
  await act(async () => { root.unmount(); });
  container.remove();
});

it('does not display a stale preview after the invite code changes', async () => {
  let resolvePreview!: (value: object) => void;
  const previewInvite = vi.fn().mockReturnValue(new Promise(resolve => { resolvePreview = resolve; }));
  Object.defineProperty(window, 'cadora', { configurable: true, value: { team: { previewInvite, listRemoteWorkspaces: vi.fn().mockResolvedValue([]) } } });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(TeamPanel, { incomingInviteCode: 'old' })); });
  const input = [...container.querySelectorAll('input')].find(item => item.parentElement?.textContent?.includes('초대 코드'))!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'new');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { resolvePreview({ workspaceName: 'Old Team', inviterName: 'Alice', role: 'MEMBER', expiresAt: 'later' }); });
  expect(input.value).toBe('new');
  expect(container.textContent).not.toContain('Old Team');
  await act(async () => { root.unmount(); }); container.remove();
});
