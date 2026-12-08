import { expect, it, vi } from 'vitest';
import { claimSingleInstance } from './single-instance';

it('quits a second process without registering a window handler', () => {
  const app = { requestSingleInstanceLock: vi.fn(() => false), quit: vi.fn(), on: vi.fn() };
  expect(claimSingleInstance(app as never, () => undefined)).toBe(false);
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.on).not.toHaveBeenCalled();
});

it('restores and focuses the existing window when another instance starts', () => {
  const app = { requestSingleInstanceLock: vi.fn(() => true), quit: vi.fn(), on: vi.fn() };
  const win = { isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => true), restore: vi.fn(), show: vi.fn(), focus: vi.fn() };
  expect(claimSingleInstance(app as never, () => win as never)).toBe(true);
  expect(app.on).toHaveBeenCalledWith('second-instance', expect.any(Function));
  app.on.mock.calls[0][1]();
  expect(win.restore).toHaveBeenCalledOnce();
  expect(win.show).toHaveBeenCalledOnce();
  expect(win.focus).toHaveBeenCalledOnce();
  win.isDestroyed.mockReturnValue(true);
  app.on.mock.calls[0][1]();
  expect(win.focus).toHaveBeenCalledOnce();
});
