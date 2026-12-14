import type { FarmContext, FarmCurrent, FarmSegment } from '../../shared/farm';
import { gainEnough } from './ranking';

export const OUTLAND_SAMPLE_MS = 30 * 60_000;
export const OUTLAND_TRIAL_MAX_MS = 45 * 60_000;
export const OUTLAND_ARRIVAL_MAX_MS = 2 * 60_000;

export interface ComparableXpFarm {
  key: string;
  xpPerHour: number;
  goldPerHour: number | null;
  killsPerHour: number | null;
}

export function comparableXpFarm(visit: FarmCurrent): ComparableXpFarm | null {
  const { context, activeMs, netXpPerHour, netGoldPerHour, killsPerHour, deathsPerHour } = visit;
  if (activeMs < OUTLAND_SAMPLE_MS || context.active?.pokemonId == null
    || netXpPerHour.status !== 'measured' || !Number.isFinite(netXpPerHour.value)
    || (netXpPerHour.value ?? 0) <= 0 || deathsPerHour.status !== 'measured' || deathsPerHour.value !== 0) return null;
  return {
    key: conditionsOf(context), xpPerHour: netXpPerHour.value!,
    goldPerHour: netGoldPerHour.status === 'measured' ? netGoldPerHour.value : null,
    killsPerHour: killsPerHour.status === 'measured' ? killsPerHour.value : null,
  };
}

function conditionsOf(context: FarmContext): string {
  return JSON.stringify([
    context.active?.pokemonId, context.active?.speciesId, context.seasonal?.effectId,
    context.team.map(m => [m.pokemonId, m.speciesId, m.role]),
    context.boosts.map(b => [b.id, b.multiplier]).sort(), context.automation.map(a => [a.id, a.on]).sort(),
  ]);
}

export function outlandWinsXp(baseline: ComparableXpFarm, trial: ComparableXpFarm): boolean {
  return baseline.key === trial.key && gainEnough(trial.xpPerHour, baseline.xpPerHour);
}

export function priorXpFarm(visits: readonly FarmSegment[], context: FarmContext, now: number) {
  if (context.active?.pokemonId == null) return null;
  const key = conditionsOf(context);
  let best: { slug: string; baseline: ComparableXpFarm } | null = null;
  for (const visit of visits) {
    const { slug, area } = visit.context;
    if (!slug || area !== 'hunt' || visit.endedAt === null || visit.endedAt > now
      || now - visit.endedAt > 2 * 60 * 60_000 || visit.deaths.value !== 0 || conditionsOf(visit.context) !== key) continue;
    const rate = visit.checkpoints.find(c => c.atActiveMin === 30)?.rates;
    const xp = rate?.netXpPerHour;
    if (!rate || xp?.status !== 'measured' || xp.value === null || !Number.isFinite(xp.value) || xp.value <= (best?.baseline.xpPerHour ?? 0)) continue;
    best = { slug, baseline: {
      key, xpPerHour: xp.value,
      goldPerHour: rate.netGoldPerHour.status === 'measured' ? rate.netGoldPerHour.value : null,
      killsPerHour: rate.killsPerHour.status === 'measured' ? rate.killsPerHour.value : null,
    } };
  }
  return best;
}
