import { expect, it } from 'vitest';
import type { HuntMetric } from '../shared/types';
import { routeRow } from '../src/components/autopilotData';

const base: HuntMetric = { slug: 'mt-moon', xpPerHour: 9000, goldPerHour: 5000, killsPerHour: 120, shinies: 0, deaths: 0, deathsPerHour: 0, minutes: 30, risk: 'low' };

it('shows net gold as the number and consumables and net XP as detail', () => {
  const row = routeRow({ ...base, netGoldPerHour: 3800, consumablesPerHour: 1200, netXpPerHour: 8500, goldSource: 'battle' });
  expect(row.gold).toBe(3800);
  expect(row.goldDetail?.map((d) => d.replace(/\s/g, ' '))).toEqual(['cons. 1,2 mil/h', 'XP líq. 8,5 mil/h']);
  expect(row.extra).toContain('ouro bruto 5.000/h');
  expect(row.extra).not.toContain('carteira');
});

it('uses a dash, never zero, when the route cost is unknown', () => {
  const row = routeRow({ ...base, netGoldPerHour: null, consumablesPerHour: null, goldSource: 'wallet' });
  expect(row.gold).toBeNull();
  expect(row.goldDetail).toEqual(['cons. —', 'XP líq. —']);
  expect(row.extra).toContain('ouro líquido —');
  expect(row.extra).toContain('carteira');
});

it('keeps a real zero as zero', () => {
  expect(routeRow({ ...base, netGoldPerHour: 0, consumablesPerHour: 0, netXpPerHour: 0 }).gold).toBe(0);
});
