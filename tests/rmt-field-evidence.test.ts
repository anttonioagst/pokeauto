import { expect, it } from 'vitest';
import type { FarmSegment } from '../shared/farm';
import { rmtFieldEvidence } from '../electron/autopilot/rmt-field-evidence';

const now = Date.parse('2026-12-13T20:30:00Z');

it('keeps only selected Prey from the current seasonal day', () => {
  const automation = { prey: { dia: '2026-12-13', cartelas: [
    { pk: 246, lista: [246], bonus: 'spawn' },
    { pk: 247, lista: [247], bonus: 'captura' },
  ] } };
  expect(rmtFieldEvidence([], automation, now, now).prey).toEqual([{ speciesId: 246, bonus: 'spawn', minutesLeft: 30 }]);
  expect(rmtFieldEvidence([], automation, now, now + 30 * 60_000).prey).toEqual([]);
});

it('filters thin samples and leaves unconfirmed tier and ambiguous capture rates unknown', () => {
  const visit = {
    endedAt: now - 1000, activeMs: 10 * 60_000, coverage: 1,
    context: {
      slug: 'ancient_pupitar', area: 'outland', boosts: [],
      active: { pokemonId: 123, speciesId: 9, level: 360 },
      tier: { requested: 2, current: null, multiplier: 1.5 },
    },
    kills: { value: 100, by: 'event' },
    captures: { value: 2, by: 'event', ambiguous: true },
    wipes: { value: 0, by: 'event' },
  } as unknown as FarmSegment;
  const result = rmtFieldEvidence([visit, { ...visit, coverage: 0.5 }], null, now, now);
  expect(result.routeSamples).toHaveLength(1);
  expect(result.routeSamples[0]).toMatchObject({ killsPerHour: 600, capturesPerHour: null, wipes: 0, confirmedTier: null, dropMultiplier: null });
  expect(result.routeSamples[0]).not.toHaveProperty('pokemonId');
});
