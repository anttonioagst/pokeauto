// Motor puro do Mercado Inteligente (sem Electron). Taxas confirmadas no REA
// (taxa-mercado.mjs): ouro 15%; gemas 15% p/ item; gemas p/ pokémon marginal 13%/10%/7,5%.

export type Currency = 'gold' | 'orb';
export type SaleKind = 'item' | 'pokemon';

export function marketTax(gross: number, currency: Currency, kind: SaleKind): number {
  if (!Number.isFinite(gross) || gross <= 0) return 0;
  if (currency === 'gold') return Math.floor(gross * 0.15);
  // Sum marginal fees in basis points before rounding up once per sale.
  if (kind === 'item') return Math.ceil(gross * 1500 / 10_000);
  const b1 = Math.min(gross, 500);
  const b2 = Math.max(0, Math.min(gross, 5000) - 500);
  const b3 = Math.max(0, gross - 5000);
  return Math.ceil((b1 * 1300 + b2 * 1000 + b3 * 750) / 10_000);
}

export function netProceeds(gross: number, currency: Currency, kind: SaleKind): number {
  if (!Number.isFinite(gross) || gross <= 0) return 0;
  return gross - marketTax(gross, currency, kind);
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export interface DropSaleInput {
  itemId: string;
  name: string;
  qty: number;
  npcPrice: number;
  /** Preços por unidade dos anúncios abertos (`market.item`). Só viram referência quando não há venda registrada. */
  marketPrices: number[];
  currency: Currency;
  discountPct: number;
  minProfitPct: number;
  minSamples: number;
  category?: string;
  blockedCategories?: string[];
  /** Preços por unidade de vendas confirmadas dos últimos 7 dias (`market.historicoGlobal`). */
  soldPrices?: number[];
  /** Média vendida nos últimos dias (`market.medias`). */
  referencePrice?: number | null;
  /** Unidades vendidas por trás da média (`market.medias`.unidades); ausente = desconhecido. */
  referenceUnits?: number | null;
  /** Backtest do preço deste item: com amostra confiável e acerto baixo, o preço não é previsível. */
  backtest?: { accuracyPct: number | null; evaluated: number; reliable: boolean } | null;
  /** Texto curto da liquidez (ex.: "12 vendas/dia"), só para o motivo. */
  liquidityNote?: string | null;
  /** Preço mínimo por unidade aceito pelo mercado (`welcome.mercado.precoMinGold`). */
  minUnitPrice?: number | null;
}

export type PriceSource = 'sales' | 'average' | 'asks';

export interface DropSaleDecision {
  action: 'sell' | 'npc' | 'hold';
  itemId: string;
  name: string;
  qty: number;
  reason: string;
  /** Preço de referência usado (mediana das vendas, média vendida ou mediana dos anúncios). */
  medianPrice?: number | null;
  source?: PriceSource;
  unitPrice?: number;
  netUnitPrice?: number;
}

/** Abaixo disso o backtest diz que o preço do item não se repete o suficiente para anunciar sozinho. */
export const MIN_BACKTEST_ACCURACY = 50;

/**
 * Referência de preço, da mais confiável para a menos: vendas confirmadas (mediana), média vendida do jogo,
 * e só sem nenhuma venda registrada a mediana dos anúncios abertos (que costuma estar acima do que vende).
 */
export function priceReference(i: Pick<DropSaleInput, 'marketPrices' | 'soldPrices' | 'referencePrice' | 'referenceUnits' | 'minSamples'>): { value: number; source: PriceSource; n: number } | null {
  const sold = (i.soldPrices ?? []).filter((x) => Number.isFinite(x) && x > 0);
  const soldMedian = median(sold);
  if (sold.length >= i.minSamples && soldMedian !== null) return { value: soldMedian, source: 'sales', n: sold.length };
  const ref = i.referencePrice;
  const units = i.referenceUnits;
  if (typeof ref === 'number' && ref > 0 && (units == null || units >= i.minSamples)) return { value: ref, source: 'average', n: units ?? 0 };
  const asks = i.marketPrices.filter((x) => Number.isFinite(x) && x > 0);
  const asksMedian = median(asks);
  if (asks.length >= i.minSamples && asksMedian !== null) return { value: asksMedian, source: 'asks', n: asks.length };
  return null;
}

const SOURCE_LABEL: Record<PriceSource, string> = { sales: 'mediana de', average: 'média vendida do jogo', asks: 'sem venda registrada; mediana de' };

export function evaluateDropSale(i: DropSaleInput): DropSaleDecision {
  const base = { itemId: i.itemId, name: i.name, qty: i.qty };
  const ref = priceReference(i);
  if (!(i.qty > 0) || !ref) {
    const sold = (i.soldPrices ?? []).filter((x) => x > 0).length;
    const asks = i.marketPrices.filter((x) => Number.isFinite(x) && x > 0).length;
    return { ...base, action: 'hold', medianPrice: null, reason: `amostra insuficiente (${sold} vendas, ${asks} anúncios; mínimo ${i.minSamples})` };
  }
  const medianPrice = ref.value;
  const src = ref.source === 'average' ? `${SOURCE_LABEL.average} ${Math.round(medianPrice)}${ref.n ? ` (${ref.n} un.)` : ''}`
    : `${SOURCE_LABEL[ref.source]} ${ref.n} ${ref.source === 'sales' ? 'vendas' : 'anúncios'} ${Math.round(medianPrice)}`;
  // The runtime note already says whether the week is fully covered (tier) or still warming (lower bound).
  const extra = i.liquidityNote ? `; ${i.liquidityNote}` : '';
  if (i.category && i.blockedCategories?.includes(i.category)) {
    return { ...base, action: 'hold', medianPrice, source: ref.source, reason: `categoria protegida (${i.category})` };
  }
  const bt = i.backtest;
  if (bt?.reliable && bt.accuracyPct !== null && bt.accuracyPct < MIN_BACKTEST_ACCURACY) {
    return { ...base, action: 'hold', medianPrice, source: ref.source, reason: `preço instável: a mediana acertou só ${Math.round(bt.accuracyPct)}% de ${bt.evaluated} vendas recentes${extra}` };
  }
  const unitPrice = Math.max(1, Math.floor(medianPrice * (1 - i.discountPct / 100)));
  const netUnitPrice = netProceeds(unitPrice, i.currency, 'item');
  const minTarget = i.npcPrice * (1 + i.minProfitPct / 100);
  if (netUnitPrice < 1 || (i.npcPrice > 0 && (netUnitPrice <= i.npcPrice || netUnitPrice < minTarget))) {
    return { ...base, action: 'npc', medianPrice, source: ref.source, unitPrice, netUnitPrice, reason: `líquido ${netUnitPrice} não supera NPC ${i.npcPrice} + ${i.minProfitPct}%` };
  }
  if (typeof i.minUnitPrice === 'number' && i.minUnitPrice > 0 && unitPrice < i.minUnitPrice) {
    return { ...base, action: 'npc', medianPrice, source: ref.source, unitPrice, netUnitPrice, reason: `preço ${unitPrice} abaixo do mínimo do mercado (${i.minUnitPrice})` };
  }
  const acc = bt && bt.accuracyPct !== null && bt.evaluated > 0 ? `; backtest ${Math.round(bt.accuracyPct)}% em ${bt.evaluated}` : '';
  return { ...base, action: 'sell', medianPrice, source: ref.source, unitPrice, netUnitPrice, reason: `${src}, -${i.discountPct}% → ${unitPrice} (líquido ${netUnitPrice})${extra}${acc}` };
}

export interface SupplyInput {
  id: string;
  name: string;
  kind: string;
  current: number;
  min: number;
  buyQty: number;
  unitCost: number;
}

export interface RestockInput {
  gold: number;
  supplies: SupplyInput[];
  minGoldReserve: number;
  maxSpendPerRun: number;
  recentHourlyGoldIncome?: number;
  maxSpendRatioOfIncome?: number;
}

export interface RestockPlan {
  orders: { id: string; name: string; kind: string; qty: number; cost: number }[];
  totalCost: number;
  skipped: { id: string; name: string; reason: string }[];
}

export function planSupplyRestock(i: RestockInput): RestockPlan {
  const orders: RestockPlan['orders'] = [];
  const skipped: RestockPlan['skipped'] = [];
  let total = 0;
  const gold = Number.isFinite(i.gold) ? i.gold : 0;
  const reserve = Number.isFinite(i.minGoldReserve) ? Math.max(0, i.minGoldReserve) : 0;
  const maxSpend = Number.isFinite(i.maxSpendPerRun) ? Math.max(0, i.maxSpendPerRun) : 0;
  const incomeCap = (i.recentHourlyGoldIncome ?? 0) > 0 && (i.maxSpendRatioOfIncome ?? 0) > 0
    ? i.recentHourlyGoldIncome! * i.maxSpendRatioOfIncome! : Infinity;
  for (const s of i.supplies) {
    if (!(s.current < s.min)) continue;
    if (!Number.isFinite(s.buyQty) || s.buyQty <= 0) { skipped.push({ id: s.id, name: s.name, reason: 'quantidade de compra inválida' }); continue; }
    if (!Number.isFinite(s.unitCost) || s.unitCost < 0) { skipped.push({ id: s.id, name: s.name, reason: 'custo unitário inválido' }); continue; }
    const free = Math.min(gold - reserve - total, maxSpend - total, incomeCap - total);
    let qty = Math.floor(s.buyQty);
    if (s.unitCost > 0) qty = Math.min(qty, Math.floor(free / s.unitCost));
    else if (free < 0) qty = 0;
    if (qty < 1) {
      const why = gold - reserve - total < (s.unitCost || 1) ? 'reserva mínima de ouro'
        : maxSpend - total < (s.unitCost || 1) ? 'teto por rodada'
        : 'gasto acima da renda recente (anti-prejuízo)';
      skipped.push({ id: s.id, name: s.name, reason: why });
      continue;
    }
    const cost = qty * s.unitCost;
    orders.push({ id: s.id, name: s.name, kind: s.kind, qty, cost });
    total += cost;
  }
  return { orders, totalCost: total, skipped };
}

// ---------------------------------------------------------------- leitura do mercado do jogo
// Formatos confirmados no cliente oficial (pokeidle.io/app.js v1.540.10, receberMercado):
// - pedido  {t:'market.item', itemId, moeda}  → resposta {t:'market', aba:'item', itemId, moeda, linhas:[{id, vendedor, qtd, preco, moeda}]}
//   (`preco` é por unidade: o cliente mostra "preço / unidade");
// - pedido  {t:'market.medias'}               → resposta {t:'market', aba:'medias', medias:{[itemId]:{gold?:{media, unidades}, orb?:{...}}}, dias}
// - inventário: estado.items = {[itemId]: qtd}; travados: estado.automation.itensPresos = {[itemId]: n};
// - catálogo: welcome.itensNossos = [{id, name, category, npcPrice}].

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Obj : null);
const fin = (v: unknown): number | null => { const x = Number(v); return Number.isFinite(x) ? x : null; };

export interface MarketAsk { id: number | null; seller: string; qty: number; unitPrice: number }
export interface MarketItemReply { itemId: string; currency: Currency; asks: MarketAsk[] }

export function parseMarketItemReply(msg: unknown): MarketItemReply | null {
  const m = obj(msg);
  if (!m || m.t !== 'market' || m.aba !== 'item') return null;
  const itemId = fin(m.itemId);
  if (itemId === null) return null;
  const currency: Currency = m.moeda === 'orb' ? 'orb' : 'gold';
  const asks: MarketAsk[] = [];
  for (const raw of Array.isArray(m.linhas) ? m.linhas : []) {
    const a = obj(raw);
    const price = fin(a?.preco);
    if (!a || price === null || price <= 0) continue;
    if (a.moeda !== undefined && (a.moeda === 'orb' ? 'orb' : 'gold') !== currency) continue;
    asks.push({ id: fin(a.id), seller: typeof a.vendedor === 'string' ? a.vendedor : '', qty: Math.max(1, Math.floor(fin(a.qtd) ?? 1)), unitPrice: price });
  }
  return { itemId: String(itemId), currency, asks };
}

export interface MarketAverages { at: number; days: number; items: Record<string, Partial<Record<Currency, { avg: number; units: number }>>> }

export function parseMarketMedias(msg: unknown, at: number): MarketAverages | null {
  const m = obj(msg);
  if (!m || m.t !== 'market' || m.aba !== 'medias') return null;
  const items: MarketAverages['items'] = {};
  for (const [id, raw] of Object.entries(obj(m.medias) ?? {})) {
    const row = obj(raw);
    if (!row) continue;
    const out: Partial<Record<Currency, { avg: number; units: number }>> = {};
    for (const c of ['gold', 'orb'] as const) {
      const x = obj(row[c]);
      const avg = fin(x?.media);
      if (x && avg !== null && avg > 0) out[c] = { avg, units: Math.max(0, Math.floor(fin(x.unidades) ?? 0)) };
    }
    if (out.gold || out.orb) items[id] = out;
  }
  return { at, days: fin(m.dias) ?? 7, items };
}

/** Preços por unidade dos anúncios abertos, sem os seus. Cada anúncio conta uma vez (não pondera por qtd). */
export function askSamples(reply: MarketItemReply, ownNick?: string | null): number[] {
  const me = (ownNick ?? '').toLowerCase();
  return reply.asks.filter((a) => !me || a.seller.toLowerCase() !== me).map((a) => a.unitPrice);
}

export interface CatalogItem { id: string; name: string; category: string; npcPrice: number }

export function parseItemCatalog(itensNossos: unknown): CatalogItem[] {
  const out: CatalogItem[] = [];
  for (const raw of Array.isArray(itensNossos) ? itensNossos : []) {
    const it = obj(raw);
    const id = fin(it?.id);
    if (!it || id === null) continue;
    out.push({
      id: String(id), name: typeof it.name === 'string' && it.name ? it.name : typeof it.nome === 'string' ? it.nome : `item ${id}`,
      category: typeof it.category === 'string' ? it.category : '', npcPrice: Math.max(0, fin(it.npcPrice) ?? 0),
    });
  }
  return out;
}

/** Categorias que são insumo de caça (nunca vender como drop). */
export const SUPPLY_CATEGORIES = new Set(['heal', 'revive', 'ball', 'pokeball', 'bola']);

export interface DropCandidate { itemId: string; name: string; qty: number; npcPrice: number; category: string }

/**
 * Drops que valem consultar no mercado: quantidade livre (sem os travados pela automação),
 * fora das categorias de insumo e das bloqueadas, ordenados pelo valor no NPC.
 */
export function pickMarketDrops(estado: Obj, catalog: CatalogItem[], opts: { limit: number; blockedCategories?: string[]; tradable?: Set<string>; reserves?: Record<string, number> }): DropCandidate[] {
  const items = obj(estado.items) ?? {};
  const locked = obj(obj(estado.automation)?.itensPresos) ?? {};
  const blocked = new Set(opts.blockedCategories ?? []);
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const out: DropCandidate[] = [];
  for (const [id, q] of Object.entries(items)) {
    const total = Math.floor(fin(q) ?? 0);
    const c = byId.get(id);
    const reserve = opts.reserves?.[id];
    const buildMaterial = c && /stone|pedra|evolu|mega|fragment|refino|tm disk|crystal|cristal/i.test(`${c.name} ${c.category}`);
    if (opts.reserves && buildMaterial && reserve === undefined) continue;
    const free = total - Math.max(reserve ?? 0, Math.max(0, Math.floor(fin(locked[id]) ?? 0)));
    if (!c || free < 1 || SUPPLY_CATEGORIES.has(c.category) || blocked.has(c.category)) continue;
    if (opts.tradable && !opts.tradable.has(id)) continue; // drop de Pokémon (Bug Wing etc.) não pode ser anunciado
    out.push({ itemId: id, name: c.name, qty: free, npcPrice: c.npcPrice, category: c.category });
  }
  out.sort((a, b) => b.npcPrice * b.qty - a.npcPrice * a.qty || b.qty - a.qty);
  return out.slice(0, Math.max(0, opts.limit));
}

/** Insumos (poção/revive mais barata do catálogo) com o estoque atual, para planSupplyRestock. */
export function supplyInputs(estado: Obj, catalog: CatalogItem[], cfg: { minPotions: number; minRevives: number; qty: number }): SupplyInput[] {
  const items = obj(estado.items) ?? {};
  const out: SupplyInput[] = [];
  for (const [cat, min, label] of [['heal', cfg.minPotions, 'poções'], ['revive', cfg.minRevives, 'revives']] as const) {
    const all = catalog.filter((c) => c.category === cat && c.npcPrice > 0);
    if (!all.length) continue;
    const cheapest = [...all].sort((a, b) => a.npcPrice - b.npcPrice)[0];
    const current = all.reduce((s, c) => s + Math.max(0, Math.floor(fin(items[c.id]) ?? 0)), 0);
    out.push({ id: cheapest.id, name: `${cheapest.name} (${label})`, kind: 'item', current, min, buyQty: cfg.qty, unitCost: cheapest.npcPrice });
  }
  return out;
}

// ---------------------------------------------------------------- regras do mercado (wiki oficial 2026-12-11 + app.js)
// Só itens do catálogo do mercado (welcome.mercado.catalogo: pedras, peças de TM, Boss Token, tickets, fragmentos…);
// 1 anúncio por item; no máximo 20 abertos; 30 min (mercado.reanuncioMin) para re-anunciar ou mudar o preço; 2 min de retenção.

export interface MarketRules {
  tradable: Set<string> | null; relistMin: number; minGold: number | null; maxOpen: number;
  /** `mercado.taxaGoldPct` when the welcome sends a valid one (0–100); null = not sent. Read-only: marketTax keeps its rule. */
  goldFeePct?: number | null;
}

export const MAX_OPEN_LISTINGS = 20;

export function parseMarketRules(mercado: unknown): MarketRules {
  const m = obj(mercado);
  const ids = Array.isArray(m?.catalogo) ? (m!.catalogo as unknown[]).map((x) => fin(obj(x)?.id)).filter((x): x is number => x !== null) : null;
  // BEAST_BALL com categoria 'loot' é excluída pelo cliente (anunciavelNaTela); sem o id dela aqui, a categoria loot do catálogo de itens já cai em SUPPLY/negociável.
  return {
    tradable: ids && ids.length ? new Set(ids.map(String)) : null,
    relistMin: Math.max(1, fin(m?.reanuncioMin) ?? 30),
    minGold: fin(m?.precoMinGold),
    maxOpen: MAX_OPEN_LISTINGS,
    goldFeePct: (() => { const p = fin(m?.taxaGoldPct); return p !== null && p >= 0 && p < 100 ? p : null; })(),
  };
}

/** Anúncios que o PokeAuto publicou (itemId → quando). Vale para 1 por item, teto de abertos e retenção de re-anúncio. */
export function listingBlock(listed: Map<string, number>, itemId: string, now: number, rules: MarketRules): string | null {
  const at = listed.get(itemId);
  if (at !== undefined && now - at < rules.relistMin * 60_000) {
    return `já anunciado há ${Math.floor((now - at) / 60_000)} min (1 anúncio por item; re-anunciar/mudar preço só após ${rules.relistMin} min)`;
  }
  let open = 0;
  for (const [id, t] of listed) if (id !== itemId && now - t < 7 * 86_400_000) open++;
  if (open >= rules.maxOpen) return `limite de ${rules.maxOpen} anúncios abertos`;
  return null;
}
