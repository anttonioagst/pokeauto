import { useEffect, useState } from 'react';
import type { TrainerLook } from '../../shared/types';
import { ASSET_ORIGIN } from './gameIcons';

// Retrato do treinador montado como o cliente oficial (sprites.mjs + cores-outfit.mjs): o quadro parado de frente
// (direção 3, quadro 1) com a máscara de cores pintada, encaixado num quadrado. Tudo pelo pokeauto-asset:// (cache em disco).

/** gerarPaleta() de cores-outfit.mjs: 19 tons × 7 faixas de saturação/intensidade (HSI). */
function buildPalette(): [number, number, number][] {
  const STEPS = 19, ROWS = 7;
  const BANDS = [[0.25, 1], [0.25, 0.75], [0.5, 0.75], [0.667, 0.75], [1, 1], [1, 0.75], [1, 0.5]];
  const hsi = (h: number, s: number, i: number): [number, number, number] => {
    if (i === 0) return [0, 0, 0];
    if (s === 0) { const v = Math.round(i * 255); return [v, v, v]; }
    let r = 0, g = 0, b = 0;
    const low = i * (1 - s);
    if (h < 1 / 6) { r = i; b = low; g = b + (i - b) * 6 * h; }
    else if (h < 2 / 6) { g = i; b = low; r = g - (i - b) * (6 * h - 1); }
    else if (h < 3 / 6) { g = i; r = low; b = r + (i - r) * (6 * h - 2); }
    else if (h < 4 / 6) { b = i; r = low; g = b - (i - r) * (6 * h - 3); }
    else if (h < 5 / 6) { b = i; g = low; r = g + (i - g) * (6 * h - 4); }
    else { r = i; g = low; b = r - (r - g) * (6 * h - 5); }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  };
  const out: [number, number, number][] = [];
  for (let c = 0; c < STEPS * ROWS; c++) {
    if (c % STEPS === 0) { out.push(hsi(0, 0, 1 - c / STEPS / ROWS)); continue; }
    const [s, i] = BANDS[Math.floor(c / STEPS)];
    out.push(hsi((c % STEPS) / 18, s, i));
  }
  return out;
}
const PALETTE = buildPalette();

type Json = Record<string, unknown>;
const localize = (p: string) => p.replace(/^\/assets-packs/, '/assets/asset-packs');
const getJson = (p: string): Promise<Json | null> =>
  fetch(`${ASSET_ORIGIN}${localize(p)}`).then((r) => (r.ok ? (r.json() as Promise<Json>) : null)).catch(() => null);
const loadImage = (p: string): Promise<HTMLImageElement | null> => new Promise((ok) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => ok(img);
  img.onerror = () => ok(null);
  img.src = `${ASSET_ORIGIN}${localize(p)}`;
});

let index: Promise<Json | null> | null = null;
const cache = new Map<string, Promise<string | null>>();
type Rect = { page: number; x: number; y: number; w: number; h: number };

const outfits = (): Promise<Json | null> => (index ??= getJson('/assets/asset-packs/outfits-index.json').then((j) => (j?.outfits as Json) ?? null));

async function render(look: TrainerLook): Promise<string | null> {
  const entry = (await outfits())?.[String(look.looktype)] as Json | undefined;
  if (!entry || typeof entry.manifest !== 'string') return null;
  const manifest = await getJson(entry.manifest);
  const cat = manifest && Object.values((manifest.categories ?? {}) as Record<string, { pages: { image: string }[] }>)[0];
  if (!manifest || !cat) return null;
  // Arquivo "quadro_?_?_direção[_template].png": queremos o quadro 1 olhando para a frente (direção 3).
  let frame: Rect | null = null, mask: Rect | null = null;
  for (const [key, asset] of Object.entries((manifest.assets ?? {}) as Record<string, { frames?: Rect[] }>)) {
    const stem = key.split('/').pop()!.replace(/\.png$/, '');
    const isMask = stem.endsWith('_template');
    const n = (isMask ? stem.slice(0, -9) : stem).split('_').map(Number);
    const f = asset.frames?.[0];
    if (!f || n[0] !== 1 || n[3] !== 3) continue;
    if (isMask) mask = f; else frame = f;
  }
  if (!frame) return null;
  const img = await loadImage(cat.pages[frame.page ?? 0]?.image ?? '');
  if (!img) return null;
  const { w, h } = frame;
  const cv = document.createElement('canvas');
  cv.width = w * 2; cv.height = h;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  if (!cx) return null;
  cx.imageSmoothingEnabled = false;
  cx.drawImage(img, frame.x, frame.y, w, h, 0, 0, w, h);
  if (mask) cx.drawImage(img, mask.x, mask.y, w, h, w, 0, w, h);
  const base = cx.getImageData(0, 0, w, h);
  const b = base.data;
  const m = mask ? cx.getImageData(w, 0, w, h).data : null;
  if (m && entry.colorizable !== false) {
    // pintarQuadro: amarelo = cabeça, vermelho = corpo, verde = pernas, azul = pés; multiplica a cor da paleta.
    const colors = look.visual.map((i) => PALETTE[i] ?? PALETTE[0]);
    for (let i = 0; i < b.length; i += 4) {
      if (b[i + 3] === 0 || m[i + 3] === 0) continue;
      const r = m[i] >= 128, g = m[i + 1] >= 128, bl = m[i + 2] >= 128;
      const c = r && g ? colors[0] : r ? colors[1] : g ? colors[2] : bl ? colors[3] : null;
      if (!c) continue;
      b[i] = (b[i] * c[0]) / 255; b[i + 1] = (b[i + 1] * c[1]) / 255; b[i + 2] = (b[i + 2] * c[2]) / 255;
    }
  }
  // Área visível do boneco.
  let x1 = w, y1 = h, x2 = -1, y2 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (b[(y * w + x) * 4 + 3] > 8) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y); }
  }
  if (x2 < 0) return null;
  // Como o ranking do jogo (desenharTreinadorRanking): o boneco inteiro num quadrado, centrado e apoiado embaixo.
  const bw = x2 - x1 + 1, bh = y2 - y1 + 1;
  const side = Math.max(bw, bh) + 2;
  const cxm = (x1 + x2 + 1) / 2;
  const cym = y2 + 2 - side / 2;
  const out = document.createElement('canvas');
  out.width = side; out.height = side;
  const ox = out.getContext('2d');
  if (!ox) return null;
  cx.putImageData(base, 0, 0);
  ox.imageSmoothingEnabled = false;
  ox.drawImage(cv, Math.round(cxm - side / 2), Math.round(cym - side / 2), side, side, 0, 0, side, side);
  return out.toDataURL('image/png');
}

/** Data URL do retrato do treinador; `null` enquanto carrega ou se o jogo não tiver a roupa. */
export function trainerPortrait(look: TrainerLook): Promise<string | null> {
  const key = `${look.looktype}|${look.visual.join(',')}`;
  let p = cache.get(key);
  if (!p) {
    p = render(look).catch(() => null);
    cache.set(key, p);
    // Falha (site fora, cache vazio): tenta de novo na próxima vez que a tela pedir.
    void p.then((url) => { if (!url) { cache.delete(key); } });
  }
  return p;
}

export function useTrainerPortrait(look: TrainerLook | null | undefined): string | null {
  const key = look ? `${look.looktype}|${look.visual.join(',')}` : '';
  const [state, setState] = useState<{ key: string; url: string | null }>({ key: '', url: null });
  useEffect(() => {
    if (!look) return;
    let alive = true;
    void trainerPortrait(look).then((url) => { if (alive) setState({ key, url }); });
    return () => { alive = false; };
    // a chave cobre looktype e cores
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state.url : null;
}

/* ---------- Pokémon: o mesmo quadro de frente do outfit, sem pintar, recortado justo (o "sprite grande" do jogo). ---------- */

const NO_COLORS: TrainerLook['visual'] = [0, 0, 0, 0];
let byName: Promise<Map<string, number>> | null = null;

/** nome da espécie em minúsculas → looktype, pelo índice de outfits do jogo (kind "pokemon"). */
function creatureLooktypes(): Promise<Map<string, number>> {
  byName ??= outfits().then((o) => {
    const m = new Map<string, number>();
    for (const [id, e] of Object.entries(o ?? {})) {
      const entry = e as Json;
      if (entry.kind === 'pokemon' && typeof entry.name === 'string' && !m.has(entry.name.toLowerCase())) m.set(entry.name.toLowerCase(), Number(id));
    }
    return m;
  });
  return byName;
}

/** Data URL do Pokémon pelo looktype, ou pelo nome quando o looktype não vier. */
export async function creaturePortrait(q: { looktype?: number | null; name?: string | null }): Promise<string | null> {
  let lt = q.looktype ?? null;
  if (!lt && q.name) lt = (await creatureLooktypes()).get(q.name.trim().toLowerCase().replace(/^shiny\s+/, '')) ?? null;
  if (!lt) return null;
  return trainerPortrait({ looktype: lt, visual: NO_COLORS });
}

export function useCreaturePortrait(looktype: number | null | undefined, name: string | null | undefined): string | null {
  const key = `${looktype ?? ''}|${name ?? ''}`;
  const [state, setState] = useState<{ key: string; url: string | null }>({ key: '', url: null });
  useEffect(() => {
    if (!looktype && !name) return;
    let alive = true;
    void creaturePortrait({ looktype, name }).then((url) => { if (alive) setState({ key, url }); });
    return () => { alive = false; };
    // a chave cobre looktype e nome
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state.url : null;
}
