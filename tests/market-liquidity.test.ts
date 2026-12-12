import { expect, it } from 'vitest';
import { LiquidityRadar, backtestItemPrice, parseItemSales, type ConfirmedSale } from '../electron/market/liquidity';

const hour = 3_600_000;
const now = 8 * 24 * hour;
const sale = (ts: number, unit = 100, id?: number): ConfirmedSale => ({
  id, itemId: 1, itemName: 'Stone', ts, qty: 5, currency: 'gold', totalPrice: unit * 5,
});

it('deduplica snapshots sobrepostos e preserva transações simultâneas por ID ou multiplicidade', () => {
  const radar = new LiquidityRadar();
  const batch = [sale(now), sale(now), sale(now, 100, 1), sale(now, 100, 2)];
  expect(radar.ingest(batch, now)).toBe(4);
  expect(radar.ingest([...batch].reverse(), now)).toBe(0);
  expect(radar.ingest([...batch, sale(now)], now)).toBe(1);
  expect(radar.report(1, now)).toMatchObject({ sales7d: 5, units7d: 25, median24h: 100, reliable: false });
});

it('conta vendas na janela, normaliza lotes e exclui gemas e timestamps fora dos limites', () => {
  const radar = new LiquidityRadar();
  radar.ingest([sale(now - 168 * hour), sale(now + 1), { ...sale(now), currency: 'orb' }], now);
  expect(radar.report(1, now)).toMatchObject({ sales7d: 0, changePct: null, liquidity: 'low' });
  radar.ingest(Array.from({ length: 9 }, (_, i) => sale(now - 24 * hour, 100, i)), now);
  expect(radar.report(1, now)).toMatchObject({ sales24h: 0, changePct: null, reliable: false });
  radar.ingest([{ ...sale(now), totalPrice: 180, qty: 3 }], now);
  expect(radar.report(1, now)).toMatchObject({
    salesPerDay: 10 / 7, median7d: 100, median24h: 60, changePct: -40, reliable: true,
  });
});

it.each([[34, 'low'], [35, 'medium'], [139, 'medium'], [140, 'high']])('classifica %s vendas em sete dias', (count, liquidity) => {
  const radar = new LiquidityRadar();
  radar.ingest(Array.from({ length: Number(count) }, (_, i) => sale(now, 100, i)), now);
  expect(radar.report(1, now).liquidity).toBe(liquidity);
});

it('alerta com amostra suficiente, repete com mais cinco pontos de desvio ou após seis horas', () => {
  const radar = new LiquidityRadar();
  radar.ingest([sale(now - 168 * hour), sale(now, 80)], now);
  expect(radar.alert(1, now)).toBeNull();
  radar.ingest(Array.from({ length: 9 }, (_, i) => sale(now - 25 * hour, 100, i)), now);
  expect(radar.alert(1, now)?.changePct).toBe(-20);
  radar.ingest([sale(now, 76)], now);
  expect(radar.alert(1, now)).toBeNull();
  radar.ingest([sale(now, 74), sale(now, 74, 20)], now);
  expect(radar.alert(1, now)?.changePct).toBe(-25);
  radar.ingest([sale(now, 80)], now + 6 * hour - 1);
  expect(radar.alert(1, now + 6 * hour - 1)).toBeNull();
  expect(radar.alert(1, now + 6 * hour)?.changePct).toBe(-25);
});

it('lê vendas de item da Tabela de preços por id ou pelo nome exato, em ms', () => {
  const now = 1_796_971_181_000;
  const msg = { t: 'market', aba: 'historicoGlobal', seq: 9, linhas: [
    { id: 1, tipo: 'item', itemId: 42, qtd: 2, bruto: 200, moeda: 'gold', em: now },
    { id: 2, tipo: 'item', descricao: 'Fire Stone', qtd: 1, bruto: 90, moeda: 'gold', em: now / 1000 },
    { id: 3, tipo: 'item', descricao: 'Fire Stone Fragment', qtd: 1, bruto: 5, moeda: 'gold', em: now },
    { id: 4, tipo: 'item', itemId: 43, qtd: 1, bruto: 5, moeda: 'gold', em: now },
    { id: 5, tipo: 'pokemon', ficha: { speciesId: 1 }, qtd: 1, bruto: 5, moeda: 'gold', em: now },
    { id: 6, tipo: 'item', descricao: '3x Fire Stone', qtd: 3, bruto: 300, moeda: 'orb', em: now },
  ] };
  const rows = parseItemSales(msg, '42', 'Fire Stone');
  expect(rows.map((r) => r.id)).toEqual([1, 2, 6]);
  expect(rows[1].ts).toBe(now);
  const radar = new LiquidityRadar();
  radar.ingest(rows, now);
  expect(radar.report('42', now)).toMatchObject({ sales7d: 2, median7d: 95 });
  expect(parseItemSales({ t: 'market', aba: 'item', linhas: [] }, '42', 'x')).toEqual([]);
});

it('backtest de item: walk-forward pela mediana dos 7 dias anteriores', () => {
  const stable = Array.from({ length: 14 }, (_, i) => sale(now - (14 - i) * hour, 100 + (i % 3), i));
  expect(backtestItemPrice([sale(now - 180 * hour), ...stable])).toMatchObject({ evaluated: 11, hits: 11, reliable: true, accuracyPct: 100 });
  const wild = Array.from({ length: 14 }, (_, i) => sale(now - (14 - i) * hour, i % 2 ? 100 : 400, i));
  const r = backtestItemPrice([sale(now - 180 * hour), ...wild]);
  expect(r.reliable).toBe(true);
  expect(r.accuracyPct!).toBeLessThan(50);
});
