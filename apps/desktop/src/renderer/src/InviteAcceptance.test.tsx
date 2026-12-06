// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InviteAcceptance } from './InviteAcceptance';

it('requires a folder, preserves it on cancellation, and retries a failed link', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const chooseFolder = vi.fn().mockResolvedValueOnce('/local/team').mockResolvedValueOnce(null);
  const workspace = { id: 'local' };
  const accept = vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValueOnce(workspace);
  const onLinked = vi.fn();
  await act(async () => { root.render(createElement(InviteAcceptance, { code: 'abc', chooseFolder, accept, onLinked })); });
  const button = (name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name)!;
  expect(button('초대 수락 및 연결').disabled).toBe(true);
  await act(async () => { button('로컬 폴더 선택').click(); });
  await act(async () => { button('로컬 폴더 선택').click(); });
  expect(container.textContent).toContain('/local/team');
  await act(async () => { button('초대 수락 및 연결').click(); });
  expect(container.textContent).toContain('연결하지 못했습니다');
  expect(onLinked).not.toHaveBeenCalled();
  await act(async () => { button('초대 수락 및 연결').click(); });
  expect(accept).toHaveBeenLastCalledWith('abc', '/local/team');
  expect(onLinked).toHaveBeenCalledWith(workspace);
  await act(async () => { root.render(createElement(InviteAcceptance, { code: 'different', chooseFolder, accept, onLinked })); });
  expect(button('초대 수락 및 연결').disabled).toBe(true);
  await act(async () => { root.unmount(); }); container.remove();
});
