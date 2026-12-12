// F6 · FarmView parts that come from F3 (decision, tier), F4 (prices) and F5 (projections, boss, reserves, upgrades).
//
// Pure assembly over plain inputs: the runtime hands in what it already read. Every block is isolated, so a fault in
// one (bad catalog, odd price) leaves the others and the measurement untouched. No block sends, buys or lists.
import { FARM_LIMITS, FARM_RULES_VERSION, unavailable } from '../../../shared/farm';
import type {
  BossScenario, Counter, Currency, DropProjection, FarmCurrent, FarmHistoryV1, FarmSegment, PriceEvidence, PriceEvidenceFn, Reading,
  ReserveView, RouteDecision, ShinyView, TierEvidence, UpgradeScenario, VerifiedMarketRules,
} from '../../../shared/farm';
import { netForLot } from '../../market/farm-rules';
import { capPriceEvidence } from '../../market/farm-price';
import { BRONZE_BOSS_TOKEN_ID, compareBossDetailed, projectDropsDetailed } from '../projections';
import { adviseUpgradesDetailed, reserveXpDetailed } from '../advice';

export interface FarmExtrasInput {
  /** Local clock and server clock (local − skew). */
  now: number;
  serverNow: number;
  current: FarmCurrent | null;
  history: FarmHistoryV1;
  decision?: (() => RouteDecision) | null;
  tier?: (() => TierEvidence) | null;
  shinyTargetId: number | null;
  /** Verified market rules; null = prices capability off (no price, no projection value). */
  rules: VerifiedMarketRules | null;
  priceFn: PriceEvidenceFn | null;
  /** Currencies priced per asset (gold by default; Gems only with observed support). */
  priceCurrencies?: readonly Currency[];
  /** Bronze Boss Token stock read from state (null = unknown). */
  tokenStock: number | null;
  /** Lot sizes pre-computed for the boss sale alternative (the renderer only filters them). */
  bossLots?: readonly number[];
}

export interface FarmExtras {
  decision: RouteDecision | null;
  tier: TierEvidence | null;
  shiny: ShinyView | null;
  projections: DropProjection[];
  prices: PriceEvidence[];
  boss: BossScenario[];
  reserves: ReserveView | null;
  upgrades: UpgradeScenario[];
}

export const EMPTY_EXTRAS: FarmExtras = Object.freeze({ decision: null, tier: null, shiny: null, projections: [], prices: [], boss: [], reserves: null, upgrades: [] }) as FarmExtras;

/** Lots pre-computed for the token sale alternative when the stock is unknown. */
export const DEFAULT_BOSS_LOTS = [1, 5, 10] as const;

function safe<T>(fallback: T, fn: () => T, faults: string[], name: string): T {
  try { return fn(); } catch { faults.push(name); return fallback; }
}

/** The open segment of this snapshot (the one `current` describes), with its raw counters. */
export function openSegment(h: FarmHistoryV1, current: FarmCurrent | null): FarmSegment | null {
  if (!current) return null;
  for (let i = h.segments.length - 1; i >= 0; i--) if (h.segments[i].segmentId === current.segmentId) return h.segments[i];
  return null;
}

function activeXpPerKill(seg: FarmSegment | null): Reading {
  const kills = seg?.kills.value ?? null;
  const xp = seg?.xp.active.value ?? null;
  if (!seg || kills === null || xp === null) return unavailable('xp', 'not-observed', 'XP do ativo por abate não lido');
  if (kills <= 0) return unavailable('xp', 'short-sample', 'nenhum abate na leitura');
  return { value: xp / kills, unit: 'xp', source: 'event', status: seg.xp.active.ambiguous || seg.kills.ambiguous ? 'partial' : 'measured', ...(seg.xp.active.ambiguous || seg.kills.ambiguous ? { gap: 'no-stable-id' as const } : {}), version: FARM_RULES_VERSION };
}

const none: Counter = { value: null, by: 'none' };

function shinyView(input: FarmExtrasInput, seg: FarmSegment | null): ShinyView | null {
  const ctx = input.current?.context ?? null;
  if (!ctx && input.shinyTargetId === null) return null;
  const autoBall = ctx?.automation.filter((a) => /^autoBall/i.test(a.id)) ?? [];
  const lure = ctx ? ctx.boosts.some((b) => b.kind === 'lure') : null;
  return {
    targetId: input.shinyTargetId,
    // Eligible kills need the species weights of the route: not demonstrated, so never inferred from total kills.
    eligibleKillsPerHour: unavailable('kills/h', 'no-catalog', 'pesos de espécie da rota não comprovados'),
    seen: seg?.shiny.seen ?? none, attempts: seg?.shiny.attempts ?? none, caught: seg?.shiny.caught ?? none,
    ball: { itemId: null, stock: null },
    autoCatch: autoBall.length ? autoBall.some((a) => a.on === true) : null,
    lure: ctx ? lure : null,
    appearChance: unavailable('pct', 'no-odds', 'chance de aparição não publicada'),
    captureChance: unavailable('pct', 'no-odds', 'chance de captura do shiny não publicada'),
    gap: 'no-odds',
  };
}

/** Assets priced for the view: drops seen in this reading, then the boss token. Two currencies stay two rows. */
function priceAssets(current: FarmCurrent | null): number[] {
  const ids = (current?.drops ?? []).map((d) => d.itemId);
  if (!ids.includes(BRONZE_BOSS_TOKEN_ID)) ids.push(BRONZE_BOSS_TOKEN_ID);
  return ids.slice(0, FARM_LIMITS.maxPriceEvidence);
}

export function buildFarmExtras(input: FarmExtrasInput): { extras: FarmExtras; faults: string[] } {
  const faults: string[] = [];
  const seg = openSegment(input.history, input.current);
  const decision = input.decision ? safe<RouteDecision | null>(null, input.decision, faults, 'decision') : null;
  const tier = input.tier ? safe<TierEvidence | null>(null, input.tier, faults, 'tier') : null;
  const rules = input.rules;
  const currencies: readonly Currency[] = rules ? input.priceCurrencies ?? ['gold'] : [];
  const prices = rules && input.priceFn ? safe<PriceEvidence[]>([], () => {
    const out: PriceEvidence[] = [];
    for (const id of priceAssets(input.current)) for (const currency of currencies) {
      out.push(input.priceFn!({ asset: { kind: 'item', id }, currency, filters: {}, rules, now: input.now, lotQty: null }));
    }
    return capPriceEvidence(out);
  }, faults, 'prices') : [];
  const current = input.current;
  const projections = current ? safe<DropProjection[]>([], () => projectDropsDetailed({
    killsPerHour: current.killsPerHour, rules: [], observed: current.drops, observedMs: current.activeMs, lotQty: {},
    netForLot, rulesVersion: FARM_RULES_VERSION, prices, marketRules: rules, now: input.serverNow,
    tier: current.context.tier, boosts: current.context.boosts,
  }).slice(0, FARM_LIMITS.maxProjections), faults, 'projections') : [];
  const lots = [...new Set([...(input.bossLots ?? DEFAULT_BOSS_LOTS), ...(input.tokenStock && input.tokenStock > 0 ? [input.tokenStock] : [])])]
    .filter((q) => Number.isSafeInteger(q) && q > 0).slice(0, FARM_LIMITS.maxLotOptions);
  const boss = safe<BossScenario[]>([], () => compareBossDetailed({
    tokenItemId: BRONZE_BOSS_TOKEN_ID, quantity: input.tokenStock && input.tokenStock > 0 ? input.tokenStock : null,
    observed: input.history.bossObservations, prices, nowServerTs: input.serverNow, netForLot,
    marketRules: rules, stock: input.tokenStock, lotQuantities: lots, rotation: 'unknown',
    ...(current ? { farmNetPerHour: { gold: current.netGoldPerHour } } : {}),
  }).slice(0, FARM_LIMITS.maxBossScenarios), faults, 'boss');
  const reserves = current ? safe<ReserveView | null>(null, () => reserveXpDetailed({
    activeXpPerKill: activeXpPerKill(seg), team: current.context.team, measured: current.xp.reserves,
  }), faults, 'reserves') : null;
  const upgrades = safe<UpgradeScenario[]>([], () => adviseUpgradesDetailed({ current, budget: {}, options: [] }).scenarios, faults, 'upgrades');
  return { extras: { decision, tier, shiny: shinyView(input, seg), projections, prices, boss, reserves, upgrades }, faults };
}
