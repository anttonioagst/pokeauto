import { describe, expect, it } from 'vitest';
import type { MarketQueryKey } from '../shared/farm';
import { CurrencyRadars } from '../electron/market/farm-radar';
import { AUDIT_RULES_2026_12_11 as A } from '../electron/market/farm-rules';
import { itemPriceEvidence } from '../electron/market/farm-price';
import { type ConfirmedSale, LiquidityRadar, backtestItemPrice, parseItemSales } from '../electron/market/liquidity';
import {
  MARKET_REPLY_CACHE_MAX, MARKET_REPLY_WAIT_MS, MarketHistoryProbe, MarketHistorySupport, MarketReplyCache,
} from '../electron/session/market-history';
import { PokemonPriceBook, captureView, dropWorth, itemIndex } from '../electron/pokeidle/central';
import type { SpeciesInfo } from '../electron/autopilot/species';
import type { CaptureRecord } from '../shared/types';
import { HOUR, T0 } from './farm-f1-fixtures';

const DAY = 24 * HOUR;
const NOW = T0;

const row = (over: Partial<ConfirmedSale> = {}): ConfirmedSale =>
  ({ itemId: '7001', itemName: 'Fixture', qty: 1, totalPrice: 100, currency: 'gold', ts: NOW - HOUR, ...over });

describe('F4 · radar por item e moeda', () => {
  it('radar padrão segue em Coins; Gemas não contaminam', () => {
    const legacy = new LiquidityRadar();
    expect(legacy.currency).toBe('gold');
    expect(legacy.ingest([row({ id: 1 }), row({ id: 2, currency: 'orb', totalPrice: 5 })], NOW)).toBe(1);
    expect(legacy.report('7001', NOW).sales7d).toBe(1);
  });

  it('mesmo ID nas duas moedas fica em radares separados', () => {
    const radars = new CurrencyRadars();
    const added = radars.ingest([
      ...Array.from({ length: 10 }, (_, i) => row({ id: `g${i}`, ts: NOW - (i + 1) * HOUR, totalPrice: 100 })),
      ...Array.from({ length: 4 }, (_, i) => row({ id: `o${i}`, ts: NOW - (i + 1) * HOUR, totalPrice: 7, currency: 'orb' })),
    ], NOW);
    expect(added).toEqual({ gold: 10, orb: 4 });
    const g = radars.read({ itemId: 7001, currency: 'gold' }, NOW);
    const o = radars.read({ itemId: 7001, currency: 'orb' }, NOW);
    expect(g.report?.median7d).toBe(100);
    expect(o.report?.median7d).toBe(7);
    expect(g.status).toBe('warming');
    expect(g.gap).toBe('ambiguous-interval');
    expect(radars.read({ itemId: 7001, currency: 'diamonds' }, NOW)).toMatchObject({ status: 'unsupported', gap: 'unsupported-query' });
    expect(radars.read({ itemId: 9999, currency: 'gold' }, NOW)).toMatchObject({ status: 'empty', gap: 'no-price' });
  });

  it('reaproveita o radar de Coins do runtime (mesma instância)', () => {
    const gold = new LiquidityRadar();
    const radars = new CurrencyRadars(gold);
    expect(radars.radar('gold')).toBe(gold);
    expect(() => new CurrencyRadars(new LiquidityRadar('orb'))).toThrow();
  });

  it('parseItemSales lê as duas moedas; cada radar fica com a sua', () => {
    const msg = { t: 'market', aba: 'historicoGlobal', linhas: [
      { id: 1, tipo: 'item', itemId: 7001, qtd: 2, bruto: 200, moeda: 'gold', em: NOW - HOUR },
      { id: 2, tipo: 'item', itemId: 7001, qtd: 1, bruto: 9, moeda: 'orb', em: NOW - HOUR },
    ] };
    const radars = new CurrencyRadars();
    expect(radars.ingest(parseItemSales(msg, 7001, 'Fixture'), NOW)).toEqual({ gold: 1, orb: 1 });
  });

  it('cobertura: página que não alcança a última leitura não completa a semana', () => {
    const radar = new LiquidityRadar('orb');
    radar.ingest([row({ id: 1, currency: 'orb', ts: NOW - 8 * DAY + HOUR })], NOW - 8 * DAY + 2 * HOUR);
    radar.ingest([row({ id: 2, currency: 'orb', ts: NOW - HOUR })], NOW);
    const cov = radar.coverageOf('7001')!;
    const e = itemPriceEvidence({ itemId: 7001, currency: 'orb', rows: radar.salesOf('7001'), from: cov.from, through: cov.through, queriedAt: NOW, rules: A, now: NOW });
    // A segunda página começa depois da primeira: o buraco no meio invalida a continuidade e a semana fica parcial.
    expect(e.sales.coverage).toBeLessThan(1);
    expect(e.status).not.toBe('measured');
  });

  it('backtest de item em Gemas: só a moeda do lote, grupos sem referência simultânea', () => {
    const radar = new LiquidityRadar('orb');
    const rows = [
      row({ id: 'anchor', currency: 'orb', totalPrice: 10, ts: NOW - 12 * DAY }),
      ...Array.from({ length: 4 }, (_, i) => row({ id: `a${i}`, currency: 'orb', totalPrice: 10, ts: NOW - 5 * DAY + i * HOUR })),
      // Duas vendas no mesmo instante: nenhuma serve de referência à outra.
      row({ id: 'b1', currency: 'orb', totalPrice: 10, ts: NOW - 2 * DAY }), row({ id: 'b2', currency: 'orb', totalPrice: 40, ts: NOW - 2 * DAY }),
      row({ id: 'g1', currency: 'gold', totalPrice: 9_999, ts: NOW - 3 * DAY }),
    ];
    radar.ingest(rows, NOW);
    const week = radar.salesOf('7001').filter((s) => s.ts > NOW - 7 * DAY);
    expect(week.every((s) => s.currency === 'orb')).toBe(true);
    const bt = backtestItemPrice(week);
    // Só a3 tem as três referências mínimas entre as a*; b1 acerta e b2 (40) erra, ambos só contra as quatro de antes.
    expect(bt).toMatchObject({ evaluated: 3, hits: 2 });
    expect(backtestItemPrice([...week, row({ id: 'x', currency: 'gold' })]).reliable).toBe(false);
  });
});

describe('F4 · suporte e cache por moeda', () => {
  it('timeout em Gemas não pausa Coins; Diamantes não têm histórico', () => {
    const legacy = new MarketHistoryProbe();
    const sup = new MarketHistorySupport(legacy);
    expect(sup.probe('item', 'gold')).toBe(legacy);
    sup.probe('item', 'orb')!.timedOut(NOW);
    expect(sup.state('item', 'orb')).toBe('no');
    expect(sup.state('item', 'gold')).toBe('unknown');
    expect(sup.probe('item', 'gold')!.probes(NOW)).toBe(1);
    expect(sup.probe('item', 'diamonds')).toBeNull();
    legacy.supported();
    expect(sup.support()).toEqual({ orbHistory: false, itemHistory: true });
  });

  const key = (over: Partial<MarketQueryKey> = {}): MarketQueryKey =>
    ({ accountId: 'fx-main', generation: 1, seq: 10, type: 'item', itemId: 7001, currency: 'orb', ...over });

  it('resposta só vale com conta + geração + seq + tipo + item + moeda iguais', () => {
    const c = new MarketReplyCache('fx-main');
    expect(c.expect(key({ accountId: 'fx-alt1' }), NOW)).toBe(false);
    expect(c.expect(key({ currency: 'diamonds' }), NOW)).toBe(false);
    expect(c.expect(key(), NOW)).toBe(true);
    expect(c.accept(key({ currency: 'gold' }), NOW + 1)).toBe(false);
    expect(c.accept(key({ generation: 2 }), NOW + 1)).toBe(false);
    expect(c.accept(key({ itemId: 7002 }), NOW + 1)).toBe(false);
    expect(c.accept(key(), NOW + 1)).toBe(true);
    expect(c.accept(key(), NOW + 2)).toBe(false); // consumida
    expect(c.answeredAt('item', 7001, 'orb')).toBe(NOW + 1);
    expect(c.answeredAt('item', 7001, 'gold')).toBeNull();
    expect(c.fresh('item', 7001, 'orb', NOW + 10, 30 * 60_000)).toBe(true);
    expect(c.fresh('item', 7001, 'orb', NOW + 31 * 60_000, 30 * 60_000)).toBe(false);
  });

  it('resposta tardia e geração trocada são descartadas; memória limitada', () => {
    const c = new MarketReplyCache('fx-main');
    c.expect(key({ seq: 1 }), NOW);
    expect(c.accept(key({ seq: 1 }), NOW + MARKET_REPLY_WAIT_MS + 1)).toBe(false);
    c.expect(key({ seq: 2, generation: 1 }), NOW);
    c.dropGeneration(2);
    expect(c.accept(key({ seq: 2 }), NOW + 1)).toBe(false);
    for (let i = 0; i < MARKET_REPLY_CACHE_MAX * 3; i++) {
      c.expect(key({ seq: 100 + i, itemId: i }), NOW);
      c.accept(key({ seq: 100 + i, itemId: i }), NOW);
    }
    expect(c.size.answered).toBeLessThanOrEqual(MARKET_REPLY_CACHE_MAX);
    expect(c.size.pending).toBeLessThanOrEqual(MARKET_REPLY_CACHE_MAX);
  });
});

describe('F4 · Central: análise anterior preservada, detail opcional', () => {
  const species = (over: Partial<SpeciesInfo> = {}): SpeciesInfo => ({
    pokeId: 4, name: 'Charmander', types: ['FIRE'], base: { hp: 39, atk: 52, def: 43, spAtk: 60, spDef: 50, speed: 65 },
    huntLevel: 10, evolvesToId: 5, evolveLevel: 40, attacks: [], sellValue: 3000, rarity: 'RARE', ...over,
  });
  const get = (id: number) => (id === 4 ? species() : null);
  const rec = (over: Partial<CaptureRecord> = {}): CaptureRecord => ({ ts: NOW, speciesId: 4, name: 'Charmander', level: 60, shiny: false, quality: 1.5, potencia: 3, serverGrade: 4, ...over });
  const sale = (price: number, id: number | null, over: Record<string, unknown> = {}) =>
    ({ ...(id !== null ? { id } : {}), tipo: 'pokemon', qtd: 1, bruto: price, em: NOW - DAY, moeda: 'gold', ficha: { speciesId: 4, shiny: false, potencia: 3, level: 60, ...over } });

  function book(linhas: unknown[], currency: 'gold' | 'orb' = 'gold') {
    const b = new PokemonPriceBook(get);
    b.asked(1, { sp: 4, currency }, NOW);
    b.ingest({ t: 'market', aba: 'historicoGlobal', seq: 1, linhas }, NOW);
    return b;
  }

  it('sem regras: mesmo resultado de antes, sem detail', () => {
    const b = book([sale(100_000, 1), sale(110_000, 2), sale(120_000, 3)]);
    const v = captureView(rec(), { species: get, prices: b, now: NOW });
    expect(v.market).toMatchObject({ worth: true, gold: 110_000, confidence: 'média' });
    expect(v.market && 'detail' in v.market).toBe(false);
  });

  it('com regras: detail na moeda da captura, mesma mediana do resumo', () => {
    const b = book([sale(100_000, 1), sale(110_000, 2), sale(120_000, 3)]);
    const v = captureView(rec(), { species: get, prices: b, now: NOW, rules: A });
    expect(v.market?.gold).toBe(110_000);
    expect(v.market?.detail).toMatchObject({ currency: 'gold', median: 110_000, medianKind: 'weighted', sales: { n: 3 }, fee: { rule: 'gold-15-floor' } });
    const shiny = book([300, 320, 310].map((p, i) => ({ ...sale(p, 10 + i, { shiny: true }), moeda: 'orb' })), 'orb');
    const s = captureView(rec({ shiny: true, serverGrade: 6 }), { species: get, prices: shiny, now: NOW, rules: A });
    expect(s.market).toMatchObject({ gems: 310, detail: { currency: 'orb', median: 310 } });
    expect(s.market?.gold).toBeUndefined();
    const blocked = captureView(rec({ serverGrade: 2 }), { species: get, prices: b, now: NOW, rules: A });
    expect(blocked.market?.detail).toBeUndefined();
  });

  it('venda repetida (mesmo ID na página) entra uma vez no livro', () => {
    const b = book([sale(100_000, 1), sale(100_000, 1), sale(120_000, null), sale(120_000, null)]);
    expect(b.sales(4, 'gold')).toHaveLength(3);
    expect(b.sales(4, 'gold')[0]).toMatchObject({ id: 1, gradeApprox: null, ivKnown: false });
  });

  it('drop: detail só quando o main injeta evidência; não negociável fica sem', () => {
    const items = itemIndex([{ id: 7001, name: 'Fixture' }]);
    const base = { items, tradable: new Set(['7001']), minGold: null, averages: null, now: NOW,
      report: () => ({ sales7d: 4, median7d: 100, liquidity: 'low', complete: true, coverageMs: 7 * DAY }) };
    const d = { ts: NOW, itemId: 7001, name: 'Fixture', qty: 2 };
    const legacy = dropWorth(d, base);
    expect('detail' in legacy).toBe(false);
    const ev = itemPriceEvidence({ itemId: 7001, currency: 'gold', rows: [1, 2, 3, 4].map((i) => row({ id: i, ts: NOW - i * HOUR })), from: NOW - 8 * DAY, through: NOW, queriedAt: NOW, rules: A, now: NOW });
    const withDetail = dropWorth(d, { ...base, evidence: () => ev });
    expect({ ...withDetail, detail: undefined }).toEqual({ ...legacy, detail: undefined });
    expect(withDetail.detail).toBe(ev);
    expect(dropWorth({ ...d, itemId: 1 }, { ...base, evidence: () => ev }).detail).toBeUndefined();
  });
});
