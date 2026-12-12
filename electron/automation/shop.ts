// Loja do NPC (gold): catálogo, estoque e escolha do item certo. Puro: sem Electron, testável em Node.
// Fonte: cliente oficial pokeidle.io app.js v1.540.10 (pintarMarket / palanqueCompra / maxCompraPorOuro / chanceDeCaptura)
// e os módulos públicos sessao-hunt.mjs e shared/captura-degrau.mjs.
// - Bolas: welcome.catalogoBolas [{id, nome, catchRate, priceGold, compravel}] → {t:'shop.buy', kind:'ball', id, qty}; estoque em estado.balls[id].
// - Poções e revives: welcome.itensNossos com category 'heal' | 'revive' e npcPrice > 0 → {t:'shop.buy', kind:'item', id, qty};
//   estoque em estado.items[id]. Cura: healPct (fração do HP) ou healAmount (HP fixo); revive: revivePct.
// - Uma compra leva no máximo 9999 unidades (maxCompraPorOuro). A loja do NPC não trava item por nível.
// - Boosts, VIP e skins (welcome.lojaProdutos) custam diamante (loja.comprar): fora do gold, desligados por padrão.
import type { Dict } from '../pokeidle/protocol';

export const SHOP_MAX_QTY = 9999;

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };

export type ShopCategory = 'ball' | 'heal' | 'revive';

export interface ShopEntry {
  kind: 'ball' | 'item';
  id: number;
  name: string;
  category: ShopCategory;
  /** Preço por unidade em gold. 0 = não vende por gold (Beast Ball). */
  price: number;
  buyable: boolean;
  catchRate?: number;
  healPct?: number;
  healAmount?: number;
  revivePct?: number;
}

/**
 * Cura premium: Golden Potion (70070), item de evento vendido no NPC a 2.500. Fica fora do reestoque comum:
 * só entra quando tem papel claro (supply-brain decidePotion) e o lote cabe no orçamento.
 */
export const PREMIUM_HEAL_IDS: ReadonlySet<number> = new Set([70070]);
export const isPremiumHeal = (e: { kind: 'ball' | 'item'; id: number }): boolean => e.kind === 'item' && PREMIUM_HEAL_IDS.has(e.id);

/** Chave estável de um suprimento (bola e item podem ter o mesmo id). */
export const supplyKey = (e: { kind: 'ball' | 'item'; id: number }): string => `${e.kind}:${e.id}`;

/** Catálogo da loja do NPC a partir do welcome (catalogoBolas + itensNossos). */
export function parseShop(catalogs: { catalogoBolas?: unknown; itensNossos?: unknown }): ShopEntry[] {
  const out: ShopEntry[] = [];
  for (const raw of Array.isArray(catalogs.catalogoBolas) ? catalogs.catalogoBolas : []) {
    if (!isObj(raw)) continue;
    const id = fin(raw.id);
    const cr = fin(raw.catchRate);
    if (id === null || cr === null) continue;
    const price = Math.max(0, fin(raw.priceGold) ?? 0);
    out.push({
      kind: 'ball', id, name: typeof raw.nome === 'string' && raw.nome ? raw.nome : `Ball #${id}`, category: 'ball',
      price, buyable: raw.compravel === true && price > 0, catchRate: cr,
    });
  }
  for (const raw of Array.isArray(catalogs.itensNossos) ? catalogs.itensNossos : []) {
    if (!isObj(raw)) continue;
    const id = fin(raw.id);
    const cat = raw.category;
    if (id === null || (cat !== 'heal' && cat !== 'revive')) continue;
    const price = Math.max(0, fin(raw.npcPrice) ?? 0);
    const e: ShopEntry = {
      kind: 'item', id, name: typeof raw.name === 'string' && raw.name ? raw.name : typeof raw.nome === 'string' ? raw.nome : `item ${id}`,
      category: cat, price, buyable: price > 0,
    };
    if (cat === 'heal') {
      const pct = fin(raw.healPct);
      const amt = fin(raw.healAmount);
      if (pct !== null && pct > 0) e.healPct = pct;
      if (amt !== null && amt > 0) e.healAmount = amt;
    } else {
      const pct = fin(raw.revivePct);
      if (pct !== null && pct > 0) e.revivePct = pct;
    }
    out.push(e);
  }
  return out;
}

/** Quantas unidades a conta tem (estado.balls / estado.items). */
export function stockOf(estado: Dict, e: { kind: 'ball' | 'item'; id: number }): number {
  const bag = isObj(e.kind === 'ball' ? estado.balls : estado.items) ? (e.kind === 'ball' ? estado.balls : estado.items) as Dict : {};
  return Math.max(0, Math.floor(fin(bag[e.id]) ?? 0));
}

/** VIP ativo (estado.loja.vip; vipAte, quando vier, precisa estar no futuro). */
export function vipStatus(estado: Dict, now: number): { vip: boolean; until: number | null } {
  const l = isObj(estado.loja) ? estado.loja : {};
  const until = fin(l.vipAte);
  const vip = l.vip === true && (until === null || until <= 0 || until > now);
  return { vip, until: until && until > 0 ? until : null };
}

/** Time em campo (pokémons com slot): quantos e o HP máximo médio. */
export function teamStats(estado: Dict): { count: number; avgMaxHp: number | null } {
  const pks = isObj(estado.pokemons) ? Object.values(estado.pokemons) : Array.isArray(estado.pokemons) ? estado.pokemons : [];
  const hps: number[] = [];
  for (const p of pks) {
    if (!isObj(p) || p.slot === null || p.slot === undefined) continue;
    const hp = fin(p.maxHp);
    if (hp !== null && hp > 0) hps.push(hp);
  }
  return { count: hps.length, avgMaxHp: hps.length ? hps.reduce((a, b) => a + b, 0) / hps.length : null };
}

export interface Choice { entry: ShopEntry; reason: string }

/** Cura efetiva de uma poção num pokémon com `maxHp` (healAmount não passa do HP cheio). */
export function effectiveHeal(e: ShopEntry, maxHp: number): number {
  if (e.healPct) return e.healPct * maxHp;
  if (e.healAmount) return Math.min(e.healAmount, maxHp);
  return 0;
}

/**
 * Uma poção "dá conta" se cura pelo menos isso do HP máximo por uso. 15%: o auto do jogo usa poção
 * várias vezes por luta, então uma poção pequena e barata rende mais gold por HP do que uma grande
 * (com 30%, um time de nível 10 caiu na Golden Potion a 2.500 cada).
 */
export const ADEQUATE_HEAL = 0.15;

/**
 * Poção certa para o time: entre as que curam ≥ 30% do HP médio, a de menor custo por HP curado;
 * se nenhuma chega lá, a que mais cura. Sem HP conhecido, a mais barata.
 */
export function choosePotion(shop: ShopEntry[], estado: Dict): Choice | null {
  const all = shop.filter((e) => e.category === 'heal' && e.buyable && (e.healPct || e.healAmount));
  const regular = all.filter((e) => !isPremiumHeal(e));
  const heals = regular.length ? regular : all;
  if (!heals.length) return null;
  const { avgMaxHp } = teamStats(estado);
  if (!avgMaxHp) {
    const cheapest = [...heals].sort((a, b) => a.price - b.price)[0];
    return { entry: cheapest, reason: 'HP do time desconhecido: a poção mais barata' };
  }
  const scored = heals.map((e) => {
    const heal = effectiveHeal(e, avgMaxHp);
    return { e, heal, perHp: e.price / Math.max(1, heal) };
  });
  const ok = scored.filter((s) => s.heal >= ADEQUATE_HEAL * avgMaxHp);
  if (ok.length) {
    ok.sort((a, b) => a.perHp - b.perHp || b.heal - a.heal);
    const best = ok[0];
    return { entry: best.e, reason: `cura ${Math.round((best.heal / avgMaxHp) * 100)}% do HP médio do time (${Math.round(avgMaxHp)}) pelo menor custo por HP` };
  }
  scored.sort((a, b) => b.heal - a.heal || a.e.price - b.e.price);
  return { entry: scored[0].e, reason: `nenhuma poção cura ${Math.round(ADEQUATE_HEAL * 100)}% do HP médio (${Math.round(avgMaxHp)}): a que mais cura` };
}

/** Revive: menor custo por % de HP devolvido (sem % conhecida, o mais barato). */
export function chooseRevive(shop: ShopEntry[]): Choice | null {
  const revs = shop.filter((e) => e.category === 'revive' && e.buyable);
  if (!revs.length) return null;
  const sorted = [...revs].sort((a, b) => a.price / (a.revivePct ?? 0.5) - b.price / (b.revivePct ?? 0.5) || (b.revivePct ?? 0) - (a.revivePct ?? 0));
  const e = sorted[0];
  return { entry: e, reason: e.revivePct ? `menor custo por % revivida (${Math.round(e.revivePct * 100)}%)` : 'o revive mais barato' };
}

// ---------------------------------------------------------------- captura (chanceDeCaptura + fatorDeCaptura)
export interface CaptureRules { base: number; piso: number; teto: number; raridadeDiv: number; precoSemPreco: number; porDegrau: Record<string, number> }
export const DEFAULT_CAPTURE: CaptureRules = {
  base: 0.0075, piso: 0.003, teto: 0.1, raridadeDiv: 17, precoSemPreco: 6.5e9, porDegrau: { 20: 2.8669, 40: 3.5745, 100: 4.4681 },
};

/** welcome.captura → regras (o que faltar fica com o padrão do cliente). */
export function parseCaptureRules(raw: unknown): CaptureRules {
  const c = isObj(raw) ? raw : {};
  const num = (v: unknown, d: number) => { const n = fin(v); return n !== null && n > 0 ? n : d; };
  const pd: Record<string, number> = { ...DEFAULT_CAPTURE.porDegrau };
  if (isObj(c.porDegrau)) for (const [k, v] of Object.entries(c.porDegrau)) { const n = fin(v); if (n && n > 0) pd[k] = n; }
  return {
    base: num(c.base, DEFAULT_CAPTURE.base), piso: num(c.piso, DEFAULT_CAPTURE.piso), teto: num(c.teto, DEFAULT_CAPTURE.teto),
    raridadeDiv: num(c.raridadeDiv, DEFAULT_CAPTURE.raridadeDiv), precoSemPreco: num(c.precoSemPreco, DEFAULT_CAPTURE.precoSemPreco), porDegrau: pd,
  };
}

/** Alvo de captura. Espécie de hunt usa o fator do degrau (tetoCaptura 20/40/100); fora de hunt, o preço no NPC. */
export interface CaptureTarget {
  name?: string;
  tetoCaptura?: number | null;
  /** A espécie aparece em hunt (vale o fator do degrau). Padrão true. */
  inHunt?: boolean;
  /** Lendário/mítico: não usa o degrau. */
  legendary?: boolean;
  priceNpc?: number | null;
  /** cheap = menor gold por captura (Pokédex, Top Catch); fast = maior chance por arremesso (shiny, alvo raro). */
  goal?: 'cheap' | 'fast';
}

export function captureFactor(t: CaptureTarget, r: CaptureRules = DEFAULT_CAPTURE): number {
  if (t.inHunt !== false && !t.legendary) {
    const f = r.porDegrau[String(t.tetoCaptura ?? 100)] ?? r.porDegrau['100'];
    return f > 0 ? f : DEFAULT_CAPTURE.porDegrau[100];
  }
  const preco = t.priceNpc && t.priceNpc > 0 ? t.priceNpc : r.precoSemPreco;
  const raridade = Math.log10(Math.max(100, preco)) - 1;
  return 1 + raridade ** 3 / r.raridadeDiv;
}

/** Chance por arremesso no corpo caído (hpFrac 0), igual ao cliente. */
export function captureChance(catchRate: number, t: CaptureTarget, r: CaptureRules = DEFAULT_CAPTURE): number {
  if (catchRate >= 255) return 1;
  return Math.max(r.piso, Math.min(r.teto, r.base * (catchRate / captureFactor(t, r)) * 1.4));
}

export interface BallChoice {
  ballId: number;
  name: string;
  chance: number;
  /** Gold esperado por captura (preço / chance); null para bola que não se compra. */
  costPerCapture: number | null;
  stock: number;
  /** Precisa comprar antes de usar. */
  needsBuy: boolean;
  reason: string;
}

/**
 * Bola para um alvo. `cheap`: menor gold por captura esperada (a chance cresce em linha com o catchRate, então a
 * Poke Ball costuma vencer). `fast`: maior chance por arremesso entre as que a conta tem ou pode comprar.
 */
export function chooseBall(shop: ShopEntry[], estado: Dict, t: CaptureTarget, r: CaptureRules = DEFAULT_CAPTURE): BallChoice | null {
  const balls = shop.filter((e) => e.category === 'ball' && e.catchRate && (e.buyable || stockOf(estado, e) > 0));
  if (!balls.length) return null;
  const rows = balls.map((e) => {
    const chance = captureChance(e.catchRate!, t, r);
    const stock = stockOf(estado, e);
    return { e, chance, stock, cpc: e.buyable ? e.price / chance : stock > 0 ? 0 : null };
  });
  const goal = t.goal ?? 'cheap';
  if (goal === 'fast') rows.sort((a, b) => b.chance - a.chance || (a.e.price - b.e.price));
  else rows.sort((a, b) => (a.cpc ?? Infinity) - (b.cpc ?? Infinity) || b.chance - a.chance);
  const w = rows[0];
  const pct = (w.chance * 100).toFixed(2).replace('.', ',');
  const who = t.name ? ` para ${t.name}` : '';
  const reason = goal === 'fast'
    ? `maior chance por arremesso${who} (${pct}%)`
    : w.e.buyable ? `menor gold por captura${who} (~${Math.round(w.cpc!).toLocaleString('pt-BR')} gold, ${pct}% por arremesso)`
      : `já está na mochila${who} (${pct}% por arremesso)`;
  return { ballId: w.e.id, name: w.e.name, chance: w.chance, costPerCapture: w.e.buyable ? w.cpc : null, stock: w.stock, needsBuy: w.stock < 1, reason };
}

/** Pedido de compra do jeito que o cliente manda. */
export const shopBuyMsg = (e: { kind: 'ball' | 'item'; id: number }, qty: number): Dict =>
  ({ t: 'shop.buy', kind: e.kind, id: e.id, qty: Math.max(1, Math.min(SHOP_MAX_QTY, Math.floor(qty))) });

/** Arremesso manual (sem VIP): bola no corpo caído do `slot` (app.js pintarCaidos). */
export const ballThrowMsg = (ballId: number, slot: number): Dict => ({ t: 'ball.throw', ballId, slot });
