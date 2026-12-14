import { expect, it } from 'vitest';
import { FieldCounter, readFieldLog } from '../electron/automation/field-kills';
import { readBag } from '../electron/automation/bag';

const kill = { k: 'morte', quem: 'selvagem' };
it('keeps field counts separate across teammates, sessions and accounts', () => {
  const counter = new FieldCounter();
  const log = readFieldLog(undefined, 100);
  expect(counter.record(log, kill)).toBe(false);
  counter.observe(10);
  counter.record(log, kill);
  counter.record(log, { ...kill, safari: true });
  counter.record(log, { k: 'bossMorto' });
  counter.record(log, { ...kill, quem: 'time' });
  counter.record(log, kill);
  counter.observe(11);
  counter.record(log, kill);
  counter.record(log, kill);
  const saved = readFieldLog(JSON.parse(JSON.stringify(log)), 200);
  expect(saved).toEqual({ since: 100, counts: { 10: 1, 11: 2 } });
  expect(readFieldLog(undefined, 200).counts).toEqual({});
  const bag = readBag(
    {
      activeId: 11,
      pokemons: [
        { id: 10, starter: true, slot: 1 },
        { id: 11, slot: 2 },
        { id: 12, slot: 3 },
      ],
    },
    [],
    0,
    0,
    new Map(),
    saved,
  );
  expect(bag.team.map((p) => [p.id, !!p.starter, p.fieldKills])).toEqual([
    [11, false, 2],
    [10, true, 1],
    [12, false, 0],
  ]);
  expect(bag.fieldSince).toBe(100);
});
it('only restores valid numeric counters', () => {
  expect(readFieldLog({ since: -1, counts: { bad: 5, 1: -2, 2: 3, 4: 0.1 } }, 500)).toEqual({
    since: 500,
    counts: { 2: 3 },
  });
});
it('keeps unknown loot and balls with the same ID distinct and preserves missing stock', () => {
  const bag = readBag(
    { items: { 1: 12, 2: 3, 3: 0, bad: 4, 5: -2 }, balls: { 1: 6 } },
    [{ id: 1, kind: 'ball', name: 'Ball', category: 'ball', price: 2, buyable: true }],
    0,
    0,
    new Map([[2, { name: 'Pearl', icon: 'pearl.png' }]]),
  );
  expect(bag.items).toEqual([
    { id: 1, name: 'Item #1', qty: 12 },
    { id: 2, name: 'Pearl', qty: 3, icon: 'pearl.png' },
  ]);
  expect(bag.balls[0].qty).toBe(6);
  expect(readBag({}, [], 0, 0).items).toBeUndefined();
  expect(readBag({ items: {} }, [], 0, 0).items).toEqual([]);
});

it('uses the indexed art for abbreviated potion paths', async () => {
  const { itemIcon, buildGameData } = await import('../src/lib/gameIcons');
  const data = buildGameData({ itemIcons: { 204: 'site/assets/markitems/ultimate_potion.png' } });
  expect(itemIcon(data, { id: 204, icon: '/assets/markitems/ultimate_potion.png' })).toBe(
    'pokeauto-asset://game/assets/site/assets/markitems/ultimate_potion.png',
  );
});
