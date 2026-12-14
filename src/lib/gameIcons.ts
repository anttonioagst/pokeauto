import { useSyncExternalStore } from 'react';

// Imagens do jogo do jeito que o cliente oficial monta (pokeidle.io/app.js, shared/icone-item.mjs e sprites.mjs),
// servidas pelo protocolo pokeauto-asset:// do main, que busca sob demanda e guarda em disco.

/** Origem das imagens do jogo. Uma prévia no navegador (sem Electron) pode trocar por um proxy próprio. */
export const ASSET_ORIGIN: string = (globalThis as { __PA_ASSET_ORIGIN?: string }).__PA_ASSET_ORIGIN ?? 'pokeauto-asset://game';

const SAFE_PATH = /^\/(?:assets|img)\/[A-Za-z0-9_\-./@]+\.(?:png|gif|webp|svg|jpe?g|json)(?:\?v=[\w.-]{1,40})?$/;

/**
 * Caminho no site a partir do `icon` do catálogo, igual ao jogo:
 * `/img/x.png` fica como está; `site/...` vai em `/assets/`; nome solto é item em `/assets/site/assets/items/`.
 */
export function gamePath(icon: string | null | undefined): string | null {
  if (!icon) return null;
  let rel = icon.trim();
  if (/^https:\/\/pokeidle\.io\//i.test(rel)) rel = rel.slice('https://pokeidle.io'.length);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(rel)) return null;
  if (rel.includes('..')) return null;
  const p = rel.startsWith('/') ? rel : rel.startsWith('site/') ? `/assets/${rel}` : `/assets/site/assets/items/${rel}`;
  return SAFE_PATH.test(p) ? p : null;
}

export const assetUrl = (icon: string | null | undefined): string | null => {
  const p = gamePath(icon);
  return p ? `${ASSET_ORIGIN}${p}` : null;
};

/** Ícone que o próprio jogo usa quando o item não tem imagem (a bolsa). */
export const GENERIC_ITEM_ICON = 'site/assets/ui/menu-bolsa.png';

/** SPRITE_BOLA do app.js: id da bola → imagem. */
export const BALL_ICONS: Record<number, string> = {
  1: 'site/assets/ui/ball-poke.png',
  2: 'site/assets/ui/ball-great.png',
  3: '/img/ball-super.png',
  4: 'site/assets/ui/ball-ultra.png',
  5: '/img/ball-beast.png',
};
export const ballIcon = (id: number): string => assetUrl(BALL_ICONS[id] ?? BALL_ICONS[1])!;

export const CURRENCY_ICONS = {
  gold: 'site/assets/ui/moeda-ouro.png',
  diamond: '/img/moeda-diamante.png',
  gem: '/img/moeda-gema.png',
} as const;
export const currencyIcon = (c: keyof typeof CURRENCY_ICONS): string => assetUrl(CURRENCY_ICONS[c])!;

/** Ícones de categoria do jogo (filtros da bolsa e do mercado). */
export const CATEGORY_ICONS = {
  casa: '/img/itens/cat-casa.png',
  bicicleta: '/img/itens/cat-bicicleta.png',
  fragmento: '/img/itens/cat-fragmento.png',
  bossToken: '/img/itens/boss-token.png',
  ticket: '/img/itens/cat-ticket.png',
  ovo: '/img/itens/mystery-egg.png',
  shinyStone: '/img/itens/shiny-stone.png',
  pocao: '/img/itens/golden-potion.png',
} as const;

/** ICONES_ITEM_FIXOS do app.js: ids que o jogo desenha com arte própria. */
const FIXED_ITEM_ICONS: Record<string, string> = {
  30: 'site/assets/items/dark_gem.png',
  63: 'site/assets/items/goggles.png',
  47: 'site/assets/items/farfetchd_stick.png',
  5041: 'site/assets/items/farfetchd_stick.png',
  70070: '/img/itens/golden-potion.png',
  70000: '/img/itens/boss-token.png',
};

/** Palpite pelo nome para drops que chegam só com o texto (alerta de drop raro). */
export function guessIconByName(name: string): string | null {
  const n = name.toLowerCase();
  if (n.includes('boss token')) return CATEGORY_ICONS.bossToken;
  if (n.includes('shiny stone')) return CATEGORY_ICONS.shinyStone;
  if (n.includes('bike') || n.includes('bicicleta')) return CATEGORY_ICONS.bicicleta;
  if (n.includes('house') || n.includes('casa')) return CATEGORY_ICONS.casa;
  if (n.includes('frag')) return CATEGORY_ICONS.fragmento;
  if (n.includes('ticket')) return CATEGORY_ICONS.ticket;
  if (n.includes('egg') || n.includes('ovo')) return CATEGORY_ICONS.ovo;
  return null;
}

// ---------- catálogos do jogo (carregados uma vez por sessão) ----------

export interface AtlasInfo { url: string; cell: number; cols: number; rows: number; slots: Record<string, [number, number]> }

export interface GameData {
  /** nome do item em minúsculas → caminho do ícone */
  itemIconByName: Map<string, string>;
  /** id do item → caminho do ícone */
  itemIconById: Map<string, string>;
  /** nome da espécie em minúsculas → looktype */
  looktypeByName: Map<string, number>;
  /** nome da espécie em minúsculas e pokeId → tipos do jogo ("FIRE", "FLYING") */
  typesByName: Map<string, string[]>;
  typesById: Map<number, string[]>;
  atlas: AtlasInfo | null;
}

const EMPTY: GameData = { itemIconByName: new Map(), itemIconById: new Map(), looktypeByName: new Map(), typesByName: new Map(), typesById: new Map(), atlas: null };

type Json = Record<string, unknown>;
const getJson = (p: string): Promise<Json | null> =>
  fetch(`${ASSET_ORIGIN}${p}`).then((r) => (r.ok ? (r.json() as Promise<Json>) : null)).catch(() => null);

const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : []);

/** Tipos do jogo (chave em inglês, como em creatures.json) → nome em português. Ícone: /img/tipos/{chave}.svg. */
export const TYPE_PT: Record<string, string> = {
  NORMAL: 'Normal', FIRE: 'Fogo', WATER: 'Água', GRASS: 'Planta', ELECTRIC: 'Elétrico', ICE: 'Gelo', FIGHTING: 'Lutador',
  POISON: 'Veneno', GROUND: 'Terra', FLYING: 'Voador', PSYCHIC: 'Psíquico', BUG: 'Inseto', ROCK: 'Pedra', GHOST: 'Fantasma',
  DRAGON: 'Dragão', DARK: 'Sombrio', STEEL: 'Aço', FAIRY: 'Fada',
};
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const TYPE_BY_PT = new Map<string, string>([
  ...Object.entries(TYPE_PT).map(([en, pt]) => [fold(pt), en] as [string, string]),
  ...Object.keys(TYPE_PT).map((en) => [en.toLowerCase(), en] as [string, string]),
  ['eletrico', 'ELECTRIC'], ['luta', 'FIGHTING'], ['metal', 'STEEL'], ['noturno', 'DARK'], ['grama', 'GRASS'], ['psiquico', 'PSYCHIC'],
]);

/** "Fogo/Voador" (ou "FIRE", "fire") → ["FIRE", "FLYING"]; o que não reconhecer fica de fora. */
export function parseTypes(text: string | null | undefined): string[] {
  if (!text) return [];
  return text.split(/[\/,·|]+/).map((t) => TYPE_BY_PT.get(fold(t))).filter((t): t is string => !!t);
}

export const typeIcon = (en: string): string | null => assetUrl(`/img/tipos/${en.toLowerCase()}.svg`);

/** Tipos da espécie pelo pokeId ou nome, pelo catálogo do jogo. */
export function speciesTypes(d: GameData, q: { id?: number | null; name?: string | null }): string[] {
  return (q.id != null ? d.typesById.get(q.id) : undefined) ?? (q.name ? d.typesByName.get(q.name.trim().toLowerCase().replace(/^shiny\s+/, '')) : undefined) ?? [];
}

/** Monta os mapas a partir dos JSON do jogo; separado para teste. */
export function buildGameData(src: { items?: Json | null; itemIcons?: Json | null; creatures?: (Json | null)[]; spriteLab?: Json | null; atlas?: Json | null }): GameData {
  const itemIconById = new Map<string, string>();
  for (const [id, rel] of Object.entries(src.itemIcons ?? {})) if (typeof rel === 'string') itemIconById.set(id, rel);
  const itemIconByName = new Map<string, string>();
  for (const it of arr(src.items?.items)) {
    const id = String(it.id);
    if (typeof it.icon === 'string' && !itemIconById.has(id)) itemIconById.set(id, it.icon);
    const icon = itemIconById.get(id);
    if (typeof it.name === 'string' && icon) itemIconByName.set(it.name.toLowerCase(), icon);
  }
  for (const [id, rel] of Object.entries(FIXED_ITEM_ICONS)) itemIconById.set(id, rel);

  const labLook = new Map<number, number>();
  for (const p of arr(src.spriteLab?.patches)) if (typeof p.pokeId === 'number' && typeof p.looktype === 'number') labLook.set(p.pokeId, p.looktype);
  const looktypeByName = new Map<string, number>();
  const typesByName = new Map<string, string[]>();
  const typesById = new Map<number, string[]>();
  for (const list of src.creatures ?? []) {
    for (const c of arr(list?.creatures)) {
      if (typeof c.name !== 'string' || typeof c.pokeId !== 'number') continue;
      const types = [c.type1, c.type2].filter((t): t is string => typeof t === 'string' && t in TYPE_PT);
      if (types.length) {
        if (!typesById.has(c.pokeId)) typesById.set(c.pokeId, types);
        if (!typesByName.has(c.name.toLowerCase())) typesByName.set(c.name.toLowerCase(), types);
      }
      const lt = labLook.get(c.pokeId) ?? (typeof c.looktype === 'number' ? c.looktype : 0);
      const key = c.name.toLowerCase();
      if (lt > 1 && !looktypeByName.has(key)) looktypeByName.set(key, lt);
    }
  }

  let atlas: AtlasInfo | null = null;
  const a = src.atlas;
  if (a && a.slots && typeof a.slots === 'object') {
    const image = typeof a.image === 'string' && a.image.startsWith('/assets/site/assets/maps/marker-atlas.') ? a.image : '/assets/site/assets/maps/marker-atlas.png';
    const url = assetUrl(image);
    const cols = Number(a.cols) || 16;
    const slots = a.slots as Record<string, [number, number]>;
    if (url) atlas = { url, cell: Number(a.cell) || 64, cols, rows: Number(a.rows) || Math.max(1, Math.ceil(Object.keys(slots).length / cols)), slots };
  }
  return { itemIconByName, itemIconById, looktypeByName, typesByName, typesById, atlas };
}

let data: GameData = EMPTY;
let started = false;
const listeners = new Set<() => void>();

export function loadGameData(): void {
  if (started) return;
  started = true;
  void Promise.all([
    getJson('/assets/items.json'),
    getJson('/assets/items-icons.json'),
    getJson('/assets/creatures.json'),
    getJson('/assets/creatures-novos.json'),
    getJson('/assets/creatures-sprites-lab.json'),
    getJson('/assets/site/assets/maps/marker-atlas.json'),
  ]).then(([items, itemIcons, c1, c2, spriteLab, atlas]) => {
    data = buildGameData({ items, itemIcons, creatures: [c1, c2], spriteLab, atlas });
    for (const l of listeners) l();
    // Sem nada (site fora e cache vazio): tenta de novo daqui a 10 min.
    if (!data.atlas && data.itemIconById.size === 0) window.setTimeout(() => { started = false; }, 600_000);
  });
}

/** Catálogo do jogo para ícones; começa vazio e se preenche quando os JSON chegam. */
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const current = () => data;

export function useGameData(): GameData {
  loadGameData();
  return useSyncExternalStore(subscribe, current);
}

/** Ícone do item pelo que houver: caminho do catálogo, id ou nome. */
export function itemIcon(d: GameData, q: { icon?: string | null; id?: string | number | null; name?: string | null }): string | null {
  const byId = q.id != null ? d.itemIconById.get(String(q.id)) : undefined;
  const byName = q.name ? d.itemIconByName.get(q.name.trim().toLowerCase()) : undefined;
  // The item list uses a short markitems path. The icon index holds the working asset URL.
  if (q.icon?.startsWith('/assets/markitems/') && byId) return assetUrl(byId);
  return assetUrl(q.icon || byId || byName || (q.name ? guessIconByName(q.name) : null));
}

export interface SpriteCell { url: string; x: number; y: number; cols: number; rows: number }

/** Célula do Pokémon no atlas do jogo (o mesmo do mapa e das listas). O atlas só tem a arte comum, então shiny usa a mesma. */
export function pokemonSprite(d: GameData, nameOrLooktype: string | number): SpriteCell | null {
  if (!d.atlas) return null;
  let lt: number | undefined;
  if (typeof nameOrLooktype === 'number') lt = nameOrLooktype;
  else {
    const key = nameOrLooktype.trim().toLowerCase().replace(/^shiny\s+/, '');
    lt = d.looktypeByName.get(key);
  }
  const slot = lt != null ? d.atlas.slots[String(lt)] : undefined;
  return slot ? { url: d.atlas.url, x: slot[0], y: slot[1], cols: d.atlas.cols, rows: d.atlas.rows } : null;
}

/** Ícones mini dos boosts da loja do jogo (ARQ_ICONE_LOJA → /img/loja/mini-*.png), por tipo de bônus. */
export const BOOST_ICONS: Record<string, string> = {
  xp: '/img/loja/mini-xp-treinador.png',
  pokexp: '/img/loja/mini-xp-pokemon.png',
  captura: '/img/loja/mini-captura.png',
  shiny: '/img/loja/mini-shiny.png',
  loot: '/img/loja/mini-loot.png',
  vip: '/img/loja/mini-vip.png',
};
/** Ícone do bônus pelo tipo (ou pelo nome, para títulos como "Bônus +15% Loot"). */
export function boostIcon(typeOrTitle: string | null | undefined): string | null {
  if (!typeOrTitle) return null;
  const t = typeOrTitle.toLowerCase();
  const key = BOOST_ICONS[t] ? t : t.includes('shiny') ? 'shiny' : t.includes('captur') ? 'captura' : t.includes('loot') ? 'loot' : t.includes('vip') ? 'vip' : t.includes('xp') ? 'xp' : null;
  return key ? assetUrl(BOOST_ICONS[key]) : null;
}
