// Catálogo base de itens do jogo. O cliente oficial (app.js v1.540.10, etapa 'carga.itens') monta estado.itens com
// /assets/items.json (poções, revives, loot...) e só depois sobrepõe welcome.itensNossos (itens novos, ex.: Golden
// Potion). A loja do NPC lista heal/revive com npcPrice > 0 desse catálogo juntado. Sem o items.json o PokeAuto só via
// a Golden Potion como poção à venda. Regras de /shared/venda-npc-item.mjs e /shared/alias-item.mjs.
import type { Catalogs, Dict } from './protocol';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

export const ITEMS_JSON_URL = 'https://pokeidle.io/assets/items.json';
const IDS_ITEM_DUPLICADO = new Set([59248]);
const ITENS_MORTOS = new Set(['strange pheromone', '10000 carat emerald', 'moon stone', 'crystal stone']);
const SUCATA_STONE = new Set(['rough gemstone']);

const morto = (i: Dict) => ITENS_MORTOS.has(String(i.name ?? '').toLowerCase().replace(/\./g, ''));
const pedraEvolucao = (i: Dict) => i.category === 'stone' && !SUCATA_STONE.has(String(i.name ?? '').toLowerCase());

/** items.json → lista normalizada como o cliente (sem duplicados/mortos; pedra de evolução sem preço de NPC). */
export function parseBaseItems(json: unknown): Dict[] {
  const list = isObj(json) && Array.isArray(json.items) ? json.items : Array.isArray(json) ? json : [];
  const out: Dict[] = [];
  for (const i of list) {
    if (!isObj(i) || typeof i.id !== 'number' || IDS_ITEM_DUPLICADO.has(i.id) || morto(i)) continue;
    out.push(pedraEvolucao(i) && i.npcPrice !== 0 ? { ...i, npcPrice: 0 } : i);
  }
  return out;
}

/** itensNossos do welcome sobre o catálogo base (mesmo id: vale o do welcome). */
export function mergeItemCatalog(base: Dict[], nossos: unknown): Dict[] {
  const byId = new Map<number, Dict>();
  for (const i of base) byId.set(Number(i.id), i);
  for (const i of Array.isArray(nossos) ? nossos : []) if (isObj(i) && typeof i.id === 'number') byId.set(i.id, i);
  return [...byId.values()];
}

/** Catálogos do welcome com itensNossos completado pelo items.json (memoizado por objeto de origem). */
export class ItemCatalog {
  private base: Dict[] = [];
  private memo = new WeakMap<Catalogs, Catalogs>();

  setBase(items: Dict[]): void {
    this.base = items;
    this.memo = new WeakMap();
  }

  get size(): number { return this.base.length; }

  complete(c: Catalogs): Catalogs {
    if (!this.base.length) return c;
    let m = this.memo.get(c);
    if (!m) {
      m = { ...c, itensNossos: mergeItemCatalog(this.base, (c as Dict).itensNossos) };
      this.memo.set(c, m);
    }
    return m;
  }
}

export const itemCatalog = new ItemCatalog();
