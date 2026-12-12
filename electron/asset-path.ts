// Regras puras do protocolo pokeauto-asset:// (sem Electron, testável em Node).
// O renderer pede `pokeauto-asset://game/<caminho do site>`; só passam imagens e JSON de /assets e /img do pokeidle.io.

export const ASSET_SCHEME = 'pokeauto-asset';
export const ASSET_HOST = 'game';
export const GAME_ORIGIN = 'https://pokeidle.io';

const SAFE_PATH = /^\/(?:assets|img)\/[A-Za-z0-9_\-./@]+\.(png|gif|webp|svg|jpe?g|json)$/;
const SAFE_QUERY = /^\?v=[\w.-]{1,40}$/;

const TYPES: Record<string, string> = {
  png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', json: 'application/json',
};

export interface AssetTarget { path: string; ext: string; type: string; upstream: string }

/** Valida a URL pedida e devolve o endereço real no jogo; `null` para qualquer coisa fora da lista. */
export function resolveAsset(url: string): AssetTarget | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${ASSET_SCHEME}:` || u.hostname !== ASSET_HOST) return null;
  const p = u.pathname;
  if (p.includes('..') || p.includes('//') || p.includes('%')) return null;
  const m = SAFE_PATH.exec(p);
  if (!m) return null;
  const search = u.search && SAFE_QUERY.test(u.search) ? u.search : '';
  const ext = m[1].toLowerCase();
  return { path: p + search, ext, type: TYPES[ext], upstream: `${GAME_ORIGIN}${p}${search}` };
}

/** JSON (catálogos) envelhece rápido; imagem quase nunca muda. */
export const ttlFor = (ext: string): number => (ext === 'json' ? 6 * 3_600_000 : 7 * 86_400_000);

export const MAX_ASSET_BYTES = 8 * 1024 * 1024;
