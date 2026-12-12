import { describe, expect, it } from 'vitest';
import { FARM_LIMITS } from '../shared/farm';
import {
  type Sale, type SaleDetail, backtestPriceConfidence, backtestPriceConfidenceIn, estimateValue, evaluateListing, findComparables,
  findComparablesDetailed, reduceSale, reduceSaleDetailed,
} from '../electron/market/evaluator';
import { AUDIT_RULES_2026_12_11 as A } from '../electron/market/farm-rules';
import {
  FRESHNESS, capPriceEvidence, itemPriceEvidence, judgeFreshness, makePriceEvidenceFn, pokemonPriceEvidence, priceReferences, saleDelayFromLink,
  targetFromFilters,
} from '../electron/market/farm-price';
import type { ConfirmedSale } from '../electron/market/liquidity';
import { HOUR, T0 } from './farm-f1-fixtures';

const DAY = 24 * HOUR;
const NOW = T0;
const ITEM = 7001;

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

const sale = (over: Partial<SaleDetail> = {}): SaleDetail =>
  ({ sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5, price: 1_000, currency: 'gold', at: NOW - HOUR, id: null, ivKnown: true, gradeApprox: false, ...over });
const isale = (over: Partial<ConfirmedSale> = {}): ConfirmedSale =>
  ({ itemId: String(ITEM), itemName: 'Fixture', qty: 1, totalPrice: 100, currency: 'gold', ts: NOW - HOUR, ...over });

describe('F4 · evidência de item por moeda', () => {
  const week = (currency: 'gold' | 'orb', base: number) => Array.from({ length: 8 }, (_, i) =>
    isale({ id: `${currency}-${i}`, currency, totalPrice: base + i, ts: NOW - (i + 1) * 6 * HOUR }));

  it('mesmo ID nas duas moedas: duas evidências separadas, nada somado', () => {
    const rows = [...week('gold', 100), ...week('orb', 4)];
    const args = { itemId: ITEM, rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW - 60_000, rules: A, now: NOW };
    const g = itemPriceEvidence({ ...args, currency: 'gold' });
    const o = itemPriceEvidence({ ...args, currency: 'orb' });
    expect(g.sales.n).toBe(8);
    expect(o.sales.n).toBe(8);
    expect(g.median).toBe(103.5);
    expect(o.median).toBe(7.5);
    expect(g.medianKind).toBe('simple');
    expect(g.status).toBe('measured');
    expect(g.fee?.rule).toBe('gold-15-floor');
    expect(o.fee?.rule).toBe('orb-item-15-ceil');
    expect(g.notes.join(' ')).toContain('premissa');
  });

  it('lote distinto da unidade; sem lote, cenário por unidade', () => {
    const rows = Array.from({ length: 4 }, (_, i) => isale({ id: i, currency: 'orb', totalPrice: 10, ts: NOW - (i + 1) * HOUR }));
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'orb', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW, lotQty: 3 });
    expect(e.net).toEqual({ unit: 8, lotQty: 3, lot: 25 });
    const u = itemPriceEvidence({ itemId: ITEM, currency: 'orb', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW });
    expect(u.net.lot).toBeNull();
    expect(u.notes).toContain('lote não informado: cenário por unidade');
  });

  it('venda repetida (mesmo ID) conta uma vez; sem ID fica e avisa', () => {
    const rows = [isale({ id: 1 }), isale({ id: 1 }), isale({ id: 2, ts: NOW - 2 * HOUR }), isale({ ts: NOW - 3 * HOUR })];
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW });
    expect(e.sales.n).toBe(3);
    expect(e.notes.join(' ')).toMatch(/1 venda\(s\) repetida/);
    expect(e.notes.join(' ')).toMatch(/sem ID/);
  });

  it('só anúncio: sem valor, oferta separada, sem prazo de venda', () => {
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows: [], from: null, through: null, queriedAt: NOW, rules: A, now: NOW, asks: { prices: [900, 1_100], at: NOW } });
    expect(e.median).toBeNull();
    expect(e.ask).toEqual({ price: 1_000, n: 2 });
    expect(e.status).toBe('unavailable');
    expect(e.gap).toBe('no-price');
    expect(e.net.unit).toBeNull();
    expect(e.notes.join(' ')).toContain('só anúncio');
  });

  it('semana incompleta: parcial, contagem é piso', () => {
    const rows = Array.from({ length: 5 }, (_, i) => isale({ id: i, ts: NOW - (i + 1) * HOUR }));
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 2 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW });
    expect(e.sales.coverage).toBeCloseTo(2 / 7, 5);
    expect(e.status).toBe('partial');
    expect(e.gap).toBe('ambiguous-interval');
    expect(e.median).toBe(100);
    expect(e.uncertainty.quality).toBe('low');
  });

  it('preço antigo: idade da venda (não da consulta) marca stale e tira a faixa', () => {
    const rows = Array.from({ length: 4 }, (_, i) => isale({ id: i, ts: NOW - 4 * DAY - i * HOUR }));
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW });
    expect(e.status).toBe('partial');
    expect(e.gap).toBe('stale-price');
    expect(e.ageMs).toBe(4 * DAY);
    expect(e.uncertainty).toEqual({ low: null, high: null, quality: 'low' });
    // Consulta vencida com venda fresca: só rebaixa a qualidade, não vira preço antigo.
    const fresh = Array.from({ length: 8 }, (_, i) => isale({ id: i, ts: NOW - (i + 1) * HOUR }));
    const late = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows: fresh, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW - 2 * HOUR, rules: A, now: NOW });
    expect(late.gap).toBeUndefined();
    expect(late.uncertainty.quality).toBe('medium');
    expect(late.notes.join(' ')).toContain('TTL');
  });

  it('venda futura ou simultânea ao agora não entra', () => {
    const rows = [isale({ id: 1, ts: NOW }), isale({ id: 2, ts: NOW + HOUR }), isale({ id: 3 })];
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW });
    expect(e.sales.n).toBe(1);
  });

  it('retenção limitada: amostras e notas com teto', () => {
    const rows = Array.from({ length: 40 }, (_, i) => isale({ ts: NOW - (i + 1) * 60_000 }));
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 2 * DAY, through: NOW - 2 * HOUR, queriedAt: NOW - 3 * HOUR, rules: A, now: NOW, lotQty: 2.5 });
    expect(e.samples).toHaveLength(FARM_LIMITS.maxPriceSamples);
    expect(e.samples[0].at).toBe(NOW - 60_000);
    expect(e.notes.length).toBeLessThanOrEqual(FARM_LIMITS.maxNotes);
    for (const n of e.notes) expect(n.length).toBeLessThanOrEqual(FARM_LIMITS.maxReasonChars);
    expect(capPriceEvidence(Array.from({ length: 40 }, () => e))).toHaveLength(FARM_LIMITS.maxPriceEvidence);
    expect(JSON.stringify(e).length).toBeLessThan(4_096);
  });
});

describe('F4 · comparáveis de Pokémon', () => {
  it('mediana ponderada igual à de estimateValue; filtros e tolerância registrados', () => {
    const rows = [900, 1_000, 1_100, 1_200, 950, 1_050].map((price, i) => sale({ price, lv: 58 + i, at: NOW - (i + 1) * HOUR }));
    const t = { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 };
    const e = pokemonPriceEvidence({ target: t, currency: 'gold', rows, queriedAt: NOW, rules: A, now: NOW });
    expect(e.median).toBe(estimateValue(t, 'gold', rows, NOW).value);
    expect(e.medianKind).toBe('weighted');
    expect(e.filters).toMatchObject({ speciesId: 25, shiny: false, potency: 1, tm: false, levelBand: { min: 52, max: 68 }, gradeBand: { min: 4.65, max: 5.35 }, relaxed: [] });
    expect(findComparablesDetailed(t, 'gold', rows).refs).toEqual(findComparables(t, 'gold', rows));
  });

  it('faixa de nível: abre degrau e registra relaxamento', () => {
    const rows = [sale({ lv: 60 }), sale({ lv: 72, at: NOW - 2 * HOUR }), sale({ lv: 74, at: NOW - 3 * HOUR })];
    const e = pokemonPriceEvidence({ target: { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 }, currency: 'gold', rows, queriedAt: NOW, rules: A, now: NOW });
    expect(e.filters.relaxed).toEqual(['level', 'grade']);
    expect(e.filters.levelBand).toEqual({ min: 45, max: 75 });
    expect(e.notes.join(' ')).toContain('tolerância aberta');
  });

  it('nota ausente no alvo e nas vendas: aceita, mas registra a lacuna', () => {
    const rows = [sale({ grade: null }), sale({ grade: null, at: NOW - 2 * HOUR }), sale({ at: NOW - 3 * HOUR })];
    const noTarget = pokemonPriceEvidence({ target: { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: null }, currency: 'gold', rows, queriedAt: NOW, rules: A, now: NOW });
    expect(noTarget.sales.n).toBe(3);
    expect(noTarget.filters.gradeBand).toBeNull();
    expect(noTarget.notes.join(' ')).toContain('nota do alvo desconhecida');
    const withTarget = pokemonPriceEvidence({ target: { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 }, currency: 'gold', rows, queriedAt: NOW, rules: A, now: NOW });
    expect(withTarget.notes.join(' ')).toContain('2 comparável(is) sem nota');
  });

  it('forma divergente nunca entra; forma desconhecida só relaxando', () => {
    const t = { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5, form: 'alola' };
    const rows = [sale({ form: 'alola' }), sale({ form: 'kanto', at: NOW - 2 * HOUR }), sale({ form: 'kanto', at: NOW - 3 * HOUR }),
      sale({ at: NOW - 4 * HOUR }), sale({ at: NOW - 5 * HOUR })];
    const r = findComparablesDetailed(t, 'gold', rows);
    expect(r.divergentForm).toBe(2);
    expect(r.refs.every((s) => s.form !== 'kanto')).toBe(true);
    expect(r.relaxed).toContain('form');
    expect(r.refs).toHaveLength(3);
    const e = pokemonPriceEvidence({ target: t, currency: 'gold', rows, queriedAt: NOW, rules: A, now: NOW });
    expect(e.filters.form).toBe('alola');
    expect(e.notes.join(' ')).toContain('outra forma excluída');
    // Forma do alvo não lida: comportamento antigo, sem filtro de forma.
    const legacy = findComparablesDetailed({ ...t, form: null }, 'gold', rows);
    expect(legacy.refs).toHaveLength(5);
  });

  it('IV opcional: ficha sem IVs reduz sem nota e conta como lacuna', () => {
    const row = (ivs: unknown, id: number) => ({ id, tipo: 'pokemon', qtd: 1, bruto: 1_000, moeda: 'gold', em: NOW - HOUR, ficha: { speciesId: 25, level: 60, potencia: 1, ...(ivs ? { ivs } : {}) } });
    const gradeInfo = (c: Record<string, unknown>) => (c.ivs ? { nota: 5, approximate: true } : null);
    const withIv = reduceSaleDetailed(row({ hp: 10, atk: 10 }, 1), { gradeInfo })!;
    const noIv = reduceSaleDetailed(row(null, 2), { gradeInfo })!;
    expect(withIv).toMatchObject({ id: 1, ivKnown: true, grade: 5, gradeApprox: true });
    expect(noIv).toMatchObject({ id: 2, ivKnown: false, grade: null, gradeApprox: null });
    expect('form' in noIv).toBe(false);
    expect(reduceSale(row(null, 3))).toMatchObject({ sp: 25, price: 1_000 });
    const r = findComparablesDetailed({ sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 }, 'gold', [withIv, noIv, { ...noIv, id: 4 }]);
    expect(r.missing).toMatchObject({ ivs: 2, grade: 2 });
  });

  it('Gemas e Coins nunca se misturam (avaliador de anúncio em Coins intacto)', () => {
    const gold = [1, 2, 3].map((i) => sale({ price: 1_000, at: NOW - i * HOUR }));
    const orb = [1, 2, 3, 4, 5, 6].map((i) => sale({ price: 10, currency: 'orb', at: NOW - i * HOUR }));
    const t = { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 };
    expect(evaluateListing(t, 1_000, 'gold', [...gold, ...orb], NOW)).toMatchObject({ verdict: 'fair', n: 3, value: 1_000 });
    const e = pokemonPriceEvidence({ target: t, currency: 'orb', rows: [...gold, ...orb], queriedAt: NOW, rules: A, now: NOW });
    expect(e.median).toBe(10);
    expect(e.sales.n).toBe(6);
  });

  it('501 Gemas por um Pokémon: líquido 435 (taxa 66)', () => {
    const rows = [1, 2, 3].map((i) => sale({ price: 501, currency: 'orb', sh: true, at: NOW - i * HOUR }));
    const e = pokemonPriceEvidence({ target: { sp: 25, sh: true, pot: 1, tm: false, lv: 60, grade: 5 }, currency: 'orb', rows, queriedAt: NOW, rules: A, now: NOW, lotQty: 1 });
    expect(e.fee).toMatchObject({ rule: 'orb-pokemon-tiered-ceil', amount: 66 });
    expect(e.net).toEqual({ unit: 435, lotQty: 1, lot: 435 });
  });

  it('Diamantes: sem comparáveis, sem taxa, sem conversão', () => {
    const e = pokemonPriceEvidence({ target: { sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 }, currency: 'diamonds', rows: [sale()], queriedAt: NOW, rules: A, now: NOW });
    expect(e.median).toBeNull();
    expect(e.fee).toBeNull();
    expect(e.notes.join(' ')).toContain('Diamantes');
  });

  it('PriceEvidenceFn do contrato: filtros → alvo, livro somente leitura', () => {
    const rows = deepFreeze([1, 2, 3, 4].map((i) => sale({ price: 1_000 + i, at: NOW - i * HOUR, id: i })));
    let calls = 0;
    const fn = makePriceEvidenceFn({ pokemon: (sp, c) => { calls++; return sp === 25 && c === 'gold' ? { rows, queriedAt: NOW } : null; } });
    const e = fn({ asset: { kind: 'pokemon', id: 25 }, currency: 'gold', filters: { levelBand: { min: 55, max: 65 }, gradeBand: { min: 4.5, max: 5.5 } }, rules: A, now: NOW });
    expect(e.sales.n).toBe(4);
    expect(calls).toBe(1);
    expect(targetFromFilters(25, { levelBand: { min: 55, max: 65 } })).toMatchObject({ sp: 25, lv: 60, grade: null, form: null });
    const none = fn({ asset: { kind: 'item', id: ITEM }, currency: 'gold', filters: {}, rules: A, now: NOW });
    expect(none).toMatchObject({ status: 'unavailable', gap: 'no-price', queriedAt: null });
  });
});

describe('F4 · referências, vínculo e backtest', () => {
  it('confirmada, média, oferta, NPC e custo separados', () => {
    const rows = Array.from({ length: 4 }, (_, i) => isale({ id: i, ts: NOW - (i + 1) * HOUR }));
    const e = itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW,
      asks: { prices: [130], at: NOW }, costs: { listing: 4 } });
    const r = priceReferences({ evidence: e, average: { avg: 120, units: 30, days: 7, at: NOW - HOUR }, npc: 0, rules: A, now: NOW });
    expect(r.confirmed).toEqual({ value: 100, n: 4, kind: 'simple' });
    expect(r.average).toMatchObject({ value: 120, net: 102 });
    expect(r.ask).toMatchObject({ value: 130, n: 1 });
    expect(r.npc).toBe(0);
    expect(r.costs).toEqual({ listing: 4, evolution: null, mega: null });
    expect(e.median).toBe(100); // a média do jogo nunca entra na mediana
    expect(priceReferences({ evidence: e, average: { avg: 120, units: 30, days: 7, at: NOW - 7 * HOUR }, rules: A, now: NOW }).average).toBeNull();
  });

  it('tempo até a venda só com vínculo inequívoco', () => {
    expect(saleDelayFromLink({ id: null, listedAt: NOW }, [{ listingId: null, at: NOW + HOUR }])).toEqual({ ms: null, gap: 'no-link' });
    expect(saleDelayFromLink({ id: 7, listedAt: NOW }, [{ listingId: undefined, at: NOW + HOUR }])).toEqual({ ms: null, gap: 'no-link' });
    expect(saleDelayFromLink({ id: 7, listedAt: NOW }, [{ listingId: 7, at: NOW + HOUR }, { listingId: '7', at: NOW + 2 * HOUR }])).toEqual({ ms: null, gap: 'no-link' });
    expect(saleDelayFromLink({ id: 7, listedAt: NOW }, [{ listingId: 7, at: NOW + HOUR }])).toEqual({ ms: HOUR });
  });

  it('backtest em grupos por moeda: simultâneas não se usam como referência', () => {
    const mk = (price: number, at: number, currency: 'gold' | 'orb'): Sale => ({ sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5, price, currency, at });
    const sales = [
      ...[1, 2, 3].map((i) => mk(100, NOW + i * HOUR, 'orb')),
      mk(100, NOW + 4 * HOUR, 'orb'), mk(500, NOW + 4 * HOUR, 'orb'),
      ...[1, 2, 3, 4, 5].map((i) => mk(9_999, NOW + i * HOUR, 'gold')),
    ];
    const orb = backtestPriceConfidenceIn(sales, 'orb');
    // As duas vendas do mesmo instante usam só as três anteriores (100): uma acerta, a outra não.
    expect(orb).toMatchObject({ evaluated: 2, hits: 1 });
    expect(backtestPriceConfidence(sales)).toEqual(backtestPriceConfidenceIn(sales, 'gold'));
    expect(backtestPriceConfidence(sales).evaluated).toBe(2);
  });

  it('critério de frescor documentado', () => {
    expect(judgeFreshness({ n: 6, lastSaleAt: NOW - HOUR, coverage: 1, queriedAt: NOW, now: NOW })).toMatchObject({ status: 'measured', quality: 'high' });
    expect(judgeFreshness({ n: 3, lastSaleAt: NOW - 30 * HOUR, coverage: 1, queriedAt: NOW, now: NOW })).toMatchObject({ status: 'measured', quality: 'medium' });
    expect(judgeFreshness({ n: 2, lastSaleAt: NOW, coverage: 1, queriedAt: NOW, now: NOW })).toMatchObject({ status: 'unavailable', gap: 'short-sample' });
    expect(judgeFreshness({ n: 9, lastSaleAt: NOW, coverage: 1, queriedAt: null, now: NOW })).toMatchObject({ status: 'unavailable', gap: 'no-price' });
    expect(FRESHNESS.queryTtlMs).toBeLessThan(FRESHNESS.staleSaleMs);
  });

  it('sem mutação de vendas, regras e alvo', () => {
    const rows = deepFreeze(Array.from({ length: 6 }, (_, i) => isale({ id: i, ts: NOW - (i + 1) * HOUR })));
    const prows = deepFreeze([1, 2, 3].map((i) => sale({ at: NOW - i * HOUR })));
    const target = deepFreeze({ sp: 25, sh: false, pot: 1, tm: false, lv: 60, grade: 5 });
    expect(() => itemPriceEvidence({ itemId: ITEM, currency: 'gold', rows, from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW, lotQty: 2 })).not.toThrow();
    expect(() => pokemonPriceEvidence({ target, currency: 'gold', rows: prows, queriedAt: NOW, rules: A, now: NOW })).not.toThrow();
  });
});
