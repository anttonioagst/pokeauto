// F6 · Persisted farm history hygiene.
//
// Everything that crosses disk (AccountRecord.farmHistory) is rebuilt field by field from a whitelist: unknown keys
// (including anything that looks like a token, nick or raw packet) never survive a load or a save. Lists are capped
// by FARM_LIMITS and the whole document by maxFarmHistoryBytes, oldest first. Invalid documents become null, never
// an exception: a damaged history must not block the account from loading.
import { CURRENCIES, FARM_LIMITS, FARM_RULES_VERSION } from '../../../shared/farm';
import type {
  BoostEffect, BossObservation, Counter, DropTally, FamilyCost, FarmArea, FarmCheckpoint, FarmContext, FarmHistoryV1,
  FarmSegment, FarmVisitSummary, GapCode, MemberXp, Money, Reading, ReadingSource, ReadingStatus, ReadingUnit, SegmentCloseReason,
  SegmentOpenReason, TeamMember, TierEvidence,
} from '../../../shared/farm';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null);
/** Short identifiers only (visit/segment ids, slugs, boost ids). Longer strings are dropped, never truncated into a new id. */
const ident = (v: unknown, max = 64): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max && /^[\w.:\-]+$/.test(v) ? v : null);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v.slice(0, FARM_LIMITS.maxReasonChars) : undefined);

const UNITS: readonly ReadingUnit[] = [
  'xp', 'xp/h', 'gold', 'gold/h', 'orb', 'orb/h', 'diamonds', 'diamonds/h', 'kills', 'kills/h', 'deaths', 'deaths/h', 'units', 'units/h',
  'attempts', 'count', 'ms', 'min', 'pct', 'ratio', 'level',
];
const SOURCES: readonly ReadingSource[] = ['event', 'counter', 'state', 'catalog', 'sale', 'average', 'ask', 'npc', 'manual', 'derived', 'fixture', 'none'];
const STATUSES: readonly ReadingStatus[] = ['measured', 'estimated', 'partial', 'unavailable'];
const GAPS: readonly GapCode[] = [
  'not-observed', 'no-stable-id', 'ambiguous-interval', 'short-sample', 'no-checkpoint', 'unknown-cost', 'no-price', 'stale-price', 'no-link',
  'no-odds', 'no-catalog', 'no-team', 'unknown-rotation', 'unsupported-query', 'invalid-input', 'below-requirement', 'budget-zero',
  'mixed-currency', 'conflict',
];
const AREAS: readonly FarmArea[] = ['hunt', 'outland', 'safari', 'tower', 'boss', 'center'];
const OPEN: readonly SegmentOpenReason[] = ['arrival', 'return', 'reset', 'context-change', 'restore'];
const CLOSE: readonly SegmentCloseReason[] = ['left', 'reset', 'interrupted', 'disconnected', 'mode-change', 'center', 'other-area', 'idle', 'open'];
const BY: readonly Counter['by'][] = ['event', 'counter-delta', 'inferred', 'none'];
const TALLY_BY: readonly DropTally['by'][] = ['event', 'counter-delta', 'inferred'];
const BOOST_KINDS: readonly BoostEffect['kind'][] = ['xp', 'gold', 'loot', 'lure', 'shiny', 'capture', 'event', 'seasonal', 'other'];

export function cleanReading(v: unknown, fallbackUnit: ReadingUnit): Reading {
  if (!isObj(v)) return { value: null, unit: fallbackUnit, source: 'none', status: 'unavailable', gap: 'not-observed' };
  const unit = oneOf(v.unit, UNITS) ?? fallbackUnit;
  const status = oneOf(v.status, STATUSES) ?? 'unavailable';
  const value = status === 'unavailable' ? null : fin(v.value);
  const out: Reading = { value, unit, source: oneOf(v.source, SOURCES) ?? 'none', status: value === null && status !== 'unavailable' ? 'unavailable' : status };
  const gap = oneOf(v.gap, GAPS);
  if (gap) out.gap = gap;
  else if (out.status === 'unavailable' || out.status === 'partial') out.gap = 'not-observed';
  const reason = text(v.reason);
  if (reason) out.reason = reason;
  const asOf = fin(v.asOf);
  if (asOf !== null) out.asOf = asOf;
  const version = ident(v.version, 48);
  if (version) out.version = version;
  if (v.shortSample === true) out.shortSample = true;
  const quality = oneOf(v.quality, ['high', 'medium', 'low'] as const);
  if (quality) out.quality = quality;
  return out;
}

function cleanCounter(v: unknown): Counter {
  if (!isObj(v)) return { value: null, by: 'none' };
  const value = fin(v.value);
  const out: Counter = { value, by: value === null ? 'none' : oneOf(v.by, BY) ?? 'none' };
  if (v.ambiguous === true) out.ambiguous = true;
  return out;
}

function cleanMoney(v: unknown): Money {
  const out: Money = {};
  if (!isObj(v)) return out;
  for (const c of CURRENCIES) {
    if (!(c in v)) continue;
    const n = v[c];
    if (n === null) out[c] = null;
    else if (fin(n) !== null) out[c] = n as number;
  }
  return out;
}

function cleanTally(v: unknown): DropTally | null {
  if (!isObj(v)) return null;
  const itemId = int(v.itemId);
  const qty = fin(v.qty);
  const by = oneOf(v.by, TALLY_BY);
  return itemId === null || qty === null || qty < 0 || !by ? null : { itemId, qty, by };
}

function cleanMember(v: unknown): TeamMember | null {
  if (!isObj(v)) return null;
  const role = oneOf(v.role, ['active', 'reserve'] as const);
  if (!role) return null;
  return { pokemonId: int(v.pokemonId), speciesId: int(v.speciesId), level: fin(v.level), eligible: typeof v.eligible === 'boolean' ? v.eligible : null, role };
}

function cleanMemberXp(v: unknown): MemberXp | null {
  if (!isObj(v)) return null;
  const role = oneOf(v.role, ['active', 'reserve'] as const);
  const by = oneOf(v.by, TALLY_BY);
  if (!role || !by) return null;
  return { pokemonId: int(v.pokemonId), speciesId: int(v.speciesId), role, xp: fin(v.xp), by };
}

function cleanTier(v: unknown): TierEvidence | null {
  if (!isObj(v)) return null;
  const out: TierEvidence = {
    current: int(v.current), allowedMax: int(v.allowedMax), nextLevel: fin(v.nextLevel), multiplier: fin(v.multiplier),
    source: oneOf(v.source, SOURCES) ?? 'none', baseKnown: v.baseKnown === true,
  };
  if ('requested' in v) out.requested = int(v.requested);
  const asOf = fin(v.asOf);
  if (asOf !== null) out.asOf = asOf;
  return out;
}

function cleanBoost(v: unknown): BoostEffect | null {
  if (!isObj(v)) return null;
  const id = ident(v.id);
  const kind = oneOf(v.kind, BOOST_KINDS);
  return !id || !kind ? null : { id, kind, multiplier: fin(v.multiplier), expiresAt: fin(v.expiresAt), source: oneOf(v.source, SOURCES) ?? 'none' };
}

const list = <T>(v: unknown, map: (x: unknown) => T | null, max: number): T[] => {
  const out: T[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    if (out.length >= max) break;
    const y = map(x);
    if (y !== null) out.push(y);
  }
  return out;
};

export function cleanContext(v: unknown, accountId: string): FarmContext {
  const c = isObj(v) ? v : {};
  const seasonal = isObj(c.seasonal) ? { effectId: ident(c.seasonal.effectId), dayKey: ident(c.seasonal.dayKey, 32) } : null;
  return {
    accountId,
    slug: ident(c.slug),
    area: oneOf(c.area, AREAS),
    trainerLevel: fin(c.trainerLevel),
    active: cleanMember(c.active),
    team: list(c.team, cleanMember, FARM_LIMITS.maxTeamMembers),
    tier: cleanTier(c.tier),
    boosts: list(c.boosts, cleanBoost, 16),
    seasonal,
    automation: list(c.automation, (a) => (isObj(a) && ident(a.id) ? { id: ident(a.id)!, on: typeof a.on === 'boolean' ? a.on : null } : null), 16),
    ruleVersion: ident(c.ruleVersion, 48) ?? FARM_RULES_VERSION,
  };
}

function cleanFamily(v: unknown): FamilyCost {
  const f = isObj(v) ? v : {};
  return { units: cleanCounter(f.units), cost: fin(f.cost), unknownCost: f.unknownCost !== false || fin(f.cost) === null };
}

function cleanCheckpoint(v: unknown): FarmCheckpoint | null {
  if (!isObj(v)) return null;
  const atActiveMin = fin(v.atActiveMin);
  const at = fin(v.at);
  if (atActiveMin === null || at === null || !FARM_LIMITS.checkpointMinutes.includes(atActiveMin)) return null;
  const r = isObj(v.rates) ? v.rates : {};
  return {
    atActiveMin, at,
    rates: {
      xpPerHour: cleanReading(r.xpPerHour, 'xp/h'), netXpPerHour: cleanReading(r.netXpPerHour, 'xp/h'),
      goldPerHour: cleanReading(r.goldPerHour, 'gold/h'), netGoldPerHour: cleanReading(r.netGoldPerHour, 'gold/h'),
      killsPerHour: cleanReading(r.killsPerHour, 'kills/h'),
    },
  };
}

export function cleanSegment(v: unknown, accountId: string): FarmSegment | null {
  if (!isObj(v)) return null;
  const visitId = ident(v.visitId);
  const segmentId = ident(v.segmentId);
  const startedAt = fin(v.startedAt);
  const activeMs = fin(v.activeMs);
  const downtimeMs = fin(v.downtimeMs);
  const endedAt = v.endedAt === null ? null : fin(v.endedAt);
  if (!visitId || !segmentId || startedAt === null || activeMs === null || activeMs < 0 || downtimeMs === null || downtimeMs < 0) return null;
  if (v.endedAt !== null && endedAt === null) return null;
  const xp = isObj(v.xp) ? v.xp : {};
  const shiny = isObj(v.shiny) ? v.shiny : {};
  const costs = isObj(v.costs) ? v.costs : {};
  const coverage = fin(v.coverage);
  return {
    visitId, segmentId,
    openReason: oneOf(v.openReason, OPEN) ?? 'restore',
    closeReason: oneOf(v.closeReason, CLOSE) ?? (endedAt === null ? 'open' : 'interrupted'),
    startedAt, endedAt, activeMs, downtimeMs,
    coverage: coverage === null ? null : Math.min(1, Math.max(0, coverage)),
    context: cleanContext(v.context, accountId),
    kills: cleanCounter(v.kills), deaths: cleanCounter(v.deaths), wipes: cleanCounter(v.wipes), captures: cleanCounter(v.captures),
    shiny: { seen: cleanCounter(shiny.seen), caught: cleanCounter(shiny.caught), attempts: cleanCounter(shiny.attempts) },
    xp: {
      trainer: cleanCounter(xp.trainer), active: cleanCounter(xp.active),
      reserves: list(xp.reserves, cleanMemberXp, FARM_LIMITS.maxReserves),
      lostToDeaths: cleanCounter(xp.lostToDeaths),
    },
    income: cleanMoney(v.income),
    costs: { ball: cleanFamily(costs.ball), heal: cleanFamily(costs.heal), revive: cleanFamily(costs.revive) },
    drops: list(v.drops, cleanTally, FARM_LIMITS.maxDropsPerSegment),
    sales: cleanMoney(v.sales),
    checkpoints: list(v.checkpoints, cleanCheckpoint, FARM_LIMITS.maxCheckpointsPerSegment),
    gaps: [...new Set(list(v.gaps, (g) => oneOf(g, GAPS), GAPS.length))],
  };
}

function cleanSummary(v: unknown): FarmVisitSummary | null {
  if (!isObj(v)) return null;
  const visitId = ident(v.visitId);
  const startedAt = fin(v.startedAt);
  const endedAt = fin(v.endedAt);
  const activeMs = fin(v.activeMs);
  const segments = int(v.segments);
  if (!visitId || startedAt === null || endedAt === null || activeMs === null || segments === null) return null;
  return {
    visitId, slug: ident(v.slug), startedAt, endedAt, activeMs, segments,
    xpPerHour: cleanReading(v.xpPerHour, 'xp/h'), netGoldPerHour: cleanReading(v.netGoldPerHour, 'gold/h'), killsPerHour: cleanReading(v.killsPerHour, 'kills/h'),
  };
}

function cleanBoss(v: unknown): BossObservation | null {
  if (!isObj(v)) return null;
  const at = fin(v.at);
  if (at === null) return null;
  return {
    editionKey: ident(v.editionKey, 32), bossLevel: fin(v.bossLevel), at,
    drops: list(v.drops, cleanTally, FARM_LIMITS.maxDropsPerSegment), tokensObserved: fin(v.tokensObserved),
  };
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));

/**
 * Whitelisted, capped copy of a stored history. `origin: 'fixture'` is refused for a live account (fixtures never
 * become measured data). Returns null when nothing usable is left.
 */
export function sanitizeFarmHistory(raw: unknown, accountId: string): FarmHistoryV1 | null {
  if (!isObj(raw) || raw.v !== 1 || raw.origin !== 'live') return null;
  const updatedAt = fin(raw.updatedAt);
  if (updatedAt === null) return null;
  const seen = new Set<string>();
  const segments = list(raw.segments, (s) => {
    const seg = cleanSegment(s, accountId);
    if (!seg || seen.has(seg.segmentId)) return null;
    seen.add(seg.segmentId);
    return seg;
  }, 4 * FARM_LIMITS.maxClosedSegments).sort((a, b) => a.startedAt - b.startedAt).slice(-FARM_LIMITS.maxClosedSegments);
  const out: FarmHistoryV1 = {
    v: 1, origin: 'live', segments,
    summaries: list(raw.summaries, cleanSummary, 4 * FARM_LIMITS.maxVisitSummaries).slice(-FARM_LIMITS.maxVisitSummaries),
    bossObservations: list(raw.bossObservations, cleanBoss, 4 * FARM_LIMITS.maxBossObservations).sort((a, b) => a.at - b.at).slice(-FARM_LIMITS.maxBossObservations),
    updatedAt,
  };
  return fitHistory(out);
}

/** Byte budget: drop the oldest segments, then summaries, then boss observations, until it fits. */
export function fitHistory(h: FarmHistoryV1): FarmHistoryV1 {
  if (bytes(h) <= FARM_LIMITS.maxFarmHistoryBytes) return h;
  const out: FarmHistoryV1 = { ...h, segments: [...h.segments], summaries: [...h.summaries], bossObservations: [...h.bossObservations] };
  while (bytes(out) > FARM_LIMITS.maxFarmHistoryBytes) {
    if (out.segments.length > 1) out.segments.shift();
    else if (out.summaries.length) out.summaries.shift();
    else if (out.bossObservations.length) out.bossObservations.shift();
    else if (out.segments.length) out.segments.shift();
    else break;
  }
  return out;
}

export const historyBytes = bytes;
