import { backtestPriceConfidence, detectPriceClusters, estimateValue, type Sale } from '../electron/market/evaluator';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateDropSale, marketTax, median, netProceeds, planSupplyRestock } from '../electron/market/planner';
import { Store } from '../electron/store';
import { DEFAULT_MARKET } from '../shared/types';

describe('taxas', () => {
  it.each([[499, 65], [500, 65], [501, 66], [4999, 515], [5000, 515], [5001, 516]])('arredonda a taxa de %i orbs para cima', (gross, tax) => {
    expect(marketTax(gross, 'orb', 'pokemon')).toBe(tax);
    expect(netProceeds(gross, 'orb', 'pokemon')).toBe(gross - tax);
    expect(marketTax(gross, 'orb', 'item')).toBe(Math.ceil(gross * 15 / 100));
    expect(marketTax(gross, 'gold', 'item')).toBe(Math.floor(gross * 0.15));
  });
  it('15% em ouro e em gemas de item', () => {
    expect(marketTax(1000, 'gold', 'item')).toBe(150);
    expect(marketTax(1000, 'orb', 'item')).toBe(150);
    expect(netProceeds(1000, 'gold', 'item')).toBe(850);
  });
  it('gemas de pokémon: marginal 13/10/7,5%', () => {
    expect(marketTax(500, 'orb', 'pokemon')).toBe(65);
    expect(marketTax(5000, 'orb', 'pokemon')).toBe(65 + 450);
    expect(marketTax(10000, 'orb', 'pokemon')).toBe(890);
    expect(netProceeds(10000, 'orb', 'pokemon')).toBe(9110);
  });
});

describe('median', () => {
  it('ímpar, par, filtros e vazio', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([0, -4, NaN, Infinity, 7])).toBe(7);
    expect(median([])).toBeNull();
  });
});

const drop = { itemId: 'x', name: 'Item', qty: 5, npcPrice: 100, marketPrices: [1000, 1100, 900], currency: 'gold' as const, discountPct: 2, minProfitPct: 5, minSamples: 3 };

describe('evaluateDropSale', () => {
  it('vende pela mediana com desconto', () => {
    const d = evaluateDropSale(drop);
    expect(d).toMatchObject({ action: 'sell', medianPrice: 1000, unitPrice: 980, netUnitPrice: 833 });
  });
  it('trava anti-prejuízo manda ao NPC', () => {
    expect(evaluateDropSale({ ...drop, npcPrice: 900 }).action).toBe('npc');
    expect(evaluateDropSale({ ...drop, marketPrices: [1, 1, 1] }).action).toBe('npc');
  });
  it('amostra insuficiente e qty 0 seguram', () => {
    expect(evaluateDropSale({ ...drop, marketPrices: [1000, 0, NaN] }).action).toBe('hold');
    expect(evaluateDropSale({ ...drop, qty: 0 }).action).toBe('hold');
  });
  it('categoria protegida segura', () => {
    expect(evaluateDropSale({ ...drop, category: 'stone', blockedCategories: ['stone'] }).action).toBe('hold');
  });
});

describe('planSupplyRestock', () => {
  const sup = (id: string, current = 0) => ({ id, name: id, kind: 'item', current, min: 10, buyQty: 10, unitCost: 100 });
  const base = { gold: 10000, minGoldReserve: 1000, maxSpendPerRun: 100000 };
  it('compra exata e ignora quem está acima do mínimo', () => {
    const p = planSupplyRestock({ ...base, supplies: [sup('a'), sup('b', 50)] });
    expect(p.orders).toEqual([{ id: 'a', name: 'a', kind: 'item', qty: 10, cost: 1000 }]);
    expect(p.totalCost).toBe(1000);
  });
  it('respeita a reserva de ouro (compra parcial e depois pula)', () => {
    const p = planSupplyRestock({ ...base, gold: 1350, supplies: [sup('a'), sup('b')] });
    expect(p.orders).toHaveLength(1);
    expect(p.orders[0].qty).toBe(3);
    expect(p.skipped[0]).toMatchObject({ id: 'b', reason: 'reserva mínima de ouro' });
  });
  it('respeita o teto por rodada', () => {
    const p = planSupplyRestock({ ...base, maxSpendPerRun: 1500, supplies: [sup('a'), sup('b')] });
    expect(p.totalCost).toBe(1500);
    expect(p.orders[1].qty).toBe(5);
  });
  it('bloqueia gasto acima da renda recente', () => {
    const p = planSupplyRestock({ ...base, recentHourlyGoldIncome: 2000, maxSpendRatioOfIncome: 0.5, supplies: [sup('a'), sup('b')] });
    expect(p.totalCost).toBe(1000);
    expect(p.skipped[0].id).toBe('b');
  });
});

describe('Store.loadAccounts', () => {
  it('contas antigas ganham DEFAULT_MARKET', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-'));
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify([{ id: 'a', label: 'A' }, { id: 'b', label: 'B', market: { enabled: true, discountPct: 99 } }]));
    const [a, b] = new Store(dir).loadAccounts();
    expect(a.market).toEqual(DEFAULT_MARKET);
    expect(b.market).toEqual({ ...DEFAULT_MARKET, enabled: true, discountPct: 25 });
  });
});

describe('confiança histórica em Coins', () => {
  const sale = (at: number, price = 100): Sale => ({
    at, price, currency: 'gold', sp: 1, sh: false, tm: false, pot: 1, lv: 20, grade: null,
  });
  it('estima o preço apenas com vendas anteriores ao instante da consulta', () => {
    expect(estimateValue(sale(3), 'gold', [sale(1), sale(2), sale(3), sale(4)], 3)).toEqual({ n: 2, value: null });
  });
  it('ignora gemas e vendas simultâneas e não antecipa uma venda futura', () => {
    const history = [sale(2), sale(1), sale(2), sale(2), sale(3, 80), { ...sale(0), currency: 'orb' as const }];
    expect(backtestPriceConfidence(history)).toEqual({ hits: 1, evaluated: 1, unmatched: 4, accuracyPct: 100, reliable: false });
    expect(backtestPriceConfidence([sale(4, 200), ...history])).toEqual({
      hits: 1, evaluated: 2, unmatched: 4, accuracyPct: 50, reliable: false,
    });
  });
  it('exige dez previsões avaliáveis', () => {
    const history = Array.from({ length: 13 }, (_, i) => sale(i));
    expect(backtestPriceConfidence(history.slice(1)).reliable).toBe(false);
    expect(backtestPriceConfidence(history)).toMatchObject({ evaluated: 10, reliable: true });
    expect(backtestPriceConfidence(history, { speciesId: 9 }).accuracyPct).toBeNull();
  });
});

it('sinaliza dois grupos com massa e vale vazio, descartando caudas e distribuições contínuas', () => {
  expect(detectPriceClusters([51, 11, 52, 12, 50, 10])).toEqual([[10, 12], [50, 52]]);
  expect(detectPriceClusters([10, 11, 12, 13, 14, 15, 16, 17])).toBeNull();
  expect(detectPriceClusters([10, 11, 12, 13, 90])).toBeNull();
  expect(detectPriceClusters([...Array(20).fill(10), 80, 81, 82])).toBeNull();
});
