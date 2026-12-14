import type { Counter, FarmSegment } from '../../shared/farm';
import { chaveDoDiaSazonal } from '../automation/game-rules';
import { preyCards } from '../automation/progression';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function measured(counter: Counter): number | null {
  return !counter.ambiguous && (counter.by === 'event' || counter.by === 'counter-delta')
    ? counter.value : null;
}

export function rmtFieldEvidence(visits: readonly FarmSegment[], automation: unknown, now: number, serverNow: number) {
  const day = chaveDoDiaSazonal(serverNow);
  const nextReset = Date.parse(day + 'T21:00:00Z');
  const preyMinutesLeft = Math.max(0, Math.floor((nextReset - serverNow) / MINUTE));
  const prey = preyCards(automation, day).flatMap(card => {
    if (!card.pk || !card.bonus || !['dano', 'defesa', 'captura', 'spawn'].includes(card.bonus)) return [];
    return [{ speciesId: card.pk, bonus: card.bonus, minutesLeft: preyMinutesLeft }];
  });
  const routeSamples = visits
    .filter(visit => visit.endedAt !== null && visit.endedAt <= now && now - visit.endedAt < 24 * HOUR &&
      visit.activeMs >= 10 * MINUTE && (visit.coverage ?? 0) >= 0.8 &&
      (visit.context.area === 'hunt' || visit.context.area === 'outland'))
    .sort((a, b) => b.endedAt! - a.endedAt!)
    .slice(0, 6)
    .map(visit => {
      const rate = (counter: Counter) => {
        const count = measured(counter);
        return count === null ? null : Math.round(count * HOUR / visit.activeMs);
      };
      const tier = visit.context.tier;
      return {
        slug: visit.context.slug, area: visit.context.area, activeMinutes: Math.floor(visit.activeMs / MINUTE),
        activeSpeciesId: visit.context.active?.speciesId ?? null, activeLevel: visit.context.active?.level ?? null,
        killsPerHour: rate(visit.kills), capturesPerHour: rate(visit.captures),
        wipes: measured(visit.wipes), confirmedTier: tier?.current ?? null,
        dropMultiplier: tier?.current != null ? tier.multiplier : null,
        bonuses: visit.context.boosts.map(boost => boost.kind),
      };
    });
  return { prey, routeSamples };
}
