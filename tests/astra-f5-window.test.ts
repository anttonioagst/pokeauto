import { expect, it } from 'vitest';
import { LiquidityRadar, backtestItemPrice, type ConfirmedSale } from '../electron/market/liquidity';

const hour = 3_600_000;
const sale = (i: number, price = 100): ConfirmedSale => ({
  id: i, itemId: 1, itemName: 'Stone', qty: 1, currency: 'gold', totalPrice: price, ts: i * hour,
});

it('retém duas semanas após 30 dias de páginas sobrepostas e expira itens inativos', () => {
  const radar = new LiquidityRadar();
  radar.ingest([{ ...sale(0), itemId: 2 }], 0);
  for (let i = 1; i <= 720; i++) {
    radar.ingest([sale(i), sale(i - 1)], i * hour);
    radar.report(1, i * hour);
  }
  expect(radar.salesOf(2)).toHaveLength(0);
  expect(radar.salesOf(1)).toHaveLength(336);
  expect(radar.salesOf(1)[0].id).toBe(385);
  expect(radar.report(1, 720 * hour)).toMatchObject({ sales7d: 168, median7d: 100 });
  expect(backtestItemPrice(radar.salesOf(1)).accuracyPct).toBe(100);
});

it('não usa o grupo atual nem vendas no limite inferior como referência', () => {
  const rows = [sale(0), sale(1), sale(2), sale(168), sale(168), sale(168), sale(169, 900)];
  expect(backtestItemPrice(rows.reverse())).toMatchObject({ evaluated: 1, hits: 0 });
});

it('não projeta uma página truncada nem confunde o intervalo entre consultas com cobertura', () => {
  const radar = new LiquidityRadar();
  radar.ingest(Array.from({ length: 30 }, (_, i) => sale(i)));
  expect(radar.report(1, 30 * hour)).toMatchObject({
    coverageMs: 30 * hour, salesPerDayLowerBound: 30 / 7, liquidityState: 'warming', reliable: false,
  });
  expect(backtestItemPrice(radar.salesOf(1)).evaluated).toBe(0);
  radar.ingest(Array.from({ length: 30 }, (_, i) => sale(i + 170, 200)));
  expect(radar.alert(1, 200 * hour)).toBeNull();
  expect(radar.report(1, 200 * hour)).toMatchObject({ complete: false, coverageMs: 30 * hour });
  expect(backtestItemPrice(radar.salesOf(1)).evaluated).toBe(0);
});

it('reutiliza o aquecimento após o filtro semanal do runtime, sem pontuar o próprio aquecimento', () => {
  const radar = new LiquidityRadar();
  radar.ingest(Array.from({ length: 337 }, (_, i) => sale(i)));
  const now = 336 * hour;
  expect(radar.report(1, now)).toMatchObject({ reliable: true, complete: true, liquidityState: 'high' });
  const week = radar.salesOf(1).filter((s) => s.ts > now - 168 * hour && s.ts <= now);
  expect(backtestItemPrice(week)).toMatchObject({ evaluated: 168, hits: 168, reliable: true });
});
