import { expect, it } from 'vitest';
import { readStarterKills, StarterProgressTracker } from '../electron/automation/starter-progress';

it('reads only the server counter for a starter, preserving a real zero', () => {
  expect(readStarterKills({ starter: true, abatesInicial: 0 })).toBe(0);
  expect(readStarterKills({ starter: true, fieldKills: 10 })).toBeNull();
  expect(readStarterKills({ starter: true, abatesInicial: -1 })).toBeNull();
  expect(readStarterKills({ abatesInicial: 10 })).toBeNull();
});

it('estimates only after enough time with confirmed gains on the same route', () => {
  const tracker = new StarterProgressTracker();
  tracker.observe('outland:1', 40_000, 0);
  tracker.observe('outland:1', 40_100, 60_000);
  tracker.observe('outland:1', 40_200, 120_000);
  expect(tracker.progress(40_200, 'outland:1', 120_000).etaMs).toBeNull();
  tracker.observe('outland:1', 40_300, 180_000);
  expect(tracker.progress(40_300, 'outland:1', 180_000)).toEqual({
    kills: 40_300, target: 150_000, remaining: 109_700, killsPerHour: 6000, etaMs: 65_820_000,
  });
  expect(tracker.progress(40_300, 'outland:2', 180_000).etaMs).toBeNull();
  expect(tracker.progress(40_300, 'outland:1', 300_000).etaMs).toBeNull();
  tracker.observe(null, null, 181_000);
  expect(tracker.progress(40_300, 'outland:1', 182_000).etaMs).toBeNull();
  expect(tracker.progress(150_001, null, 182_000)).toMatchObject({ remaining: 0, etaMs: 0 });
});
