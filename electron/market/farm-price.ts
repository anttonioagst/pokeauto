// F4 · PriceEvidence por ativo e moeda. Puro: recebe vendas já lidas, nunca pede nada ao jogo.
// F6 fornece as respostas (com seq/geração conferidos) e escolhe quando consultar. Nada aqui ativa consulta nova.
//
// Fontes, sem mistura:
//  - venda confirmada (market.historicoGlobal) → `median`, `quartiles`, `sales`, `samples`, `uncertainty`;
//  - média do jogo (market.medias)             → só `priceReferences().average` e nota; nunca vira `median`;
//  - oferta aberta (market.item)               → `ask`; nunca vira `median` nem prazo de venda;
//  - preço de NPC                              → só `priceReferences().npc`;
//  - custo (anúncio, evolução, Mega)           → `costs`, null = desconhecido (nunca zero).
//
// Critério de frescor proposto (conservador; FRESHNESS abaixo):
//  - n < MIN_REFS comparáveis na janela de 7 dias → sem valor (`short-sample`; `no-price` quando n = 0).
//  - venda comparável mais recente com mais de 72 h → valor marcado `stale-price` (parcial), sem faixa.
//  - semana não coberta pelas páginas lidas → `ambiguous-interval` (parcial); a contagem é piso, a faixa sai só com
//    n ≥ MIN_REFS e venda fresca.
//  - TTL da consulta (30 min) é outra coisa: consulta vencida só rebaixa a qualidade, não envelhece a venda.
// Qualidade alta exige n ≥ MIN_REFS_EXCEPTIONAL, semana inteira coberta, venda de até 24 h e consulta dentro do TTL.
import type {
  Currency, PriceEvidence, PriceEvidenceFn, PriceEvidenceInput, PriceFilters, Quality, Quartiles, ReadingStatus, GapCode, VerifiedMarketRules,
} from '../../shared/farm';
import { FARM_LIMITS } from '../../shared/farm';
import {
  type ComparableTarget, type Currency as SaleCurrency, MIN_REFS, MIN_REFS_EXCEPTIONAL, type Sale, type SaleDetail, COMPARABLE_STEPS,
  comparableWeight, findComparablesDetailed, weightedQuantile,
} from './evaluator';
import type { ConfirmedSale } from './liquidity';
import { median as simpleMedian } from './planner';
import { feeForSale, feeRuleLabel, listingUnitPrice, netForLot, rulePremises } from './farm-rules';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

export const FRESHNESS = {
  windowMs: WEEK,
  /** Venda comparável mais recente acima disso: preço antigo. */
  staleSaleMs: 72 * HOUR,
  /** Venda de até 24 h é condição para qualidade alta. */
  recentSaleMs: DAY,
  /** TTL da consulta (mesmo do PokemonPriceBook e do histórico de item no runtime). Não é idade da venda. */
  queryTtlMs: 30 * 60_000,
  minRefs: MIN_REFS,
  minRefsHigh: MIN_REFS_EXCEPTIONAL,
  /** Cobertura mínima da semana para qualidade média. */
  mediumCoverage: 0.5,
} as const;

export type Costs = PriceEvidence['costs'];
export const UNKNOWN_COSTS: Costs = Object.freeze({ listing: null, evolution: null, mega: null }) as Costs;

/** Média do jogo (market.medias) para um item numa moeda. */
export interface AverageRef { avg: number; units: number; days: number; at: number }
/** Ofertas abertas por unidade, já sem os anúncios da própria conta. */
export interface AskRef { prices: readonly number[]; at: number }

/** As cinco referências separadas. Nenhuma soma, nenhuma conversão. */
export interface PriceReferences {
  currency: Currency;
  confirmed: { value: number | null; n: number; kind: 'weighted' | 'simple' | null };
  average: { value: number; units: number; days: number; at: number; net: number | null } | null;
  ask: { value: number | null; n: number; at: number } | null;
  npc: number | null;
  costs: Costs;
}

const clampNotes = (notes: string[]): string[] => notes.filter(Boolean).slice(0, FARM_LIMITS.maxNotes)
  .map((n) => (n.length > FARM_LIMITS.maxReasonChars ? n.slice(0, FARM_LIMITS.maxReasonChars - 1) + '…' : n));

const costsOf = (c: Partial<Costs> | null | undefined): Costs => ({
  listing: c?.listing ?? null, evolution: c?.evolution ?? null, mega: c?.mega ?? null,
});

const validLot = (q: number | null | undefined): q is number => typeof q === 'number' && Number.isSafeInteger(q) && q >= 1;

/** Quartis sem peso (vendas de item) e mediana simples igual à do radar (média dos dois do meio). */
function simpleQuartiles(prices: number[]): Quartiles {
  const pairs = prices.map((v) => ({ v, w: 1 }));
  return { q1: weightedQuantile(pairs, 0.25), median: simpleMedian(prices), q3: weightedQuantile(pairs, 0.75) };
}

interface Judged { status: ReadingStatus; gap?: GapCode; quality: Quality | null; range: boolean; notes: string[] }

/** Aplica o critério de frescor. `coverage` null = intervalo desconhecido (tratado como incompleto). */
export function judgeFreshness(a: { n: number; lastSaleAt: number | null; coverage: number | null; queriedAt: number | null; now: number }): Judged {
  const notes: string[] = [];
  if (a.queriedAt === null) return { status: 'unavailable', gap: 'no-price', quality: null, range: false, notes: ['preço ainda não consultado'] };
  if (a.n === 0) return { status: 'unavailable', gap: 'no-price', quality: null, range: false, notes: ['nenhuma venda confirmada comparável em 7 dias'] };
  if (a.n < FRESHNESS.minRefs) return { status: 'unavailable', gap: 'short-sample', quality: null, range: false, notes: [`${a.n} venda(s) comparável(is): poucas para dar preço (mínimo ${FRESHNESS.minRefs})`] };
  const saleAge = a.lastSaleAt === null ? Infinity : a.now - a.lastSaleAt;
  const queryAge = a.now - a.queriedAt;
  const queryFresh = queryAge >= 0 && queryAge <= FRESHNESS.queryTtlMs;
  if (!queryFresh) notes.push(`consulta de ${Math.floor(queryAge / 60_000)} min atrás (TTL ${FRESHNESS.queryTtlMs / 60_000} min)`);
  if (saleAge > FRESHNESS.staleSaleMs) {
    notes.push(`última venda comparável há ${Math.floor(saleAge / HOUR)} h: preço antigo`);
    return { status: 'partial', gap: 'stale-price', quality: 'low', range: false, notes };
  }
  const complete = a.coverage !== null && a.coverage >= 1;
  let quality: Quality = a.n >= FRESHNESS.minRefsHigh && complete && saleAge <= FRESHNESS.recentSaleMs && queryFresh ? 'high'
    : a.coverage !== null && a.coverage >= FRESHNESS.mediumCoverage ? 'medium' : 'low';
  if (!queryFresh && quality === 'high') quality = 'medium';
  if (!complete) {
    notes.push(a.coverage === null ? 'intervalo coberto desconhecido: contagem é piso' : `semana ${Math.round(a.coverage * 100)}% coberta: contagem é piso`);
    return { status: 'partial', gap: 'ambiguous-interval', quality, range: true, notes };
  }
  return { status: 'measured', quality, range: true, notes };
}

/** Taxa e líquidos na moeda, com a mesma regra para unidade e lote; taxa uma vez por venda. */
function feeAndNet(value: number | null, currency: Currency, asset: PriceEvidence['asset'], rules: VerifiedMarketRules, lotQty: number | null | undefined, notes: string[]) {
  const label = feeRuleLabel(currency, asset.kind, rules);
  if (currency === 'diamonds') notes.push('Diamantes sem regra de mercado: sem taxa nem líquido (não converte)');
  const unit = value === null ? null : listingUnitPrice(value);
  const fee = label === null ? null : { rule: label, version: rules.version, amount: unit === null ? null : feeForSale(unit, currency, asset.kind, rules) };
  const netUnit = unit === null ? null : netForLot({ currency, unitPrice: unit, qty: 1, asset, rules });
  let lot: number | null = null;
  let qty: number | null = null;
  if (validLot(lotQty)) {
    qty = lotQty;
    lot = unit === null ? null : netForLot({ currency, unitPrice: unit, qty: lotQty, asset, rules });
  } else if (lotQty !== undefined && lotQty !== null) {
    notes.push('quantidade do lote inválida: só cenário por unidade');
  } else {
    notes.push('lote não informado: cenário por unidade');
  }
  if (label !== null) notes.push(...rulePremises(currency, rules));
  return { fee, net: { unit: netUnit, lotQty: qty, lot } };
}

function sampleList(rows: { price: number; at: number; qty: number }[]): PriceEvidence['samples'] {
  return [...rows].sort((a, b) => b.at - a.at).slice(0, FARM_LIMITS.maxPriceSamples).map((r) => ({ price: r.price, at: r.at, qty: r.qty }));
}

/** Vendas repetidas (mesmo ID) contam uma vez; sem ID não há dedupe exata: ficam todas e a nota avisa. */
function dedupeById<T>(rows: readonly T[], idOf: (r: T) => string | number | null | undefined): { rows: T[]; repeated: number; anonymous: number } {
  const seen = new Set<string>();
  const out: T[] = [];
  let repeated = 0;
  let anonymous = 0;
  for (const r of rows) {
    const id = idOf(r);
    if (id === null || id === undefined) { anonymous++; out.push(r); continue; }
    const k = String(id);
    if (seen.has(k)) { repeated++; continue; }
    seen.add(k);
    out.push(r);
  }
  return { rows: out, repeated, anonymous };
}

// ---------------------------------------------------------------- item

export interface ItemPriceArgs {
  itemId: number;
  currency: Currency;
  /** Vendas confirmadas do item (qualquer moeda; filtra aqui). */
  rows: readonly ConfirmedSale[];
  /** Intervalo coberto pelas páginas lidas (LiquidityRadar); null = desconhecido. */
  from: number | null;
  through: number | null;
  queriedAt: number | null;
  asks?: AskRef | null;
  rules: VerifiedMarketRules;
  now: number;
  lotQty?: number | null;
  costs?: Partial<Costs> | null;
}

/** Vendas de item: mediana simples por unidade (a do radar), rotulada 'simple'. Sem venda futura nem simultânea ao `now`. */
export function itemPriceEvidence(a: ItemPriceArgs): PriceEvidence {
  const notes: string[] = [];
  const inCurrency = a.rows.filter((s) => s.currency === a.currency && String(s.itemId) === String(a.itemId) && Number.isSafeInteger(s.qty) && s.qty > 0 &&
    Number.isFinite(s.totalPrice) && s.totalPrice > 0 && Number.isFinite(s.ts));
  const d = dedupeById(inCurrency.filter((s) => s.ts < a.now && s.ts > a.now - WEEK), (s) => s.id);
  if (d.repeated) notes.push(`${d.repeated} venda(s) repetida(s) ignorada(s)`);
  if (d.anonymous) notes.push(`${d.anonymous} venda(s) sem ID: dedupe não é exata`);
  const week = d.rows;
  const unit = week.map((s) => s.totalPrice / s.qty);
  const last = week.reduce<ConfirmedSale | null>((m, s) => (!m || s.ts > m.ts ? s : m), null);
  const coverage = a.from === null || a.through === null ? null
    : Math.max(0, Math.min(1, (Math.min(a.now, a.through) - Math.max(a.now - WEEK, a.from)) / WEEK));
  const j = judgeFreshness({ n: week.length, lastSaleAt: last?.ts ?? null, coverage, queriedAt: a.queriedAt, now: a.now });
  notes.unshift(...j.notes);
  const q = week.length >= FRESHNESS.minRefs ? simpleQuartiles(unit) : { q1: null, median: null, q3: null };
  const value = q.median;
  const asset = { kind: 'item' as const, id: a.itemId };
  const { fee, net } = feeAndNet(value, a.currency, asset, a.rules, a.lotQty, notes);
  const asks = (a.asks?.prices ?? []).filter((p) => Number.isFinite(p) && p > 0);
  if (!week.length && asks.length) notes.push('só anúncio: oferta não é venda nem prazo de venda');
  return {
    asset, currency: a.currency,
    sales: { n: week.length, windowDays: 7, coverage, lastSaleAt: last?.ts ?? null, lastPrice: last ? last.totalPrice / last.qty : null },
    filters: {},
    median: value, medianKind: value === null ? null : 'simple',
    quartiles: q,
    queriedAt: a.queriedAt,
    ask: a.asks ? { price: simpleMedian(asks), n: asks.length } : null,
    fee, costs: costsOf(a.costs), net,
    uncertainty: j.range && value !== null ? { low: q.q1, high: q.q3, quality: j.quality } : { low: null, high: null, quality: j.quality },
    ageMs: last ? a.now - last.ts : null,
    samples: sampleList(week.map((s) => ({ price: s.totalPrice / s.qty, at: s.ts, qty: s.qty }))),
    status: j.status, ...(j.gap ? { gap: j.gap } : {}),
    notes: clampNotes(notes),
  };
}

// ---------------------------------------------------------------- Pokémon

export interface PokemonPriceArgs {
  target: ComparableTarget;
  currency: Currency;
  /** Vendas reduzidas (reduceSale ou reduceSaleDetailed), de qualquer espécie/moeda; filtra aqui. */
  rows: readonly (Sale | SaleDetail)[];
  /** Quando a página foi lida (PokemonPriceBook.observedAt). */
  queriedAt: number | null;
  asks?: AskRef | null;
  rules: VerifiedMarketRules;
  now: number;
  lotQty?: number | null;
  costs?: Partial<Costs> | null;
}

const idOfSale = (s: Sale | SaleDetail) => ('id' in s ? s.id : undefined);

/** Pokémon: mediana ponderada (recência e semelhança, a mesma de estimateValue) com tolerâncias registradas. */
export function pokemonPriceEvidence(a: PokemonPriceArgs): PriceEvidence {
  const notes: string[] = [];
  const t = a.target;
  const asset = { kind: 'pokemon' as const, id: t.sp };
  const sameSpecies = a.rows.filter((s) => s.sp === t.sp && s.currency === a.currency && Number.isFinite(s.at) && s.at < a.now);
  const d = dedupeById(sameSpecies.filter((s) => s.at > a.now - WEEK), idOfSale);
  if (d.repeated) notes.push(`${d.repeated} venda(s) repetida(s) ignorada(s)`);
  const cur = a.currency === 'diamonds' ? null : a.currency as SaleCurrency;
  const search = cur === null ? null : findComparablesDetailed(t, cur, d.rows);
  const refs = search?.refs ?? [];
  if (search) {
    if (search.relaxed.length) notes.push(`tolerância aberta: ${search.relaxed.join(', ')} (degrau ${search.step + 1} de ${COMPARABLE_STEPS.length})`);
    if (t.grade == null) notes.push('nota do alvo desconhecida: sem filtro de nota');
    else if (search.missing.grade) notes.push(`${search.missing.grade} comparável(is) sem nota`);
    if (search.missing.ivs) notes.push(`${search.missing.ivs} comparável(is) sem IVs`);
    if (t.form == null) notes.push('forma do alvo não lida: sem filtro de forma');
    else {
      if (search.divergentForm) notes.push(`${search.divergentForm} venda(s) de outra forma excluída(s)`);
      if (search.missing.form) notes.push(`${search.missing.form} comparável(is) sem forma`);
    }
  }
  const last = refs.reduce<Sale | null>((m, s) => (!m || s.at > m.at ? s : m), null);
  // Cobertura: até onde a página lida alcança para trás na semana (a página de 30 linhas pode ser só um trecho dela).
  const oldest = sameSpecies.reduce((m, s) => Math.min(m, s.at), a.queriedAt ?? Infinity);
  const coverage = a.queriedAt === null ? null
    : Math.max(0, Math.min(1, (Math.min(a.now, a.queriedAt) - Math.max(a.now - WEEK, oldest)) / WEEK));
  const j = judgeFreshness({ n: refs.length, lastSaleAt: last?.at ?? null, coverage, queriedAt: a.queriedAt, now: a.now });
  notes.unshift(...j.notes);
  let q: Quartiles = { q1: null, median: null, q3: null };
  if (refs.length >= FRESHNESS.minRefs) {
    const pairs = refs.map((v) => ({ v: v.price, w: comparableWeight(v, t, a.now) }));
    q = { q1: weightedQuantile(pairs, 0.25), median: weightedQuantile(pairs, 0.5), q3: weightedQuantile(pairs, 0.75) };
  }
  const value = q.median;
  const { fee, net } = feeAndNet(value, a.currency, asset, a.rules, a.lotQty, notes);
  const asks = (a.asks?.prices ?? []).filter((p) => Number.isFinite(p) && p > 0);
  if (!refs.length && asks.length) notes.push('só anúncio: oferta não é venda nem prazo de venda');
  const filters: PriceFilters = {
    speciesId: t.sp, shiny: t.sh, potency: t.pot, tm: t.tm, form: t.form ?? null,
    levelBand: search ? { min: Math.max(1, Math.ceil(t.lv - search.tolerance.level)), max: Math.floor(t.lv + search.tolerance.level) } : null,
    gradeBand: search && search.tolerance.grade !== null && t.grade != null
      ? { min: Math.round((t.grade - search.tolerance.grade) * 100) / 100, max: Math.round((t.grade + search.tolerance.grade) * 100) / 100 } : null,
    relaxed: search?.relaxed ?? [],
  };
  return {
    asset, currency: a.currency,
    sales: { n: refs.length, windowDays: 7, coverage, lastSaleAt: last?.at ?? null, lastPrice: last?.price ?? null },
    filters,
    median: value, medianKind: value === null ? null : 'weighted',
    quartiles: q,
    queriedAt: a.queriedAt,
    ask: a.asks ? { price: simpleMedian(asks), n: asks.length } : null,
    fee, costs: costsOf(a.costs), net,
    uncertainty: j.range && value !== null ? { low: q.q1, high: q.q3, quality: j.quality } : { low: null, high: null, quality: j.quality },
    ageMs: last ? a.now - last.at : null,
    samples: sampleList(refs.map((s) => ({ price: s.price, at: s.at, qty: 1 }))),
    status: j.status, ...(j.gap ? { gap: j.gap } : {}),
    notes: clampNotes(notes),
  };
}

/** Alvo a partir dos filtros do contrato: nível e nota no centro das faixas pedidas; sem faixa de nível, nível 1. */
export function targetFromFilters(speciesId: number, f: PriceFilters): ComparableTarget {
  const mid = (b: { min: number; max: number } | null | undefined) => (b && Number.isFinite(b.min) && Number.isFinite(b.max) ? (b.min + b.max) / 2 : null);
  return {
    sp: f.speciesId ?? speciesId, sh: f.shiny === true, pot: Math.min(5, Math.max(1, f.potency ?? 1)), tm: f.tm === true,
    lv: Math.max(1, Math.round(mid(f.levelBand) ?? 1)), grade: mid(f.gradeBand), form: f.form ?? null,
  };
}

// ---------------------------------------------------------------- referências separadas

export function priceReferences(a: {
  evidence: PriceEvidence; average?: AverageRef | null; npc?: number | null; rules: VerifiedMarketRules; now: number; maxAverageAgeMs?: number;
}): PriceReferences {
  const e = a.evidence;
  const maxAge = a.maxAverageAgeMs ?? 6 * HOUR;
  const avg = a.average && a.average.avg > 0 && a.average.at <= a.now && a.now - a.average.at < maxAge ? a.average : null;
  return {
    currency: e.currency,
    confirmed: { value: e.median, n: e.sales.n, kind: e.medianKind },
    average: avg ? { value: avg.avg, units: avg.units, days: avg.days, at: avg.at, net: netForLot({ currency: e.currency, unitPrice: avg.avg, qty: 1, asset: e.asset, rules: a.rules }) } : null,
    ask: e.ask ? { value: e.ask.price, n: e.ask.n ?? 0, at: e.queriedAt ?? 0 } : null,
    npc: typeof a.npc === 'number' && Number.isFinite(a.npc) && a.npc >= 0 ? a.npc : null,
    costs: { ...e.costs },
  };
}

// ---------------------------------------------------------------- tempo até a venda

/** Venda com chave explícita do anúncio de origem. Nenhum leitor de produção fornece isso hoje. */
export interface LinkedSale { listingId: string | number | null | undefined; at: number }

/**
 * Tempo entre anunciar e vender, só com vínculo inequívoco: exatamente uma venda com a chave do anúncio.
 * Preço, quantidade ou proximidade nunca criam vínculo. Sem chave → null (`no-link`).
 */
export function saleDelayFromLink(listing: { id: string | number | null | undefined; listedAt: number }, sales: readonly LinkedSale[]): { ms: number | null; gap?: GapCode } {
  if (listing.id === null || listing.id === undefined) return { ms: null, gap: 'no-link' };
  const hits = sales.filter((s) => s.listingId !== null && s.listingId !== undefined && String(s.listingId) === String(listing.id));
  if (hits.length !== 1 || !Number.isFinite(hits[0].at) || hits[0].at < listing.listedAt) return { ms: null, gap: 'no-link' };
  return { ms: hits[0].at - listing.listedAt };
}

// ---------------------------------------------------------------- PriceEvidenceFn (contrato F1)

/** O que F6 entrega já lido e conferido. Tudo opcional: ausente = não lido. */
export interface PriceBook {
  item?(itemId: number, currency: Currency): { rows: readonly ConfirmedSale[]; from: number | null; through: number | null; queriedAt: number | null } | null;
  pokemon?(speciesId: number, currency: Currency): { rows: readonly (Sale | SaleDetail)[]; queriedAt: number | null } | null;
  asks?(asset: PriceEvidence['asset'], currency: Currency): AskRef | null;
  costs?(asset: PriceEvidence['asset'], currency: Currency): Partial<Costs> | null;
}

/** Fábrica da PriceEvidenceFn de F1 sobre um livro de respostas. Não consulta, não guarda, não muta o livro. */
export function makePriceEvidenceFn(book: PriceBook): PriceEvidenceFn {
  return (input: PriceEvidenceInput): PriceEvidence => {
    const { asset, currency, rules, now } = input;
    const asks = book.asks?.(asset, currency) ?? null;
    const costs = book.costs?.(asset, currency) ?? null;
    if (asset.kind === 'item') {
      const got = book.item?.(asset.id, currency) ?? null;
      return itemPriceEvidence({
        itemId: asset.id, currency, rows: got?.rows ?? [], from: got?.from ?? null, through: got?.through ?? null, queriedAt: got?.queriedAt ?? null,
        asks, rules, now, lotQty: input.lotQty, costs,
      });
    }
    const got = book.pokemon?.(asset.id, currency) ?? null;
    return pokemonPriceEvidence({
      target: targetFromFilters(asset.id, input.filters), currency, rows: got?.rows ?? [], queriedAt: got?.queriedAt ?? null,
      asks, rules, now, lotQty: input.lotQty, costs,
    });
  };
}

/** Lista limitada para o renderer: mesmo ativo em duas moedas fica em duas linhas, nunca somadas. */
export function capPriceEvidence(list: readonly PriceEvidence[]): PriceEvidence[] {
  return list.slice(0, FARM_LIMITS.maxPriceEvidence);
}
