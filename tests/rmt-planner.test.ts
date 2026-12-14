import { describe, expect, it } from 'vitest';
import { RmtPlanner } from '../electron/autopilot/rmt-planner';

const now = 90_000_000;
const minute = 60_000;
const input = { now, outland: true, struggling: false, availableGold: 1000, lootBoost: false, shinyBoost: false, prices: [], live: null, visits: [] };

describe('RMT goal selection', () => {
  it('tries loot first and changes to regular hunts when Outland does not yield a usable sample', () => {
    const planner = new RmtPlanner();
    expect(planner.decide(input).objective).toBe('drops');
    expect(planner.decide({ ...input, now: now + 59 * minute }).objective).toBe('drops');
    expect(planner.decide({ ...input, now: now + 60 * minute }).objective).toBe('shiny');
    expect(planner.decide({ ...input, now: now + 120 * minute }).objective).toBe('shiny');
  });

  it('prefers currently boosted raros and responds to reserve and team risk', () => {
    const planner = new RmtPlanner();
    expect(planner.decide({ ...input, shinyBoost: true }).objective).toBe('shiny');
    expect(planner.decide({ ...input, availableGold: -1 }).objective).toBe('gold');
    expect(planner.decide({ ...input, availableGold: -1, struggling: true }).objective).toBe('xp');
    expect(planner.decide({ ...input, outland: false }).objective).toBe('shiny');
  });
});
