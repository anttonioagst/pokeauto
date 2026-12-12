import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { GAME_ORIGIN, protectView } from '../electron/session/visual';

it('rejects foreign frames, redirects, storage access and results after navigation', async () => {
  const other = 'https://pokeidle.io.invalid';
  const storage = { getItem: vi.fn(), setItem: vi.fn() };
  const page = { top: {} };
  page.top = page;
  const wc = Object.assign(new EventEmitter(), {
    mainFrame: { url: other }, getURL: () => GAME_ORIGIN, isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: vi.fn(async (_, [{ code }]) =>
      new Function('window', 'location', 'localStorage', 'return ' + code)(page, new URL(other), storage)),
  });
  const run = protectView(wc as never, () => true);
  const event = { preventDefault: vi.fn() };
  wc.emit('will-navigate', event, other);
  wc.emit('will-redirect', event, 'blob:' + GAME_ORIGIN + '/id');
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  const script = "localStorage.setItem('k', localStorage.getItem('k'))";
  await expect(run(script)).rejects.toThrow();
  expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  wc.mainFrame.url = GAME_ORIGIN;
  await expect(run(script)).resolves.toBeNull();
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  const pending = run(script);
  wc.emit('did-start-navigation');
  await expect(pending).rejects.toThrow();
});

it('keeps a session read alive across subframe and same-document navigations', async () => {
  const storage = { getItem: vi.fn(() => 'v') };
  const page = { top: {} };
  page.top = page;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const wc = Object.assign(new EventEmitter(), {
    mainFrame: { url: GAME_ORIGIN }, getURL: () => GAME_ORIGIN, isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: vi.fn(async (_, [{ code }]) => {
      await gate;
      return new Function('window', 'location', 'localStorage', 'return ' + code)(page, new URL(GAME_ORIGIN), storage);
    }),
  });
  const run = protectView(wc as never, () => true);
  const pending = run("localStorage.getItem('k')");
  wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  release();
  await expect(pending).resolves.toBe('v');
  const next = run("localStorage.getItem('k')");
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  await expect(next).rejects.toThrow();
});
