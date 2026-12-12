// Fixtures determinísticas do contrato de farm (F1). Importáveis por F2–F8:
//   import { ... } from './farm-f1-fixtures';
//
// Tudo aqui é FICTÍCIO (`FIXTURE_MARK`). Nada vem de conta, rede ou arquivo real, e nada aqui é regra do servidor:
// nomes de campo e números existem só para exercitar o contrato interno. Cada fábrica devolve objetos novos
// (sem estado compartilhado entre chamadas), sem relógio, sorteio nem I/O, e sem segredos (nenhum token, sessão ou
// nome de negociante).
import type {
  AccountRecord, AccountView, AutopilotConfig, MarketWorth,
} from '../shared/types';
import {
  FARM_RULES_VERSION, FARM_SCHEMA_VERSION, measured, unavailable,
} from '../shared/farm';
import type {
  BossObservation, BossScenario, Counter, DropProjection, DropRule, FamilyCost, FarmCheckpoint, FarmClock,
  FarmComparison, FarmContext, FarmCurrent, FarmEvent, FarmHistoryV1, FarmRawBatch, FarmSegment, FarmView,
  GapCode, LotOption, MemberXp, Money, PriceEvidence, Reading, ReserveView, RouteDecision, RouteRow, TeamMember,
  TierEvidence, UpgradeScenario, VerifiedMarketRules,
} from '../shared/farm';

/** Marca e versão de todo dado fictício. Teste: nenhum objeto exportado pode perder este selo. */
export const FIXTURE_VERSION = 'farm-f1-fixtures-v1' as const;
export const FIXTURE_MARK = { fictional: true as const, fixtureVersion: FIXTURE_VERSION, ruleVersion: FARM_RULES_VERSION, schema: FARM_SCHEMA_VERSION };
export const FIXTURE_BASE_COMMIT = '62708cf';

/** 2026-12-11T12:00:00Z. Relógio de parede fixo; nenhuma fábrica lê o relógio real. */
export const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
export const MIN = 60_000;
export const HOUR = 3_600_000;

/** Relógio falso com avanço manual. `set` permite pular para trás (skew). */
export function makeClock(start = T0): FarmClock & { advance(ms: number): number; set(ms: number): void } {
  let t = start;
  return { now: () => t, advance(ms) { t += ms; return t; }, set(ms) { t = ms; } };
}

// ── Identificadores fictícios ────────────────────────────────────────────────────────────────────
export const FX_ACCOUNT_IDS = ['fx-main', 'fx-alt1', 'fx-alt2', 'fx-alt3'] as const;
export const FX_SLUGS = { a: 'fx-route-a', b: 'fx-route-b', outland: 'fx-outland-1' } as const;
export const FX_ITEM = { ball: 9001, potion: 9002, revive: 9003, drop: 7001, stone: 7002, bossToken: 70000 } as const;
export const FX_SPECIES = { target: 9101, other: 9102, reserve: 9103 } as const;

// ── Conta ────────────────────────────────────────────────────────────────────────────────────────
export function makeAutopilotConfig(over: Partial<AutopilotConfig> = {}): AutopilotConfig {
  return {
    mode: 'manual', starter: null, manageAuto: false,
    auto: { autoBallAteCapturar: false, autoBallSemParar: false, autoPotion: false, autoRevive: false, ballIds: [] },
    autoRestock: { enabled: false, minPotions: 0, minRevives: 0, qty: 0 },
    benchmarkSec: 90, lockMin: 20, cooldownSec: 60, quarantineMin: 30, wipesToQuarantine: 2,
    ...over,
  };
}

/** Conta antiga: nenhum campo do contrato novo, sem `objective`. É o formato já gravado em disco. */
export function makeOldAccount(id: string = FX_ACCOUNT_IDS[0]): AccountRecord {
  return { id, label: 'Fixture antiga', mode: 'light', active: true, autopilot: makeAutopilotConfig(), createdAt: T0 };
}

/** Conta nova: objetivo drops, alvo shiny e histórico mínimo. */
export function makeNewAccount(id: string = FX_ACCOUNT_IDS[0]): AccountRecord {
  return {
    id, label: 'Fixture nova', mode: 'light', active: true,
    autopilot: makeAutopilotConfig({ mode: 'full', objective: 'drops', shinyTargetId: FX_SPECIES.target }),
    farmHistory: makeFarmHistory(id), createdAt: T0,
  };
}

/** Quatro contas: a principal em XP e três alts em drops, ids distintos, mesmos slugs e itens (corrida de ID). */
export function makeFourAccounts(): AccountRecord[] {
  return FX_ACCOUNT_IDS.map((id, i) => ({
    id, label: `Fixture ${i + 1}`, mode: 'light' as const, active: true,
    autopilot: makeAutopilotConfig(i === 0 ? { objective: 'xp' } : { mode: 'full', objective: 'drops' }),
    farmHistory: makeFarmHistory(id), createdAt: T0,
  }));
}

// ── Peças básicas ────────────────────────────────────────────────────────────────────────────────
export const counter = (value: number | null, by: Counter['by'] = 'event', ambiguous?: boolean): Counter =>
  ambiguous === undefined ? { value, by } : { value, by, ambiguous };

export const familyCost = (units: number | null, cost: number | null, unknownCost = false): FamilyCost =>
  ({ units: counter(units), cost, unknownCost });

export function makeTier(over: Partial<TierEvidence> = {}): TierEvidence {
  return { current: 3, allowedMax: 5, nextLevel: 150, multiplier: 2, source: 'fixture', baseKnown: true, asOf: T0, ...over };
}

export function makeMember(role: TeamMember['role'], over: Partial<TeamMember> = {}): TeamMember {
  return { pokemonId: role === 'active' ? 1 : 2, speciesId: FX_SPECIES.other, level: 60, eligible: true, role, ...over };
}

export function makeContext(accountId: string = FX_ACCOUNT_IDS[0], over: Partial<FarmContext> = {}): FarmContext {
  return {
    accountId, slug: FX_SLUGS.a, area: 'hunt', trainerLevel: 80,
    active: makeMember('active'), team: [makeMember('active'), makeMember('reserve', { pokemonId: 3 })],
    tier: makeTier(), boosts: [{ id: 'fx-xp-boost', kind: 'xp', multiplier: 1.5, expiresAt: T0 + 2 * HOUR, source: 'fixture' }],
    seasonal: { effectId: null, dayKey: '2026-12-11' }, automation: [{ id: 'auto-ball', on: true }, { id: 'lure', on: null }],
    ruleVersion: FARM_RULES_VERSION, ...over,
  };
}

const rate = (value: number | null, unit: Reading['unit']): Reading =>
  value === null ? unavailable(unit, 'not-observed') : measured(value, unit, 'fixture', { version: FIXTURE_VERSION });

export function makeCheckpoint(atActiveMin: 30 | 60, over: Partial<FarmCheckpoint['rates']> = {}): FarmCheckpoint {
  return {
    atActiveMin, at: T0 + atActiveMin * MIN,
    rates: {
      xpPerHour: rate(120_000, 'xp/h'), netXpPerHour: rate(115_000, 'xp/h'), goldPerHour: rate(40_000, 'gold/h'),
      netGoldPerHour: rate(34_000, 'gold/h'), killsPerHour: rate(600, 'kills/h'), ...over,
    },
  };
}

export function makeSegment(over: Partial<FarmSegment> = {}): FarmSegment {
  const accountId = over.context?.accountId ?? FX_ACCOUNT_IDS[0];
  return {
    visitId: 'fx-visit-1', segmentId: 'fx-seg-1', openReason: 'arrival', closeReason: 'left',
    startedAt: T0, endedAt: T0 + 35 * MIN, activeMs: 30 * MIN, downtimeMs: 2 * MIN, coverage: 0.95,
    context: makeContext(accountId),
    kills: counter(300), deaths: counter(0), wipes: counter(0), captures: counter(12),
    shiny: { seen: counter(0), caught: counter(0), attempts: counter(0) },
    xp: {
      trainer: counter(60_000), active: counter(40_000),
      reserves: [makeMemberXp('reserve', 2_000)], lostToDeaths: counter(0),
    },
    income: { gold: 17_000 },
    costs: { ball: familyCost(12, 2_400), heal: familyCost(0, 0), revive: familyCost(null, null, true) },
    drops: [{ itemId: FX_ITEM.drop, qty: 3, by: 'event' }],
    sales: { gold: 0 },
    checkpoints: [makeCheckpoint(30)],
    gaps: [],
    ...over,
  };
}

export function makeMemberXp(role: MemberXp['role'], xp: number | null): MemberXp {
  return { pokemonId: role === 'active' ? 1 : 3, speciesId: FX_SPECIES.reserve, role, xp, by: 'event' };
}

/** Visitas A/B/A: rota A, depois B, depois A de novo. Três visitas distintas, A não é fundida com A. */
export function makeVisitsABA(accountId: string = FX_ACCOUNT_IDS[0]): FarmSegment[] {
  const ctx = (slug: string) => makeContext(accountId, { slug });
  return [
    makeSegment({ visitId: 'fx-visit-a1', segmentId: 'fx-seg-a1', startedAt: T0, endedAt: T0 + 40 * MIN, activeMs: 35 * MIN, context: ctx(FX_SLUGS.a), closeReason: 'left', checkpoints: [makeCheckpoint(30)] }),
    makeSegment({ visitId: 'fx-visit-b', segmentId: 'fx-seg-b', openReason: 'arrival', startedAt: T0 + 40 * MIN, endedAt: T0 + 80 * MIN, activeMs: 36 * MIN, context: ctx(FX_SLUGS.b), closeReason: 'left',
      kills: counter(420), checkpoints: [makeCheckpoint(30, { xpPerHour: rate(150_000, 'xp/h'), killsPerHour: rate(700, 'kills/h') })] }),
    makeSegment({ visitId: 'fx-visit-a2', segmentId: 'fx-seg-a2', openReason: 'return', startedAt: T0 + 80 * MIN, endedAt: null, activeMs: 10 * MIN, context: ctx(FX_SLUGS.a), closeReason: 'open', checkpoints: [] }),
  ];
}

export function makeBossObservations(): BossObservation[] {
  return [
    { editionKey: null, bossLevel: null, at: T0, drops: [{ itemId: FX_ITEM.stone, qty: 1, by: 'event' }], tokensObserved: 2 },
    { editionKey: '2026-12-11@18h', bossLevel: 650, at: T0 + 4 * HOUR, drops: [], tokensObserved: null },
  ];
}

export function makeFarmHistory(accountId: string = FX_ACCOUNT_IDS[0]): FarmHistoryV1 {
  return {
    v: 1, origin: 'fixture', segments: makeVisitsABA(accountId).filter((s) => s.endedAt !== null),
    summaries: [{ visitId: 'fx-visit-old', slug: FX_SLUGS.a, startedAt: T0 - 3 * HOUR, endedAt: T0 - 2 * HOUR, activeMs: 50 * MIN, segments: 1,
      xpPerHour: rate(110_000, 'xp/h'), netGoldPerHour: rate(30_000, 'gold/h'), killsPerHour: rate(null, 'kills/h') }],
    bossObservations: makeBossObservations(), updatedAt: T0,
  };
}

// ── Eventos ──────────────────────────────────────────────────────────────────────────────────────
const base = (order: number, over: Partial<FarmEvent> = {}) =>
  ({ receivedAt: T0 + order * 10, batchId: 'fx-batch-1', order, generation: 1, ...over });

/**
 * Lote misto: kill em A, chegada confirmada em B e kill em B no MESMO pacote. O primeiro kill pertence a A,
 * não ao último slug do lote. Dois kills idênticos legítimos e um sem ID também aparecem.
 */
export function makeMixedBatch(): FarmEvent[] {
  return [
    { ...base(0, { id: 'fx-e1' }), kind: 'combat', outcome: 'kill', slug: FX_SLUGS.a, xp: { trainer: 100, active: 70 }, gold: 50 },
    { ...base(1, { id: 'fx-e2' }), kind: 'arrival-confirmed', slug: FX_SLUGS.b, tier: 3, origin: 'echo' },
    { ...base(2, { id: 'fx-e3' }), kind: 'combat', outcome: 'kill', slug: FX_SLUGS.b, xp: { trainer: 100, active: 70 }, gold: 50 },
    { ...base(3), kind: 'combat', outcome: 'kill', slug: FX_SLUGS.b, xp: { trainer: 100, active: 70 }, gold: 50 },
    { ...base(4, { id: 'fx-e5' }), kind: 'move', moveKind: 'sale', money: { gold: 1_000 }, itemId: FX_ITEM.drop, qty: 1 },
  ];
}

/** Lote cru opaco: o conteúdo é só um marcador. Nenhum parser é exercitado por este contrato. */
export function makeRawBatch(n = 3): FarmRawBatch {
  return { batchId: 'fx-batch-1', receivedAt: T0, generation: 1, messages: Array.from({ length: n }, (_, i) => ({ fixture: true, n: i })) };
}

// ── Catálogo, regras e preços ────────────────────────────────────────────────────────────────────
export interface FixtureCatalog {
  mark: typeof FIXTURE_MARK;
  hunts: { slug: string; name: string; area: 'hunt' | 'outland'; minLevel: number; mobLevel: number; tierMax: number }[];
  species: { id: number; name: string }[];
  dropRules: DropRule[];
  marketRules: VerifiedMarketRules;
}

export function makeMarketRules(origin: VerifiedMarketRules['origin'] = 'fallback-2026-11-30'): VerifiedMarketRules {
  return {
    origin, verifiedAt: '2026-12-11', version: `${FIXTURE_VERSION}/${origin}`,
    gold: { feePct: 15, rounding: 'floor' },
    orb: { itemFeePct: 15, rounding: 'ceil', pokemonTiers: [{ upTo: 500, pct: 13 }, { upTo: 5_000, pct: 10 }, { upTo: null, pct: 7.5 }] },
    support: { orbHistory: true, itemHistory: true },
  };
}

export function makeCatalog(): FixtureCatalog {
  return {
    mark: FIXTURE_MARK,
    hunts: [
      { slug: FX_SLUGS.a, name: 'Rota fictícia A', area: 'hunt', minLevel: 60, mobLevel: 60, tierMax: 5 },
      { slug: FX_SLUGS.b, name: 'Rota fictícia B', area: 'hunt', minLevel: 70, mobLevel: 75, tierMax: 5 },
      { slug: FX_SLUGS.outland, name: 'Outland fictícia', area: 'outland', minLevel: 150, mobLevel: 150, tierMax: 3 },
    ],
    species: [{ id: FX_SPECIES.target, name: 'Alvo fictício' }, { id: FX_SPECIES.other, name: 'Outra fictícia' }, { id: FX_SPECIES.reserve, name: 'Reserva fictícia' }],
    dropRules: makeDropRules(),
    marketRules: makeMarketRules(),
  };
}

export function makeDropRules(): DropRule[] {
  return [
    // Chance base com tier e Loot comprovados e ainda não incluídos.
    { itemId: FX_ITEM.drop, chance: 0.01, chanceKind: 'base', quantityPerSuccess: 1, source: 'fixture', version: FIXTURE_VERSION,
      modifiers: [{ id: 'tier', multiplier: 2, alreadyIncluded: false, proven: true }, { id: 'loot', multiplier: 1.5, alreadyIncluded: false, proven: true }] },
    // Chance já ajustada: modificadores não dobram.
    { itemId: FX_ITEM.stone, chance: 0.004, chanceKind: 'adjusted', quantityPerSuccess: 1, source: 'fixture', version: FIXTURE_VERSION,
      modifiers: [{ id: 'tier', multiplier: 2, alreadyIncluded: true, proven: true }] },
    // Sem chance conhecida: multiplicador sem base nunca vira probabilidade.
    { itemId: FX_ITEM.bossToken, chance: null, chanceKind: 'unknown', quantityPerSuccess: null, source: 'none', version: FIXTURE_VERSION,
      modifiers: [{ id: 'tier', multiplier: 2, alreadyIncluded: null, proven: false }] },
  ];
}

const pe = (over: Partial<PriceEvidence> = {}): PriceEvidence => ({
  asset: { kind: 'item', id: FX_ITEM.drop }, currency: 'gold',
  sales: { n: 8, windowDays: 7, coverage: 0.8, lastSaleAt: T0 - 2 * HOUR, lastPrice: 1_200 },
  filters: {}, median: 1_100, medianKind: 'weighted', quartiles: { q1: 1_000, median: 1_100, q3: 1_250 },
  queriedAt: T0 - 5 * MIN, ask: { price: 1_300, n: 3 }, fee: { rule: 'gold-15-floor', version: FIXTURE_VERSION, amount: 165 },
  costs: { listing: null, evolution: null, mega: null }, net: { unit: 935, lotQty: 1, lot: 935 },
  uncertainty: { low: 900, high: 1_300, quality: 'medium' }, ageMs: 2 * HOUR,
  samples: [{ price: 1_200, at: T0 - 2 * HOUR, qty: 1 }], status: 'measured', notes: [], ...over,
});

/** O mesmo ativo (item 7001) em Coins e Gemas, mais Pokémon em Gemas e uma leitura sem vendas. Nunca somar. */
export function makePrices(): PriceEvidence[] {
  return [
    pe(),
    pe({ currency: 'orb', median: 40, quartiles: { q1: 35, median: 40, q3: 48 }, sales: { n: 5, windowDays: 7, coverage: 0.6, lastSaleAt: T0 - 6 * HOUR, lastPrice: 42 },
      fee: { rule: 'orb-item-15-ceil', version: FIXTURE_VERSION, amount: 6 }, net: { unit: 34, lotQty: 1, lot: 34 }, ask: null, uncertainty: { low: 32, high: 50, quality: 'low' } }),
    pe({ asset: { kind: 'pokemon', id: FX_SPECIES.target }, currency: 'orb', median: 501, medianKind: 'simple',
      filters: { speciesId: FX_SPECIES.target, shiny: true, relaxed: ['level'] }, fee: { rule: 'orb-pokemon-tiered', version: FIXTURE_VERSION, amount: 66 },
      net: { unit: 435, lotQty: 1, lot: 435 }, notes: ['nível relaxado'] }),
    // Só anúncio, sem venda: nenhum valor de preço, sem prazo de venda.
    pe({ asset: { kind: 'item', id: FX_ITEM.stone }, sales: { n: 0, windowDays: 7, coverage: 0, lastSaleAt: null, lastPrice: null }, median: null, medianKind: null,
      quartiles: { q1: null, median: null, q3: null }, ask: { price: 9_000, n: 1 }, fee: null, net: { unit: null, lotQty: null, lot: null },
      uncertainty: { low: null, high: null, quality: null }, ageMs: null, samples: [], status: 'unavailable', gap: 'no-link', notes: ['só anúncio'] }),
  ];
}

/** Preço em zero observado: valor 0 medido, distinto de null. */
export function makeZeroPrice(): PriceEvidence {
  return pe({ median: 0, quartiles: { q1: 0, median: 0, q3: 0 }, sales: { n: 3, windowDays: 7, coverage: 0.5, lastSaleAt: T0, lastPrice: 0 }, net: { unit: 0, lotQty: 1, lot: 0 }, fee: { rule: 'gold-15-floor', version: FIXTURE_VERSION, amount: 0 } });
}

// ── Boss, reservas, upgrades, lacunas ────────────────────────────────────────────────────────────
export const lot = (qty: number, net: Money, cost: Money = {}): LotOption => ({ qty, net, cost });

/** Bronze Boss Token sem odds nem rotação: só observado e alternativa de venda por lote declarado. */
export function makeBossNoOdds(): BossScenario {
  return {
    bossLevel: 650, editionKey: null, quantity: 2,
    sellOptions: [lot(1, { gold: 55_000, orb: 900 }), lot(2, { gold: 108_000, orb: 1_780 })],
    odds: 'unknown', rotation: 'unknown', observed: makeBossObservations(),
    expectedNet: { gold: unavailable('gold', 'no-odds'), orb: unavailable('orb', 'no-odds') },
    forgoneSale: { gold: 108_000, orb: 1_780 },
    differential: { gold: unavailable('gold', 'no-odds'), orb: unavailable('orb', 'no-odds') },
    opportunityCostMs: null, gap: 'no-odds',
  };
}

export function makeReserves(n: 0 | 1 | 4 = 1): ReserveView {
  const entries = Array.from({ length: n }, (_, i) => ({
    pokemonId: 10 + i, speciesId: FX_SPECIES.reserve,
    estimatePerKill: measured(10, 'xp', 'derived', { status: 'estimated', version: FIXTURE_VERSION }),
    measuredTotal: rate(2_000, 'xp'),
  }));
  return { entries, activeXpPerKill: measured(200, 'xp', 'event'), ...(n === 0 ? { gap: 'no-team' as GapCode } : {}) };
}

export function makeUpgrades(): UpgradeScenario[] {
  return [
    { id: 'fx-up-clear', bottleneck: 'clearing', requires: [{ itemId: FX_ITEM.stone, qty: 1 }], cost: { orb: 300 }, affects: 'kills',
      gain: measured(40, 'kills/h', 'derived', { status: 'estimated' }), paybackHours: unavailable('ms', 'unknown-cost'), source: 'shop' },
    { id: 'fx-up-budget0', bottleneck: 'unknown', requires: [], cost: {}, affects: 'none', gain: unavailable('xp/h', 'budget-zero'),
      paybackHours: unavailable('ms', 'budget-zero'), source: 'unknown', manualInputs: true, gap: 'budget-zero' },
  ];
}

/** Uma leitura indisponível para cada código de lacuna. Útil para testar todos os estados vazios. */
export const ALL_GAP_CODES: readonly GapCode[] = [
  'not-observed', 'no-stable-id', 'ambiguous-interval', 'short-sample', 'no-checkpoint', 'unknown-cost', 'no-price', 'stale-price',
  'no-link', 'no-odds', 'no-catalog', 'no-team', 'unknown-rotation', 'unsupported-query', 'invalid-input', 'below-requirement',
  'budget-zero', 'mixed-currency', 'conflict',
];
export function makeGaps(): Record<GapCode, Reading> {
  return Object.fromEntries(ALL_GAP_CODES.map((g) => [g, unavailable('count', g)])) as Record<GapCode, Reading>;
}

// ── Decisão, comparação e visão ──────────────────────────────────────────────────────────────────
export function makeRouteRow(slug: string, primary: number | null, over: Partial<RouteRow> = {}): RouteRow {
  return {
    slug, area: 'hunt', primary: rate(primary, 'xp/h'), xpPerHour: rate(primary, 'xp/h'), netXpPerHour: rate(primary, 'xp/h'),
    grossGoldPerHour: rate(40_000, 'gold/h'), netGoldPerHour: rate(null, 'gold/h'), killsPerHour: rate(600, 'kills/h'),
    risk: 'low', tier: makeTier(), basis: 'visit', ...over,
  };
}

export function makeDecision(): RouteDecision {
  const winner = makeRouteRow(FX_SLUGS.b, 150_000);
  const alternative = makeRouteRow(FX_SLUGS.a, 120_000);
  return { requestedObjective: 'drops', effectiveObjective: 'drops', precedence: 'full-progression', winner, alternative, rows: [winner, alternative],
    blockers: [{ code: 'below-requirement', slug: FX_SLUGS.outland, reason: 'abaixo do nível 150' }], evidence: 'mixed', basis: 'visita atual', ruleVersion: FARM_RULES_VERSION, asOf: T0 };
}

export function makeCurrent(accountId: string = FX_ACCOUNT_IDS[0], over: Partial<FarmCurrent> = {}): FarmCurrent {
  return {
    visitId: 'fx-visit-a2', segmentId: 'fx-seg-a2', slug: FX_SLUGS.a, startedAt: T0, activeMs: 10 * MIN, downtimeMs: 0, context: makeContext(accountId),
    xpPerHour: rate(120_000, 'xp/h'), netXpPerHour: rate(115_000, 'xp/h'), goldPerHour: rate(40_000, 'gold/h'), netGoldPerHour: unavailable('gold/h', 'unknown-cost'),
    killsPerHour: rate(600, 'kills/h'),
    // Zero observado (medido) e não "sem dado".
    deathsPerHour: rate(0, 'deaths/h'), consumptionPerHour: rate(null, 'gold/h'),
    xp: { trainer: counter(20_000), active: counter(14_000), reserves: [makeMemberXp('reserve', 700)] }, sales: { gold: 0 }, drops: [], shortSample: true, ...over,
  };
}

export function makeComparisons(): FarmComparison[] {
  return [
    { windowMin: 30, status: 'ready', minutesMissing: null, a: { visitId: 'fx-visit-a1', slug: FX_SLUGS.a, tier: 3 }, b: { visitId: 'fx-visit-b', slug: FX_SLUGS.b, tier: 3 },
      deltas: { xpPerHour: rate(30_000, 'xp/h'), netGoldPerHour: unavailable('gold/h', 'unknown-cost'), killsPerHour: rate(100, 'kills/h') }, divergent: [] },
    { windowMin: 60, status: 'missing', minutesMissing: 24, a: { visitId: 'fx-visit-a1', slug: FX_SLUGS.a, tier: 3 }, b: null, deltas: null, divergent: [], gap: 'no-checkpoint' },
  ];
}

export type FarmViewVariant = 'ready' | 'warming' | 'partial' | 'legacy' | 'unavailable';

/** FarmView completa por variante. `legacy` e `unavailable` sem leitura atual; `capabilities` mostra o que o runtime sustenta. */
export function makeFarmView(variant: FarmViewVariant = 'ready', accountId: string = FX_ACCOUNT_IDS[0]): FarmView {
  const empty: FarmView = {
    v: FARM_SCHEMA_VERSION, availability: variant, asOf: null, current: null, history: { segments: 0, summaries: [] }, comparisons: [], decision: null, tier: null,
    shiny: null, projections: [], prices: [], boss: [], reserves: null, upgrades: [], capabilities: { reset: false, objectiveDrops: false, shinyTarget: false, prices: false },
  };
  if (variant === 'unavailable' || variant === 'legacy') return variant === 'legacy' ? { ...empty, asOf: T0, stale: true } : empty;
  const full: FarmView = {
    ...empty, asOf: T0, current: makeCurrent(accountId, variant === 'warming' ? { shortSample: true } : { shortSample: false, activeMs: 40 * MIN }),
    history: { segments: 2, summaries: makeFarmHistory(accountId).summaries }, comparisons: makeComparisons(), decision: makeDecision(), tier: makeTier(),
    shiny: { targetId: FX_SPECIES.target, eligibleKillsPerHour: rate(300, 'kills/h'), seen: counter(0), attempts: counter(0), caught: counter(0),
      ball: { itemId: FX_ITEM.ball, stock: 40 }, autoCatch: null, lure: null, appearChance: unavailable('pct', 'no-odds'), captureChance: unavailable('pct', 'no-odds') },
    projections: makeProjections(), prices: makePrices(), boss: [makeBossNoOdds()], reserves: makeReserves(1), upgrades: makeUpgrades(),
    capabilities: { reset: true, objectiveDrops: true, shinyTarget: true, prices: true },
  };
  return variant === 'partial' ? { ...full, availability: 'partial', current: { ...full.current!, netGoldPerHour: unavailable('gold/h', 'unknown-cost') }, prices: [], boss: [], reserves: null } : full;
}

export function makeProjections(): DropProjection[] {
  return [{
    itemId: FX_ITEM.drop, expected: measured(18, 'units/h', 'derived', { status: 'estimated' }), observed: measured(0, 'units/h', 'event'),
    netPerHour: { gold: measured(16_830, 'gold/h', 'derived', { status: 'estimated' }) }, killsPerHour: rate(600, 'kills/h'), rule: makeDropRules()[0],
  }];
}

// ── Snapshots legados ────────────────────────────────────────────────────────────────────────────
/** Valor de mercado legado: só o resumo, sem `detail`. */
export function makeLegacyMarketWorth(): MarketWorth {
  return { worth: true, gold: 1_100, coins: 1_100, confidence: 'média', note: '8 vendas parecidas em 7 dias' };
}

/** Prova de compilação: o AccountView antigo (sem `farm`) segue sendo um AccountView. */
export type LegacyAccountView = Omit<AccountView, 'farm'>;
export const legacyViewAssignable = (v: LegacyAccountView): AccountView => v;
