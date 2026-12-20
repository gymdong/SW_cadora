// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TeamConfig } from './TeamConfig';

const config = { repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } };

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

it('preserves the draft on conflict and loads the latest version only on request', async () => {
  const getConfig = vi.fn().mockResolvedValueOnce({ version: 1, config }).mockResolvedValueOnce({ version: 2, config: { ...config, watch: { extraIgnore: ['latest'] } } });
  const putConfig = vi.fn().mockRejectedValueOnce(new Error('현재 상태와 충돌')).mockResolvedValueOnce({ version: 3 });
  Object.defineProperty(window, 'cadora', { configurable: true, value: { team: { getConfig, putConfig } } });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(TeamConfig, { id: 'team', role: 'LEADER', version: 1 })); });
  const textarea = container.querySelector('textarea')!;
  const draft = JSON.stringify({ ...config, watch: { extraIgnore: ['draft'] } });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, draft);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === label)!;
  await act(async () => { button('서버에 저장').click(); });
  expect(textarea.value).toBe(draft);
  expect(button('서버에 저장').disabled).toBe(true);
  expect(container.textContent).toContain('버전 2');
  await act(async () => { button('최신 설정을 편집기에 불러오기').click(); });
  expect(textarea.value).toContain('latest');
  await act(async () => { button('서버에 저장').click(); });
  expect(putConfig).toHaveBeenLastCalledWith('team', 2, expect.objectContaining({ watch: { extraIgnore: ['latest'] } }), '');
  await act(async () => { root.unmount(); });
});
