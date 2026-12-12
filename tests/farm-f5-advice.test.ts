import { describe, expect, it } from 'vitest';
import { FARM_LIMITS, measured, unavailable } from '../shared/farm';
import type { AdviseUpgrades, MemberXp, ReserveXpFn, TeamMember } from '../shared/farm';
import { adviseUpgrades, adviseUpgradesDetailed, reserveXp, reserveXpDetailed } from '../electron/farm/advice';
import type { AdviseUpgradesInputF5, UpgradeOptionF5 } from '../electron/farm/advice';
import { FX_SPECIES, MIN, makeCurrent, makeMember, makeUpgrades } from './farm-f1-fixtures';
import { deepFreeze } from './farm-f5-helpers';

const xp200 = measured(200, 'xp', 'event');
const reserves = (n: number): TeamMember[] => Array.from({ length: n }, (_, i) => makeMember('reserve', { pokemonId: 10 + i, speciesId: FX_SPECIES.reserve }));
const team = (n: number) => [makeMember('active', { pokemonId: 1 }), ...reserves(n)];

describe('F5 · reserveXp (XP Share)', () => {
  it('XP 200 do ativo dá 10 por reserva, sem arredondar e sem tocar no treinador', () => {
    const input = deepFreeze({ activeXpPerKill: xp200, team: team(1), measured: [] as MemberXp[] });
    const v = reserveXpDetailed(input);
    expect(v.entries).toHaveLength(1);
    expect(v.entries[0].estimatePerKill).toMatchObject({ value: 10, unit: 'xp', status: 'estimated', version: 'xp-share-anuncio-2026-12-08' });
    expect(v.activeXpPerKill).toEqual(xp200);
    expect(JSON.stringify(v)).not.toMatch(/trainer/);
    const odd = reserveXpDetailed({ activeXpPerKill: measured(33, 'xp'), team: team(1), measured: [] });
    expect(odd.entries[0].estimatePerKill.value).toBeCloseTo(1.65, 10);
  });

  it('0, 1 e 4 reservas; a quinta é cortada', () => {
    const zero = reserveXpDetailed({ activeXpPerKill: xp200, team: team(0), measured: [] });
    expect(zero).toMatchObject({ entries: [], gap: 'no-team' });
    expect(reserveXpDetailed({ activeXpPerKill: xp200, team: team(4), measured: [] }).entries.map((e) => e.estimatePerKill.value)).toEqual([10, 10, 10, 10]);
    const five = reserveXpDetailed({ activeXpPerKill: xp200, team: team(5), measured: [] });
    expect(five.entries).toHaveLength(FARM_LIMITS.maxReserves);
    expect(five.notes.join(' ')).toContain('mais de 4');
  });

  it('sem identificação ou sem XP por abate: sem projeção individual', () => {
    const anon = reserveXpDetailed({ activeXpPerKill: xp200, team: [makeMember('active'), makeMember('reserve', { pokemonId: null })], measured: [] });
    expect(anon.entries).toEqual([]);
    expect(anon.gap).toBe('no-team');
    const noXp = reserveXpDetailed({ activeXpPerKill: unavailable('xp', 'not-observed'), team: team(2), measured: [] });
    expect(noXp.gap).toBe('not-observed');
    expect(noXp.entries.every((e) => e.estimatePerKill.value === null)).toBe(true);
    expect(reserveXpDetailed({ activeXpPerKill: measured(200, 'xp/h'), team: team(1), measured: [] }).gap).toBe('invalid-input');
  });

  it('medido por membro à parte da estimativa, sem somar fontes nem membros', () => {
    const m: MemberXp[] = [
      { pokemonId: 10, speciesId: FX_SPECIES.reserve, role: 'reserve', xp: 2_000, by: 'event' },
      { pokemonId: 10, speciesId: FX_SPECIES.reserve, role: 'reserve', xp: 2_100, by: 'counter-delta' },
      { pokemonId: 11, speciesId: FX_SPECIES.reserve, role: 'reserve', xp: 500, by: 'counter-delta' },
    ];
    const v = reserveXpDetailed({ activeXpPerKill: xp200, team: team(3), measured: m });
    expect(v.entries[0].measuredTotal).toMatchObject({ value: 2_000, status: 'measured', source: 'event' });
    expect(v.entries[0].estimatePerKill.value).toBe(10);
    expect(v.entries[1].measuredTotal).toMatchObject({ value: 500, source: 'counter' });
    expect(v.entries[2].measuredTotal).toMatchObject({ value: null, gap: 'not-observed' });
  });

  it('troca de ativo: XP medido como ativo não vira parcela de reserva', () => {
    // O antigo ativo (10) agora é reserva; o XP dele foi ganho como ativo.
    const m: MemberXp[] = [{ pokemonId: 10, speciesId: FX_SPECIES.reserve, role: 'active', xp: 9_000, by: 'event' }];
    const v = reserveXpDetailed({ activeXpPerKill: xp200, team: [makeMember('active', { pokemonId: 20 }), ...reserves(1)], measured: m });
    expect(v.entries[0].pokemonId).toBe(10);
    expect(v.entries[0].measuredTotal.value).toBeNull();
    expect(v.entries[0].estimatePerKill.value).toBe(10);
  });

  it('participação recusada e não confirmada', () => {
    const t = [makeMember('active'), makeMember('reserve', { pokemonId: 10, eligible: false }), makeMember('reserve', { pokemonId: 11, eligible: null })];
    const v = reserveXpDetailed({ activeXpPerKill: xp200, team: t, measured: [] });
    expect(v.entries[0].estimatePerKill.gap).toBe('below-requirement');
    expect(v.entries[1].estimatePerKill.value).toBe(10);
    expect(v.entries[1].estimatePerKill.reason).toContain('não confirmada');
  });

  it('compatível com a assinatura de F1', () => {
    const fn: ReserveXpFn = reserveXp;
    expect(JSON.parse(JSON.stringify(fn({ activeXpPerKill: xp200, team: team(4), measured: [] })))).toBeTruthy();
  });
});

const opt = (over: Partial<UpgradeOptionF5> = {}): UpgradeOptionF5 => ({
  id: 'bike', bottleneck: 'travel', requires: [], cost: { gold: 50_000 }, affects: 'kills',
  gain: measured(60, 'kills/h', 'derived'), paybackHours: unavailable('ms', 'not-observed'), source: 'shop', ...over,
});
const travelSplit = { clearingMs: 10 * MIN, travelMs: 25 * MIN, recoveryMs: 5 * MIN };
function up(over: Partial<AdviseUpgradesInputF5> = {}): AdviseUpgradesInputF5 {
  return { current: makeCurrent(), budget: { gold: 100_000 }, options: [opt()], timeSplit: travelSplit, ...over };
}

describe('F5 · adviseUpgrades', () => {
  it('gargalo de deslocamento medido: bike sugerida, AoE não', () => {
    const a = adviseUpgradesDetailed(up({ options: [opt({ id: 'aoe', bottleneck: 'clearing' }), opt()] }));
    expect(a.observedBottleneck).toBe('travel');
    expect(a.basis).toContain('deslocamento 63%');
    expect(a.pairedTest).toBeNull();
    expect(a.scenarios[0]).toMatchObject({ id: 'bike', suggested: true, group: 'travel', matchesBottleneck: true, budgetFit: 'fits' });
    expect(a.scenarios[1]).toMatchObject({ id: 'aoe', suggested: false, matchesBottleneck: false });
  });

  it('sem decomposição de tempos: orienta teste pareado e não sugere', () => {
    const a = adviseUpgradesDetailed(up({ timeSplit: null }));
    expect(a.observedBottleneck).toBe('unknown');
    expect(a.pairedTest).toContain('30 min com e 30 min sem');
    expect(a.scenarios.every((s) => !s.suggested && s.matchesBottleneck === null)).toBe(true);
  });

  it('mortes medidas apontam sobrevivência; grupos de evolução/reserva/casa juntos', () => {
    const a = adviseUpgradesDetailed(up({ timeSplit: null, current: makeCurrent(undefined, { deathsPerHour: measured(4, 'deaths/h') }),
      options: [opt({ id: 'team', bottleneck: 'survival', affects: 'survival', gain: measured(-2, 'deaths/h', 'derived') }), opt({ id: 'house', bottleneck: 'house', affects: 'xp', gain: measured(1_000, 'xp/h', 'derived') })] }));
    expect(a.observedBottleneck).toBe('survival');
    expect(a.scenarios.find((s) => s.id === 'house')!.group).toBe('growth');
    // Ganho em sobrevivência é a redução de mortes/h; negativo = piora, nunca vira sugestão.
    expect(a.scenarios.find((s) => s.id === 'team')!.suggested).toBe(false);
  });

  it('orçamento zero, moedas incompatíveis, custo desconhecido e acima do orçamento', () => {
    const a = adviseUpgradesDetailed(up({ budget: { gold: 0, orb: 100 }, options: [
      opt({ id: 'z' }), opt({ id: 'm', cost: { diamonds: 5 } }), opt({ id: 'u', cost: { gold: null } }), opt({ id: 'o', cost: { orb: 500 } }),
    ] }));
    const by = Object.fromEntries(a.scenarios.map((s) => [s.id, s]));
    expect(by.z).toMatchObject({ budgetFit: 'budget-zero', gap: 'budget-zero', suggested: false });
    expect(by.m).toMatchObject({ budgetFit: 'mixed-currency', gap: 'mixed-currency' });
    expect(by.u).toMatchObject({ budgetFit: 'unknown-cost', gap: 'unknown-cost' });
    expect(by.o).toMatchObject({ budgetFit: 'over-budget', suggested: false });
  });

  it('ganho negativo, pré-requisito e ganho fora do indicador afetado', () => {
    const a = adviseUpgradesDetailed(up({ options: [
      opt({ id: 'neg', gain: measured(-5, 'kills/h', 'derived') }),
      opt({ id: 'pre', prerequisitesMet: false }),
      opt({ id: 'unit', gain: measured(9_000, 'xp/h', 'derived') }),
    ] }));
    const by = Object.fromEntries(a.scenarios.map((s) => [s.id, s]));
    expect(by.neg.suggested).toBe(false);
    expect(by.neg.notes).toContain('ganho nulo ou negativo');
    expect(by.pre.suggested).toBe(false);
    expect(by.unit.gain).toMatchObject({ value: null, gap: 'invalid-input' });
  });

  it('Loot Boost e Lure: duração, custo e ganho só no indicador afetado', () => {
    const a = adviseUpgradesDetailed(up({ options: [
      opt({ id: 'loot-ok', bottleneck: 'unknown', affects: 'drops', gain: measured(3, 'units/h', 'derived'), boost: { kind: 'loot', durationMs: 30 * MIN }, cost: { orb: 10 } }),
      opt({ id: 'loot-xp', bottleneck: 'unknown', affects: 'xp', gain: measured(3, 'xp/h', 'derived'), boost: { kind: 'loot', durationMs: 30 * MIN } }),
      opt({ id: 'lure-nodur', bottleneck: 'unknown', affects: 'kills', boost: { kind: 'lure', durationMs: null } }),
    ] }));
    const by = Object.fromEntries(a.scenarios.map((s) => [s.id, s]));
    expect(by['loot-ok'].notes).toContain('duração 30 min');
    expect(by['loot-ok'].gain.value).toBe(3);
    expect(by['loot-xp'].gain.gap).toBe('invalid-input');
    expect(by['lure-nodur'].notes).toContain('duração do boost desconhecida');
  });

  it('payback só com custo em Gemas e incremento medido positivo em Gemas/h', () => {
    const ok = adviseUpgradesDetailed(up({ options: [opt({ cost: { orb: 300 }, affects: 'gold', gain: measured(10, 'orb/h', 'sale') })], budget: { orb: 1_000 } })).scenarios[0];
    expect(ok.paybackHours).toMatchObject({ value: 30 * 3_600_000, unit: 'ms', status: 'estimated' });
    const est = adviseUpgradesDetailed(up({ options: [opt({ cost: { orb: 300 }, affects: 'gold', gain: { ...measured(10, 'orb/h'), status: 'estimated' } })] })).scenarios[0];
    expect(est.paybackHours.value).toBeNull();
    const mixed = adviseUpgradesDetailed(up({ options: [opt({ cost: { orb: 300, gold: 1 }, affects: 'gold', gain: measured(10, 'orb/h') })] })).scenarios[0];
    expect(mixed.paybackHours.gap).toBe('mixed-currency');
    const gold = adviseUpgradesDetailed(up({ options: [opt({ cost: { gold: 300 }, affects: 'gold', gain: measured(10, 'gold/h') })] })).scenarios[0];
    expect(gold.paybackHours.value).toBeNull();
    const neg = adviseUpgradesDetailed(up({ options: [opt({ cost: { orb: 300 }, affects: 'gold', gain: measured(-1, 'orb/h') })] })).scenarios[0];
    expect(neg.paybackHours.value).toBeNull();
  });

  it('entradas manuais identificadas, fixture F1 aceita, limite e assinatura de F1', () => {
    const fn: AdviseUpgrades = adviseUpgrades;
    const input = deepFreeze({ current: makeCurrent(), budget: { orb: 0 }, options: makeUpgrades(), manual: [{ id: 'fx-up-clear', note: 'ganho digitado' }] });
    const list = fn(input);
    expect(list.find((s) => s.id === 'fx-up-clear')!.manualInputs).toBe(true);
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);
    const many = Array.from({ length: 30 }, (_, i) => opt({ id: `o${i}` }));
    expect(adviseUpgradesDetailed(up({ options: many })).scenarios).toHaveLength(FARM_LIMITS.maxUpgradeScenarios);
  });
});
