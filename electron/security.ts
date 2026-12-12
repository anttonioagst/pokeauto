import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Origem exata da UI do app: dev server (mesma origem) ou o index.html empacotado. */
export function isTrustedUrl(url: string | undefined, devUrl: string | undefined, indexFile: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (devUrl) return ['http:', 'https:'].includes(u.protocol) && u.origin === new URL(devUrl).origin;
    if (u.protocol !== 'file:' || u.hostname) return false;
    const windows = /^[a-z]:[\\/]/i.test(indexFile);
    const paths = windows ? path.win32 : path.posix;
    return paths.normalize(fileURLToPath(u, { windows })) === paths.normalize(indexFile);
  } catch { return false; }
}

/**
 * Permissões que a página do jogo pode receber. O Electron aprova tudo por padrão (câmera, microfone,
 * localização, notificações, abrir apps externos...): aqui só passa o que um jogo no navegador usa, e só
 * para páginas https do pokeidle.io. Login social (Google, Discord) não precisa de nenhuma delas.
 */
const GAME_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'keyboardLock']);
const GAME_HOST_RE = /(^|\.)pokeidle\.io$/i;

/** Acesso a cookies em iframe (login do Google embutido): pedido pelo site do login, não pelo jogo. */
export function isGamePermissionAllowed(permission: string, requestingUrl: string | undefined, embeddingUrl?: string): boolean {
  if (!requestingUrl) return false;
  try {
    const u = new URL(requestingUrl);
    if (u.protocol !== 'https:') return false;
    if (permission === 'storage-access') {
      return u.origin === 'https://accounts.google.com' && !!embeddingUrl
        && new URL(embeddingUrl).origin === 'https://pokeidle.io';
    }
    return GAME_PERMISSIONS.has(permission) && GAME_HOST_RE.test(u.hostname);
  } catch { return false; }
}

/** Interface do app (sessão padrão): só copiar para a área de transferência. */
export function isAppPermissionAllowed(permission: string): boolean {
  return permission === 'clipboard-sanitized-write';
}

/**
 * Pedido de nova janela vindo da interface do app (link com target=_blank, clique do meio): nunca abre janela
 * do Electron; https vai para o navegador padrão. Devolve a URL a abrir fora, ou null.
 */
export function externalUrlFor(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch { return null; }
}
