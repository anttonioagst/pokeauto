import { expect, it } from 'vitest';
import { boss300Penalty } from '../electron/autopilot/claude-rmt';

const bosses = [{ level: 300, teamLevel: 300, equipeIdeal: 5 }];
const team = (levels: number[]) => levels.map((level, slot) => ({ level, slot }));

it('caps each slot individually and excludes the box', () => {
  const roster = { ...team([342, 127, 127, 127, 127]), extra: { slot: null, level: 500 } };
  expect(boss300Penalty(bosses, roster)).toEqual({ members: 5, missingLevels: 692, incomingDamageMultiplier: 12.605 });
});

it('counts empty slots and removes the penalty at five full members', () => {
  expect(boss300Penalty(bosses, team([300, 300, 300, 300]))?.incomingDamageMultiplier).toBe(3);
  expect(boss300Penalty(bosses, team([300, 300, 300, 300, 301]))?.incomingDamageMultiplier).toBe(1);
});

it('keeps missing, inconsistent and changed inputs unknown', () => {
  for (const bad of [null, [], team([NaN]), [...team([300]), ...team([300])]]) {
    expect(boss300Penalty(bosses, bad)).toBeNull();
  }
  expect(boss300Penalty([{ ...bosses[0], teamLevel: 350 }], team([300]))).toBeNull();
});
