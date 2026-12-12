import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AccountRecord, AccountView, AutopilotConfig, HuntObjective, MarketWorth, PokeautoApi } from '../shared/types';
import {
  CURRENCIES, FARM_LIMITS, FARM_OBJECTIVES, FARM_RULES_VERSION, FARM_SCHEMA_VERSION, measured, unavailable,
} from '../shared/farm';
import type { FarmEvent, FarmHistoryV1, FarmObjective, FarmSegment, ResetMeasurementResult } from '../shared/farm';
import {
  ALL_GAP_CODES, FIXTURE_MARK, FIXTURE_VERSION, FX_ACCOUNT_IDS, FX_ITEM, FX_SLUGS, T0, makeBossNoOdds, makeCatalog, makeClock,
  makeComparisons, makeCurrent, makeDecision, makeFarmHistory, makeFarmView, makeFourAccounts, makeGaps, makeLegacyMarketWorth,
  makeMarketRules, makeMixedBatch, makeNewAccount, makeOldAccount, makePrices, makeRawBatch, makeReserves, makeSegment, makeUpgrades,
  makeVisitsABA, makeZeroPrice, legacyViewAssignable,
} from './farm-f1-fixtures';
import type { FarmViewVariant } from './farm-f1-fixtures';

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
// Compila só se as duas uniões forem idênticas (ciclo de tipos evitado: farm.ts não importa types.ts).
const objectivesMatch: Eq<HuntObjective, FarmObjective> = true;
// O controle de reset é opcional no tipo até o runtime existir.
const resetIsOptional: undefined extends PokeautoApi['autopilot']['resetMeasurement'] ? true : false = true;

const VARIANTS: FarmViewVariant[] = ['ready', 'warming', 'partial', 'legacy', 'unavailable'];
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
const roundTrip = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Todas as saídas das fábricas, nomeadas. Fonte única dos testes de forma. */
function everything(): Record<string, unknown> {
  return {
    oldAccount: makeOldAccount(), newAccount: makeNewAccount(), fourAccounts: makeFourAccounts(), visitsABA: makeVisitsABA(),
    mixedBatch: makeMixedBatch(), rawBatch: makeRawBatch(), catalog: makeCatalog(), prices: makePrices(), zeroPrice: makeZeroPrice(),
    boss: makeBossNoOdds(), reserves0: makeReserves(0), reserves1: makeReserves(1), reserves4: makeReserves(4), upgrades: makeUpgrades(),
    gaps: makeGaps(), decision: makeDecision(), comparisons: makeComparisons(), current: makeCurrent(), history: makeFarmHistory(),
    legacyWorth: makeLegacyMarketWorth(), ...Object.fromEntries(VARIANTS.map((v) => [`view-${v}`, makeFarmView(v)])),
  };
}

function walk(v: unknown, visit: (key: string | null, value: unknown) => void, key: string | null = null): void {
  visit(key, v);
  if (Array.isArray(v)) v.forEach((x) => walk(x, visit, null));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, visit, k);
}

describe('contrato de tipos', () => {
  it('amplia HuntObjective com drops e preserva os três valores', () => {
    expect(objectivesMatch && resetIsOptional).toBe(true);
    expect(FARM_OBJECTIVES).toEqual(['xp', 'gold', 'shiny', 'drops']);
  });

  it('snapshots legados continuam compilando e válidos sem os campos novos', () => {
    const old: AccountRecord = makeOldAccount();
    expect(old.farmHistory).toBeUndefined();
    expect(old.autopilot.objective).toBeUndefined();
    expect('shinyTargetId' in old.autopilot).toBe(false);
    const cfg: AutopilotConfig = { ...old.autopilot, objective: 'shiny' };
    expect(cfg.shinyTargetId).toBeUndefined();
    const worth: MarketWorth = makeLegacyMarketWorth();
    expect(worth.detail).toBeUndefined();
    expect(typeof legacyViewAssignable).toBe('function');
    const legacyView = null as unknown as Omit<AccountView, 'farm'>;
    expect(legacyView).toBeNull();
  });

  it('farm.ts é folha: sem imports, sem Electron, sem ciclo com types.ts', () => {
    const src = fs.readFileSync(path.join(__dirname, '../shared/farm.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/electron|from ['"]\.\/types['"]/);
    const types = fs.readFileSync(path.join(__dirname, '../shared/types.ts'), 'utf8');
    expect(types).toMatch(/import type \{[^}]*\} from '\.\/farm'/);
  });

  it('as fixtures não importam Electron nem implementação futura', () => {
    for (const f of ['farm-f1-fixtures.ts', 'farm-f1-contract.test.ts']) {
      const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
      const froms = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      expect(froms.filter((p) => /electron|\/src\//.test(p) || /^\.\.\/(?!shared\/)/.test(p))).toEqual([]);
    }
  });
});

describe('fixtures', () => {
  it('JSON ida e volta estrito (sem undefined escondido)', () => {
    for (const [name, value] of Object.entries(everything())) {
      expect(roundTrip(value), name).toStrictEqual(value);
    }
  });

  it('são determinísticas e independentes entre chamadas', () => {
    expect(everything()).toStrictEqual(everything());
    const a = makeFourAccounts();
    const b = makeFourAccounts();
    expect(a).not.toBe(b);
    a[0].autopilot.objective = 'gold';
    a[1].farmHistory!.segments.length = 0;
    expect(b[0].autopilot.objective).toBe('xp');
    expect(b[1].farmHistory!.segments.length).toBeGreaterThan(0);
    const v1 = makeFarmView('ready');
    const v2 = makeFarmView('ready');
    v1.current!.context.boosts[0].multiplier = 99;
    v1.prices[0].notes.push('x');
    expect(v2.current!.context.boosts[0].multiplier).toBe(1.5);
    expect(v2.prices[0].notes).toEqual([]);
    expect(makeSegment().context).not.toBe(makeSegment().context);
  });

  it('marca dados fictícios e versões', () => {
    expect(FIXTURE_MARK).toMatchObject({ fictional: true, fixtureVersion: FIXTURE_VERSION, ruleVersion: FARM_RULES_VERSION, schema: FARM_SCHEMA_VERSION });
    expect(makeCatalog().mark).toEqual(FIXTURE_MARK);
    expect(makeFarmHistory().origin).toBe('fixture');
    expect(makeMarketRules().version).toContain(FIXTURE_VERSION);
    expect(makeFarmView('ready').v).toBe(FARM_SCHEMA_VERSION);
    expect(makeCurrent().context.ruleVersion).toBe(FARM_RULES_VERSION);
    for (const g of makeCatalog().dropRules) expect(g.version).toBe(FIXTURE_VERSION);
    for (const id of FX_ACCOUNT_IDS) expect(id.startsWith('fx-')).toBe(true);
  });

  it('não contém segredos nem identificadores de terceiros', () => {
    const forbiddenKeys = new Set(['token', 'sessionKey', 'dispositivo', 'password', 'secret', 'webhookUrl', 'cookie', 'authorization', 'seller', 'buyer', 'nick']);
    for (const [name, value] of Object.entries(everything())) {
      walk(value, (key, v) => {
        if (key) expect(forbiddenKeys.has(key), `${name}.${key}`).toBe(false);
        if (typeof v === 'string') expect(v, `${name}: ${v}`).not.toMatch(/enc:|bearer |https?:\/\/|@[a-z0-9-]+\.[a-z]{2,}|sk-[a-z0-9]/i);
      });
    }
  });

  it('null, zero e ausente têm formas distintas', () => {
    const cur = roundTrip(makeCurrent());
    expect(cur.deathsPerHour).toMatchObject({ value: 0, status: 'measured' });
    expect(cur.consumptionPerHour).toMatchObject({ value: null, status: 'unavailable', gap: 'not-observed' });
    expect(cur.netGoldPerHour.value).toBeNull();
    expect(cur.netGoldPerHour.gap).toBe('unknown-cost');
    const zero = roundTrip(makeZeroPrice());
    expect(zero.median).toBe(0);
    expect(zero.net.lot).toBe(0);
    const prices = makePrices();
    expect(prices[3].median).toBeNull();
    expect(prices[3].status).toBe('unavailable');
    // zero observado vs custo desconhecido
    const seg = makeSegment();
    expect(seg.costs.heal).toMatchObject({ cost: 0, unknownCost: false });
    expect(seg.costs.revive).toMatchObject({ cost: null, unknownCost: true });
    expect(seg.shiny.seen.value).toBe(0);
    expect(measured(0, 'count').value).toBe(0);
    expect(unavailable('count', 'not-observed').value).toBeNull();
    expect('asOf' in unavailable('count', 'no-price')).toBe(false);
  });

  it('cobre dados parciais e todas as lacunas', () => {
    const partial = makeFarmView('partial');
    expect(partial.availability).toBe('partial');
    expect(partial.prices).toEqual([]);
    expect(partial.current?.netGoldPerHour.status).toBe('unavailable');
    expect(makeFarmView('unavailable').current).toBeNull();
    const legacy = makeFarmView('legacy');
    expect(legacy).toMatchObject({ stale: true, current: null, capabilities: { reset: false } });
    expect(makeFarmView('warming').current?.shortSample).toBe(true);
    const gaps = makeGaps();
    expect(Object.keys(gaps).sort()).toEqual([...ALL_GAP_CODES].sort());
    for (const [code, r] of Object.entries(gaps)) expect(r).toMatchObject({ value: null, status: 'unavailable', gap: code });
    expect(makeReserves(0).gap).toBe('no-team');
    expect(makeReserves(0).entries).toHaveLength(0);
    expect(makeReserves(4).entries).toHaveLength(FARM_LIMITS.maxReserves);
    expect(makeReserves(1).gap).toBeUndefined();
    expect(makeUpgrades().some((u) => u.gap === 'budget-zero')).toBe(true);
  });
});

describe('cenários nomeados', () => {
  it('conta antiga, nova e quatro contas', () => {
    const four = makeFourAccounts();
    expect(four.map((a) => a.id)).toEqual([...FX_ACCOUNT_IDS]);
    expect(new Set(four.map((a) => a.id)).size).toBe(4);
    expect(four.map((a) => a.autopilot.objective)).toEqual(['xp', 'drops', 'drops', 'drops']);
    expect(four[1].farmHistory!.segments[0].visitId).toBe(four[2].farmHistory!.segments[0].visitId);
    expect(four[1].farmHistory!.segments[0].context.accountId).not.toBe(four[2].farmHistory!.segments[0].context.accountId);
    expect(makeNewAccount().autopilot).toMatchObject({ objective: 'drops', shinyTargetId: expect.any(Number) });
  });

  it('visitas A/B/A são três visitas, com a última aberta', () => {
    const [a1, b, a2] = makeVisitsABA();
    expect([a1.context.slug, b.context.slug, a2.context.slug]).toEqual([FX_SLUGS.a, FX_SLUGS.b, FX_SLUGS.a]);
    expect(new Set([a1.visitId, b.visitId, a2.visitId]).size).toBe(3);
    expect(a2).toMatchObject({ endedAt: null, closeReason: 'open', openReason: 'return' });
    expect(a1.endedAt).toBe(b.startedAt);
    expect(b.endedAt).toBe(a2.startedAt);
    expect(makeFarmHistory().segments.every((s: FarmSegment) => s.endedAt !== null)).toBe(true);
  });

  it('lote misto: ordem estável, mesmo lote, kills idênticos legítimos e um sem ID', () => {
    const events: FarmEvent[] = makeMixedBatch();
    expect(events.map((e) => e.order)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(events.map((e) => e.batchId)).size).toBe(1);
    const kinds = events.map((e) => (e.kind === 'combat' ? `${e.kind}:${e.slug}` : e.kind));
    expect(kinds).toEqual([`combat:${FX_SLUGS.a}`, 'arrival-confirmed', `combat:${FX_SLUGS.b}`, `combat:${FX_SLUGS.b}`, 'move']);
    const [, , k1, k2] = events;
    expect(k1.id).toBe('fx-e3');
    expect(k2.id).toBeUndefined();
    expect({ ...k1, id: undefined, order: 0, receivedAt: 0 }).toEqual({ ...k2, id: undefined, order: 0, receivedAt: 0 });
    expect(makeRawBatch(2).messages).toHaveLength(2);
  });

  it('relógio é determinístico e permite voltar', () => {
    const c = makeClock();
    expect(c.now()).toBe(T0);
    c.advance(1500);
    expect(c.now()).toBe(T0 + 1500);
    c.set(T0 - 10);
    expect(c.now()).toBe(T0 - 10);
    expect(makeClock().now()).toBe(T0);
  });

  it('catálogo e regras: fallback versionado e Pokémon em degraus', () => {
    const cat = makeCatalog();
    expect(cat.hunts.some((h) => h.area === 'outland' && h.minLevel === 150)).toBe(true);
    expect(cat.marketRules.orb.pokemonTiers.map((t) => t.upTo)).toEqual([500, 5000, null]);
    expect(makeMarketRules('catalog').origin).toBe('catalog');
    const rules = cat.dropRules;
    expect(rules.find((r) => r.chanceKind === 'unknown')!.chance).toBeNull();
    expect(rules.find((r) => r.chanceKind === 'adjusted')!.modifiers[0].alreadyIncluded).toBe(true);
  });

  it('preços nas duas moedas para o mesmo ativo, nunca somados', () => {
    const prices = makePrices();
    const byCur = prices.filter((p) => p.asset.kind === 'item' && p.asset.id === FX_ITEM.drop);
    expect(byCur.map((p) => p.currency).sort()).toEqual(['gold', 'orb']);
    expect(byCur[0].median).not.toBe(byCur[1].median);
    expect(prices.every((p) => CURRENCIES.includes(p.currency))).toBe(true);
    expect(prices.some((p) => p.currency === 'diamonds')).toBe(false);
    expect(prices.find((p) => p.asset.kind === 'pokemon')!.medianKind).toBe('simple');
  });

  it('boss sem odds mantém só observado e alternativa de venda por lote declarado', () => {
    const boss = makeBossNoOdds();
    expect(boss).toMatchObject({ odds: 'unknown', rotation: 'unknown', editionKey: null, gap: 'no-odds' });
    expect(boss.expectedNet.gold).toMatchObject({ value: null, gap: 'no-odds' });
    expect(boss.sellOptions.map((o) => o.qty)).toEqual([1, 2]);
    expect(boss.sellOptions.length).toBeLessThanOrEqual(FARM_LIMITS.maxLotOptions);
    expect(boss.observed.some((o) => o.editionKey === null)).toBe(true);
  });

  it('decisão e comparações respeitam janela exata', () => {
    expect(FARM_LIMITS.checkpointMinutes).toEqual([30, 60]);
    const [c30, c60] = makeComparisons();
    expect(c30).toMatchObject({ windowMin: 30, status: 'ready' });
    expect(c60).toMatchObject({ windowMin: 60, status: 'missing', deltas: null, gap: 'no-checkpoint' });
    expect(c60.minutesMissing).toBeGreaterThan(0);
    const d = makeDecision();
    expect(d.rows.length).toBeLessThanOrEqual(FARM_LIMITS.maxDecisionRows);
    expect(d.blockers.length).toBeLessThanOrEqual(FARM_LIMITS.maxBlockers);
    expect(d.requestedObjective).toBe('drops');
  });
});

describe('tamanho limitado', () => {
  it.each(VARIANTS)('FarmView %s cabe no teto', (v) => {
    expect(bytes(makeFarmView(v))).toBeLessThan(FARM_LIMITS.maxFarmViewBytes);
  });

  it('histórico no teto de retenção cabe no limite', () => {
    const seg = makeVisitsABA()[0];
    const full: FarmHistoryV1 = {
      ...makeFarmHistory(),
      segments: Array.from({ length: FARM_LIMITS.maxClosedSegments }, (_, i) => ({ ...makeSegment({ ...seg, visitId: `v${i}`, segmentId: `s${i}`, drops: Array.from({ length: FARM_LIMITS.maxDropsPerSegment }, (_, k) => ({ itemId: 7000 + k, qty: 1, by: 'event' as const })), checkpoints: [seg.checkpoints[0], seg.checkpoints[0]] }) })),
      summaries: Array.from({ length: FARM_LIMITS.maxVisitSummaries }, () => makeFarmHistory().summaries[0]),
      bossObservations: Array.from({ length: FARM_LIMITS.maxBossObservations }, () => makeFarmHistory().bossObservations[0]),
    };
    expect(bytes(full)).toBeLessThan(FARM_LIMITS.maxFarmHistoryBytes);
  });

  it('fixtures respeitam os limites do contrato', () => {
    const h = makeFarmHistory();
    expect(h.segments.length).toBeLessThanOrEqual(FARM_LIMITS.maxClosedSegments);
    expect(h.bossObservations.length).toBeLessThanOrEqual(FARM_LIMITS.maxBossObservations);
    for (const s of makeVisitsABA()) {
      expect(s.checkpoints.length).toBeLessThanOrEqual(FARM_LIMITS.maxCheckpointsPerSegment);
      expect(s.checkpoints.every((c) => FARM_LIMITS.checkpointMinutes.includes(c.atActiveMin))).toBe(true);
      expect(s.context.team.length).toBeLessThanOrEqual(FARM_LIMITS.maxTeamMembers);
    }
    const view = makeFarmView('ready');
    expect(view.projections.length).toBeLessThanOrEqual(FARM_LIMITS.maxProjections);
    expect(view.prices.length).toBeLessThanOrEqual(FARM_LIMITS.maxPriceEvidence);
    for (const p of view.prices) {
      expect(p.samples.length).toBeLessThanOrEqual(FARM_LIMITS.maxPriceSamples);
      expect(p.notes.length).toBeLessThanOrEqual(FARM_LIMITS.maxNotes);
    }
  });

  it('o resultado de reset é tipado e serializável', () => {
    const ok: ResetMeasurementResult = { ok: true, visitId: 'fx-visit-a2' };
    const err: ResetMeasurementResult = { ok: false, error: 'visit-mismatch' };
    expect(roundTrip(ok)).toEqual(ok);
    expect(roundTrip(err)).toEqual(err);
  });
});
