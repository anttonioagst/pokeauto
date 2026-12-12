import type { WebContents } from 'electron';

export const GAME_ORIGIN = 'https://pokeidle.io';

function allowed(url: string): boolean {
  try {
    const page = new URL(url);
    return page.protocol === 'https:' && page.origin === GAME_ORIGIN;
  } catch { return false; }
}

// Social login may redirect the main frame through these providers and back. Navigation only:
// session reads/writes still require the page to be on GAME_ORIGIN (see `allowed` in the guard below).
const LOGIN_ORIGINS = new Set(['https://accounts.google.com', 'https://discord.com']);

function navigable(url: string): boolean {
  if (allowed(url)) return true;
  try { return LOGIN_ORIGINS.has(new URL(url).origin); } catch { return false; }
}

export function protectView(wc: WebContents, current: () => boolean) {
  let epoch = 0;
  // Only a main-frame document change can swap the storage under a running script: ads/iframes and
  // same-document routing (pushState/hash) must not abort session reads.
  wc.on('did-start-navigation', (details?: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details && (details.isMainFrame === false || details.isSameDocument === true)) return;
    epoch++;
  });
  wc.on('will-navigate', (event, url) => {
    if (!navigable(event.url ?? url)) event.preventDefault();
  });
  wc.on('will-redirect', (event, url) => {
    if (!navigable(event.url ?? url)) event.preventDefault();
  });

  return async (script: string) => {
    const start = epoch;
    const frame = wc.mainFrame;
    const valid = () => current() && !wc.isDestroyed() && epoch === start &&
      ((!wc.executeJavaScriptInIsolatedWorld && !wc.getURL && !frame) ||
        (frame && frame === wc.mainFrame && allowed(frame.url) && allowed(wc.getURL())));
    if (!valid()) throw new Error('Página inválida');
    // Recheck in the isolated world before touching storage, even if navigation
    // committed between the main-process check and execution.
    const code = `(() => {
      if (typeof window !== 'undefined' && (window !== window.top || location.protocol !== 'https:' || location.origin !== ${JSON.stringify(GAME_ORIGIN)})) return null;
      return ${script}
    })()`;
    const result = wc.executeJavaScriptInIsolatedWorld
      ? await wc.executeJavaScriptInIsolatedWorld(1001, [{ code }])
      : await wc.executeJavaScript(code);
    if (!valid()) throw new Error('Página alterada');
    return result;
  };
}
