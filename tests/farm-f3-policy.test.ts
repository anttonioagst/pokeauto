// F3 · política pura: objetivo, precedência de modo, tier, custo de uso, ranking por meta e candidatas por espécie.
import { describe, expect, it } from 'vitest';
import type { RankRoutesInput, RouteRow } from '../shared/farm';
import { FARM_LIMITS } from '../shared/farm';
import type { HuntMetric } from '../shared/types';
import {
  OUTLAND_MIN_LEVEL, STARTER_SPECIES, battleUseOf, normalizeFarmObjective, normalizeShinyTargetId, planFarm, planRouteAllowed,
  priceBattleUse, priceBattleUseByKind, rareDropHunts, resolveTier, resolveTierFromCatalog, starterCandidates,
} from '../electron/autopilot/farm-policy';
import {
  gainEnough, objectiveValue, pickBestHuntSwitch, rankHunts, rankRoutes, rankRoutesWith,
} from '../electron/autopilot/ranking';
import { normalizeOutland } from '../electron/autopilot/routes-meta';
import { huntRequirement, parseHuntCatalog } from '../electron/automation/pokedex';
import { FX_SLUGS, T0, makeClock, makeRouteRow, makeTier } from './farm-f1-fixtures';

const hm = (slug: string, o: Partial<HuntMetric> = {}): HuntMetric => ({
  slug, xpPerHour: 0, goldPerHour: 0, killsPerHour: 0, shinies: 0, deaths: 0, deathsPerHour: 0, minutes: 30, risk: 'low', ...o,
});
const r = (value: number | null, unit: 'xp/h' | 'gold/h' | 'kills/h', status: 'measured' | 'estimated' = 'measured') =>
  value === null ? { value: null, unit, source: 'none' as const, status: 'unavailable' as const, gap: 'unknown-cost' as const } : { value, unit, source: 'event' as const, status };
const row = (slug: string, o: { xp?: number | null; gold?: number | null; grossGold?: number | null; kph?: number | null } & Partial<RouteRow> = {}): RouteRow => {
  const { xp = 100_000, gold = 10_000, grossGold = 20_000, kph = 500, ...rest } = o;
  return makeRouteRow(slug, xp, {
    netXpPerHour: r(xp, 'xp/h'), xpPerHour: r(xp, 'xp/h'), netGoldPerHour: r(gold, 'gold/h'), grossGoldPerHour: r(grossGold, 'gold/h'),
    killsPerHour: r(kph, 'kills/h'), ...rest,
  });
};
const input = (over: Partial<RankRoutesInput>): RankRoutesInput => ({
  objective: 'xp', mode: 'meta-rush', trainerLevel: 100, shinyTargetId: null, candidates: [], locked: null, quarantined: [], clock: makeClock(), ...over,
});

describe('objetivo e alvo', () => {
  it('normaliza drops, valores inválidos e o alvo só no objetivo shiny', () => {
    expect(normalizeFarmObjective({ objective: 'drops' })).toEqual({ objective: 'drops', shinyTargetId: null });
    expect(normalizeFarmObjective({ objective: 'lixo', shinyTargetId: 25 })).toEqual({ objective: 'xp', shinyTargetId: null });
    expect(normalizeFarmObjective({ objective: 'shiny', shinyTargetId: 25 })).toEqual({ objective: 'shiny', shinyTargetId: 25 });
    expect(normalizeFarmObjective({ objective: 'shiny', shinyTargetId: '25' })).toEqual({ objective: 'shiny', shinyTargetId: null });
    expect(normalizeShinyTargetId(-1)).toBeNull();
    expect(normalizeShinyTargetId(1.5)).toBeNull();
    expect(normalizeShinyTargetId(null)).toBeNull();
  });
});

describe('precedência de modo × objetivo', () => {
  it('manual só recomenda; meta rush aplica; completo segue o plano autorizado sem impor Outland em XP/ouro', () => {
    expect(planFarm({ mode: 'manual', objective: 'gold', trainerLevel: 200, outlandTier: 3 })).toMatchObject({ acts: false, precedence: 'manual-recommends', arena: 'regular' });
    expect(planFarm({ mode: 'meta-rush', objective: 'drops', trainerLevel: 200, outlandTier: 3 })).toMatchObject({ acts: true, arena: 'outland', effective: 'drops' });
    expect(planFarm({ mode: 'full', objective: 'xp', trainerLevel: 200, outlandTier: 3 })).toMatchObject({ arena: 'regular', precedence: 'full-progression' });
    expect(planFarm({ mode: 'full', objective: 'gold', trainerLevel: 200, outlandTier: 3, planRoute: true })).toMatchObject({ arena: 'regular', followPlan: true });
  });

  it('Outland legado + shiny: conflito, sem área e sem ação; Outland legado com fallback seguro abaixo de 150', () => {
    const c = planFarm({ mode: 'outland-farm', objective: 'shiny', trainerLevel: 500, outlandTier: 5 });
    expect(c).toMatchObject({ arena: 'none', acts: false, precedence: 'objective-conflict', block: { code: 'conflict' } });
    expect(c.block!.reason).toMatch(/Ajuste o modo/);
    const f = planFarm({ mode: 'outland-farm', objective: 'xp', trainerLevel: 20, outlandTier: null });
    expect(f).toMatchObject({ arena: 'regular', precedence: 'outland-farm-legacy', acts: true });
    expect(f.block!.reason).toMatch(/hunt normal/);
  });

  it('drops abaixo de 150 ou sem liberação explica o bloqueio e espera pelo XP (79/80/149/150)', () => {
    for (const lv of [79, 80, 149]) {
      const p = planFarm({ mode: 'meta-rush', objective: 'drops', trainerLevel: lv, outlandTier: null });
      expect(p).toMatchObject({ effective: 'xp', arena: 'regular', precedence: 'below-150', block: { code: 'below-requirement' } });
      expect(p.block!.reason).toContain(`faltam ${OUTLAND_MIN_LEVEL - lv}`);
    }
    expect(planFarm({ mode: 'meta-rush', objective: 'drops', trainerLevel: 150, outlandTier: 1 })).toMatchObject({ effective: 'drops', arena: 'outland', block: null });
    expect(planFarm({ mode: 'meta-rush', objective: 'drops', trainerLevel: 150, outlandTier: null })).toMatchObject({ precedence: 'no-release', effective: 'xp' });
    // Catálogo que libera tier abaixo de 150 não vence o requisito.
    expect(planFarm({ mode: 'full', objective: 'drops', trainerLevel: 120, outlandTier: 1 })).toMatchObject({ precedence: 'below-150', arena: 'regular' });
  });

  it('plano nunca leva shiny à Outland', () => {
    expect(planRouteAllowed('shiny', 'outland')).toBe(false);
    expect(planRouteAllowed('shiny', 'kanto')).toBe(true);
    expect(planRouteAllowed('xp', 'outland')).toBe(true);
  });
});

describe('tier com evidência', () => {
  it('tier enviado não é aplicado; eco separa current de requested', () => {
    const sent = resolveTier({ slug: 'o', requested: 4, echoed: null, trainerLevel: 600, catalogMax: 4, multiplier: null });
    expect(sent).toMatchObject({ current: null, requested: 4, allowedMax: 4, multiplier: null, baseKnown: false, source: 'catalog' });
    const echo = resolveTier({ slug: 'o', requested: 4, echoed: 4, trainerLevel: 600, catalogMax: 4, multiplier: 1.25 });
    expect(echo).toMatchObject({ current: 4, requested: 4, multiplier: 1.25, source: 'state' });
    expect(resolveTier({ slug: 'o', requested: null, echoed: null, trainerLevel: 100, catalogMax: null, multiplier: 0 })).toMatchObject({ nextLevel: 150, multiplier: null, allowedMax: null });
  });

  it('máximo limitado pelo estado, próximo nível e multiplicador só do catálogo', () => {
    const raw = [{ tier: 1, nivelMin: 150, multiplier: 1 }, { tier: 2, nivelMin: 300, mult: 1.1 }, { tier: 3, nivelMin: 600 }];
    expect(normalizeOutland(raw)).toEqual([{ tier: 1, minLevel: 150, multiplier: 1 }, { tier: 2, minLevel: 300, multiplier: 1.1 }, { tier: 3, minLevel: 600 }]);
    const capped = resolveTierFromCatalog({ slug: 'o', requested: null, echoed: null, trainerLevel: 700, rawTiers: raw, stateMax: 2 });
    expect(capped).toMatchObject({ allowedMax: 2, multiplier: 1.1, estimated: false, source: 'catalog' });
    const free = resolveTierFromCatalog({ slug: 'o', requested: null, echoed: null, trainerLevel: 400, rawTiers: raw, stateMax: null });
    expect(free).toMatchObject({ allowedMax: 2, nextLevel: 600 });
    const none = resolveTierFromCatalog({ slug: 'o', requested: null, echoed: null, trainerLevel: 149, rawTiers: raw, stateMax: null });
    expect(none).toMatchObject({ allowedMax: null, nextLevel: 150 });
  });

  it('sem catálogo: estimativa rotulada (derived) e sem multiplicador comprovado', () => {
    const est = resolveTierFromCatalog({ slug: 'o', requested: null, echoed: null, trainerLevel: 150, rawTiers: undefined, stateMax: null });
    expect(est).toMatchObject({ allowedMax: 1, multiplier: null, estimated: true, source: 'derived', baseKnown: false });
  });
});

describe('custo de uso (função pura compartilhada com F2)', () => {
  it('cobra uso por família; item sem preço deixa desconhecido, não zero', () => {
    const ok = priceBattleUse({ balls: [{ itemId: 1, qty: 2 }], potions: [{ itemId: 7, qty: 1 }], revives: [], prices: { 1: 100, 7: 20 } });
    expect(ok).toMatchObject({ total: 220, unknownCost: false, ball: { cost: 200, units: { value: 2 } }, heal: { cost: 20 }, revive: { cost: 0, units: { value: 0 } } });
    const gap = priceBattleUse({ balls: [], potions: [{ itemId: 7, qty: 1 }], revives: [{ itemId: 8, qty: 1 }], prices: { 7: 20, 8: null } });
    expect(gap).toMatchObject({ total: null, unknownCost: true, heal: { cost: 20, unknownCost: false }, revive: { cost: null, unknownCost: true } });
    expect(priceBattleUse({ balls: [], potions: [], revives: [], prices: {} })).toMatchObject({ total: 0, unknownCost: false });
  });

  it('lê os usos da mensagem e separa os IDs de bola e item', () => {
    const use = battleUseOf({ ev: [{ k: 'bola', ballId: 7 }, { k: 'cura', itemId: 7 }, { k: 'morte' }, { k: 'revive', itemId: 9 }] });
    expect(use).toEqual({ balls: [{ itemId: 7, qty: 1 }], potions: [{ itemId: 7, qty: 1 }], revives: [{ itemId: 9, qty: 1 }] });
    const c = priceBattleUseByKind(use, { 7: 500 }, { 7: 20, 9: 300 });
    expect(c).toMatchObject({ total: 820, ball: { cost: 500 }, heal: { cost: 20 }, revive: { cost: 300 } });
  });
});

describe('mesma política para decidir', () => {
  it('valor por objetivo: líquido decide, carteira é só diagnóstico, desconhecido não vence', () => {
    expect(objectiveValue(hm('a', { xpPerHour: 100, netXpPerHour: 80 }), 'xp')).toBe(80);
    expect(objectiveValue(hm('a', { goldPerHour: 100, netGoldPerHour: null }), 'gold')).toBeNull();
    expect(objectiveValue(hm('a', { goldPerHour: 100, netGoldPerHour: 60 }), 'gold')).toBe(60);
    expect(objectiveValue(hm('a', { goldPerHour: 100, goldSource: 'wallet' }), 'gold')).toBeNull();
    expect(objectiveValue(hm('a', { killsPerHour: 300 }), 'drops')).toBe(300);
    // bruto maior com líquido menor perde no ouro
    const list = [hm('bruto', { goldPerHour: 90_000, netGoldPerHour: 20_000 }), hm('liquido', { goldPerHour: 60_000, netGoldPerHour: 50_000 }), hm('nulo', { goldPerHour: 999_999, netGoldPerHour: null })];
    expect(rankHunts(list, 'gold').map((h) => h.slug)).toEqual(['liquido', 'bruto', 'nulo']);
    expect(pickBestHuntSwitch(list, 'gold', null)).toBe('liquido');
    expect(pickBestHuntSwitch([hm('nulo', { netGoldPerHour: null, goldPerHour: 1e6 })], 'gold', null)).toBeNull();
  });

  it('negativos e zero sem pingue-pongue; atual desconhecida fica; risco alto sai sem exigir ganho', () => {
    expect(gainEnough(-95, -100)).toBe(false); // 5 < 10% de |−100|
    expect(gainEnough(-85, -100)).toBe(true);
    expect(gainEnough(0.5, 0)).toBe(false);
    expect(gainEnough(5, 0)).toBe(true);
    const neg = [hm('a', { netGoldPerHour: -100 }), hm('b', { netGoldPerHour: -95 })];
    expect(pickBestHuntSwitch(neg, 'gold', 'a')).toBeNull();
    expect(pickBestHuntSwitch(neg, 'gold', 'b')).toBeNull();
    expect(pickBestHuntSwitch([hm('a', { netGoldPerHour: null }), hm('b', { netGoldPerHour: 1e6 })], 'gold', 'a')).toBeNull();
    expect(pickBestHuntSwitch([hm('a', { netGoldPerHour: 10, risk: 'high' }), hm('b', { netGoldPerHour: 5 })], 'gold', 'a')).toBe('b');
  });

  it('mesma lista muda o vencedor pela meta e mantém alternativa e risco', () => {
    const rows = [
      row('xp-top', { xp: 300_000, gold: 5_000, grossGold: 80_000, kph: 400 }),
      row('gold-top', { xp: 150_000, gold: 40_000, grossGold: 45_000, kph: 300 }),
      row('volume', { xp: 90_000, gold: 1_000, grossGold: 9_000, kph: 900 }),
      row('arriscada', { xp: 900_000, gold: 90_000, kph: 2000, risk: 'high' }),
    ];
    const pick = (objective: RankRoutesInput['objective']) => rankRoutes(input({ objective, candidates: rows }));
    const xp = pick('xp');
    expect(xp.winner?.slug).toBe('xp-top');
    expect(xp.alternative?.slug).toBe('gold-top');
    expect(xp.winner?.primary.unit).toBe('xp/h');
    const gold = pick('gold');
    expect(gold.winner?.slug).toBe('gold-top'); // xp-top tem bruto maior (80 mil) e líquido menor
    expect(gold.winner?.primary.value).toBe(40_000);
    expect(pick('shiny').winner?.slug).toBe('volume');
    for (const d of [xp, gold]) {
      expect(d.rows.find((x) => x.slug === 'arriscada')?.blocked).toBe('cap');
      expect(d.blockers.some((b) => b.slug === 'arriscada')).toBe(true);
    }
    expect(xp).toMatchObject({ requestedObjective: 'xp', effectiveObjective: 'xp', precedence: 'meta-rush', evidence: 'measured', asOf: T0 });
  });

  it('custo ausente não vence como zero; estimativa vira evidência estimada', () => {
    const d = rankRoutes(input({ objective: 'gold', candidates: [row('sem-custo', { gold: null, grossGold: 500_000 }), row('com-custo', { gold: 1_000 })] }));
    expect(d.winner?.slug).toBe('com-custo');
    expect(d.alternative).toBeNull();
    const e = rankRoutes(input({ candidates: [row('est', { netXpPerHour: r(50_000, 'xp/h', 'estimated'), basis: 'catalog-estimate' })] }));
    expect(e.evidence).toBe('estimated');
  });

  it('0 candidatas, quarentena, alvo ausente e trava válida', () => {
    expect(rankRoutes(input({}))).toMatchObject({ winner: null, alternative: null, rows: [] });
    const rows = [row('a', { xp: 100_000 }), row('b', { xp: 105_000 }), row('c', { xp: 200_000 })];
    const q = rankRoutes(input({ candidates: rows, quarantined: ['c'] }));
    expect(q.winner?.slug).toBe('b');
    expect(q.rows.find((x) => x.slug === 'c')?.blocked).toBe('quarantine');
    const lock = rankRoutes(input({ candidates: rows.slice(0, 2), locked: 'a' }));
    expect(lock).toMatchObject({ precedence: 'lock-held', winner: { slug: 'a' }, alternative: { slug: 'b' } });
    expect(rankRoutes(input({ candidates: rows, locked: 'a' })).winner?.slug).toBe('c'); // ganho ≥ 10% derruba a trava
    const shiny = rankRoutesWith(input({ objective: 'shiny', shinyTargetId: 25, candidates: rows }), { targetPresent: (s) => s === 'a' });
    expect(shiny.winner?.slug).toBe('a');
    expect(shiny.rows.filter((x) => x.blocked === 'not-observed').map((x) => x.slug).sort()).toEqual(['b', 'c']);
  });

  it('Outland: comparada em XP/ouro sem ser imposta; shiny nunca; drops só nela; conflito suspende', () => {
    const rows = [row('hunt', { xp: 100_000 }), row(FX_SLUGS.outland, { xp: 300_000, kph: 800, area: 'outland', tier: makeTier({ allowedMax: 2 }) })];
    const xp = rankRoutes(input({ mode: 'full', trainerLevel: 300, candidates: rows }));
    expect(xp.winner?.slug).toBe('hunt');
    expect(xp.rows.some((x) => x.slug === FX_SLUGS.outland && !x.blocked)).toBe(true);
    const shiny = rankRoutes(input({ objective: 'shiny', trainerLevel: 300, candidates: rows }));
    expect(shiny.rows.find((x) => x.slug === FX_SLUGS.outland)?.blocked).toBe('conflict');
    const drops = rankRoutes(input({ objective: 'drops', trainerLevel: 300, candidates: rows }));
    expect(drops).toMatchObject({ effectiveObjective: 'drops', winner: { slug: FX_SLUGS.outland } });
    const conflict = rankRoutes(input({ mode: 'outland-farm', objective: 'shiny', trainerLevel: 300, candidates: rows }));
    expect(conflict).toMatchObject({ winner: null, precedence: 'objective-conflict', blockers: [{ code: 'conflict' }] });
    const below = rankRoutes(input({ objective: 'drops', trainerLevel: 149, candidates: rows }));
    expect(below).toMatchObject({ effectiveObjective: 'xp', precedence: 'below-150', winner: { slug: 'hunt' } });
    expect(below.rows.find((x) => x.slug === FX_SLUGS.outland)?.blocked).toBe('below-requirement');
    const manual = rankRoutes(input({ mode: 'manual', candidates: rows.slice(0, 1) }));
    expect(manual.precedence).toBe('manual-recommends');
    expect(manual.basis).toMatch(/^Recomendação/);
  });

  it('resposta limitada (linhas, bloqueios e texto)', () => {
    const many = Array.from({ length: 40 }, (_, i) => row(`h${i}`, { xp: 1000 + i, risk: i % 2 ? 'high' : 'low' }));
    const d = rankRoutes(input({ candidates: many }));
    expect(d.rows.length).toBeLessThanOrEqual(FARM_LIMITS.maxDecisionRows);
    expect(d.blockers.length).toBeLessThanOrEqual(FARM_LIMITS.maxBlockers);
    expect(d.basis.length).toBeLessThanOrEqual(FARM_LIMITS.maxReasonChars);
    expect(JSON.parse(JSON.stringify(d))).toEqual(d);
  });
});

describe('catálogo: requisito × nível do mob e candidatas por starter', () => {
  const RAW = [
    { slug: 'geo', nome: 'Pedras', area: 'kanto', nivel: 30, especies: [{ pokeId: 74, nome: 'Geodude', pontos: 16 }] },
    { slug: 'dig', nome: 'Toca', area: 'kanto', nivel: 15, nivelMin: 40, especies: [{ pokeId: 50, nome: 'Diglett', pontos: 16 }] },
    { slug: 'zard', nome: 'Vulcão', area: 'kanto', nivel: 90, nivelMin: 80, especies: [{ pokeId: 6, nome: 'Charizard', pontos: 16 }] },
    { slug: 'mag', nome: 'Usina', area: 'kanto', nivel: 85, nivelMin: 80, especies: [{ pokeId: 82, nome: 'Magneton', pontos: 8 }, { pokeId: 81, nome: 'Magnemite', pontos: 8 }] },
    { slug: 'paras', nome: 'Floresta', area: 'kanto', nivel: 10, especies: [{ pokeId: 46, nome: 'Paras', pontos: 16 }] },
    { slug: 'out-pup', nome: 'Outland Rocha', area: 'outland', nivel: 150, especies: [{ pokeId: 2246, nome: 'Ancient Pupitar', pontos: 1 }] },
    { slug: 'out-geo', nome: 'Outland Geo', area: 'outland', nivel: 150, especies: [{ pokeId: 2074, nome: 'Geodude', pontos: 1 }] },
  ];
  const hunts = parseHuntCatalog(RAW);

  it('nivelMin divergente fica separado do nível do mob', () => {
    const dig = hunts.find((h) => h.slug === 'dig')!;
    expect(dig).toMatchObject({ level: 15, minLevel: 40 });
    expect(huntRequirement(dig)).toBe(40);
    expect(hunts.find((h) => h.slug === 'geo')!.minLevel).toBeUndefined();
    expect(huntRequirement(hunts.find((h) => h.slug === 'geo')!)).toBe(30);
  });

  it('starters resolvem pelas espécies do catálogo, sem slug inventado e sem Outland (79/80/149/150)', () => {
    expect(STARTER_SPECIES.bulbasaur.prefer).toEqual(['geodude', 'diglett', 'rhyhorn', 'onix', 'rhydon']);
    const sq = (lv: number) => starterCandidates(hunts, 'squirtle', lv).map((c) => c.slug);
    expect(sq(39)).toEqual(['geo']); // Diglett exige 40 pelo requisito, apesar do mob Nv 15
    expect(sq(79)).toEqual(['geo', 'dig']);
    expect(sq(80)).toEqual(['geo', 'dig', 'zard']);
    expect(sq(149)).toEqual(['geo', 'dig', 'zard']);
    expect(sq(150)).toEqual(['geo', 'dig']);
    const ch = (lv: number) => starterCandidates(hunts, 'charmander', lv).map((c) => c.slug);
    expect(ch(79)).toEqual(['paras']);
    expect(ch(80)).toEqual(['paras', 'mag']);
    expect(starterCandidates(hunts, 'charmander', 80).find((c) => c.slug === 'mag')?.test).toBe(true);
    expect(ch(150)).toEqual(['paras']);
    expect(starterCandidates(hunts, null, 100)).toEqual([]);
    expect(starterCandidates([], 'bulbasaur', 100)).toEqual([]);
    const all = new Set(hunts.map((h) => h.slug));
    for (const s of ['squirtle', 'charmander', 'bulbasaur'] as const) for (const lv of [1, 79, 80, 149, 150, 999]) {
      for (const c of starterCandidates(hunts, s, lv)) expect(all.has(c.slug)).toBe(true);
    }
  });

  it('mobs raros de drop só quando presentes no catálogo', () => {
    expect(rareDropHunts(hunts)).toEqual([{ slug: 'out-pup', mob: 'ancient pupitar' }]);
    expect(rareDropHunts(hunts.filter((h) => h.slug !== 'out-pup'))).toEqual([]);
  });
});
