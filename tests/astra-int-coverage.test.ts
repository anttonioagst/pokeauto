import { expect, it } from 'vitest';
import { dropWorth, type DropValueContext } from '../electron/pokeidle/central';
import { coverageLabel } from '../src/components/TrainerCard';

const drop = { ts: 1, itemId: 12, name: 'Fire Stone', qty: 1 };
const ctx = (complete: boolean, liquidity = 'low'): DropValueContext => ({
  items: new Map(), tradable: null, minGold: null, averages: null, now: 1_800_000_000_000,
  report: () => ({ sales7d: 4, median7d: 9000, liquidity, complete, coverageMs: 30 * 3_600_000 }),
});

it('marks a drop priced from a partial week as warming, with the coverage note', () => {
  const m = dropWorth(drop, ctx(false));
  expect(m.warming).toBe(true);
  expect(m.liquidity).toBeUndefined();
  expect(m.note).toMatch(/aquecimento \(30h de 168h/);
  expect(coverageLabel(m)?.label).toBe('aquecendo');
});

it('shows low liquidity only once the week is covered', () => {
  const m = dropWorth(drop, ctx(true));
  expect(m.warming).toBeUndefined();
  expect(m.liquidity).toBe('baixa');
  expect(coverageLabel(m)?.label).toBe('liquidez baixa');
  expect(coverageLabel(dropWorth(drop, ctx(true, 'high')))).toBeNull();
});
