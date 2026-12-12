// F5 · upgrades por gargalo observado. Consultivo e puro: nada é comprado, equipado ou ativado aqui.
//
//  - O gargalo vem do que foi medido (decomposição de tempo, mortes). Sem decomposição: orientar teste pareado.
//  - Grupos separados: limpeza/AoE, deslocamento/bike, dano ou sobrevivência/time, evolução de reservas/casa.
//  - Orçamento por moeda: custo em Gemas não cabe em orçamento de Coins (filtro puro em shared/farm-scenarios).
//  - Loot Boost e Lure: duração, custo e ganho só no indicador afetado.
//  - Ganho positivo = melhora no indicador; em sobrevivência é a redução de mortes/h.
//  - Payback em horas só com custo exclusivamente em Gemas e incremento líquido medido e positivo em Gemas/h.
import { FARM_LIMITS } from '../../../shared/farm';
import type { AdviseUpgrades, AdviseUpgradesInput, Reading, ReadingUnit, UpgradeBottleneck, UpgradeScenario } from '../../../shared/farm';
import { checkBudget, involvedCurrencies } from '../../../shared/farm-scenarios';
import type { BudgetFit } from '../../../shared/farm-scenarios';
import { clip, estimate, fmt, gap, isNum, usable } from '../projections/common';

export const UPGRADE_VERSION = 'farm-f5-upgrades-2026-12-11' as const;

export type UpgradeGroup = 'clearing' | 'travel' | 'survival' | 'growth' | 'unknown';

export interface UpgradeOptionF5 extends UpgradeScenario {
  /** Pré-requisitos atendidos (nível, item, casa). null = não confirmado. */
  prerequisitesMet?: boolean | null;
  /** Boost temporário: Loot Boost afeta drops, Lure afeta encontros (abates). */
  boost?: { kind: 'loot' | 'lure'; durationMs: number | null };
}

export interface AdviseUpgradesInputF5 extends AdviseUpgradesInput {
  options: UpgradeOptionF5[];
  /** Decomposição medida do tempo ativo. Sem ela o gargalo de tempo não é afirmado. */
  timeSplit?: { clearingMs: number | null; travelMs: number | null; recoveryMs: number | null } | null;
}

export interface UpgradeScenarioF5 extends UpgradeOptionF5 {
  group: UpgradeGroup;
  budgetFit: BudgetFit;
  /** Ataca o gargalo observado? null quando o gargalo é desconhecido. */
  matchesBottleneck: boolean | null;
  /** Só true com gargalo comprovado, orçamento, pré-requisito e ganho positivo. Nunca dispara ação. */
  suggested: boolean;
  notes: string[];
}

export interface UpgradeAdvice {
  observedBottleneck: UpgradeBottleneck;
  basis: string;
  /** Sem decomposição de tempos: instrução de teste pareado. */
  pairedTest: string | null;
  scenarios: UpgradeScenarioF5[];
}

const GROUP: Record<UpgradeBottleneck, UpgradeGroup> = {
  clearing: 'clearing', travel: 'travel', survival: 'survival', evolution: 'growth', reserve: 'growth', house: 'growth', unknown: 'unknown',
};

/** Unidades aceitas para o ganho de cada indicador. Ganho fora delas não é contado. */
const GAIN_UNITS: Record<UpgradeScenario['affects'], readonly ReadingUnit[]> = {
  xp: ['xp/h'], gold: ['gold/h', 'orb/h', 'diamonds/h'], kills: ['kills/h'], drops: ['units/h', 'gold/h', 'orb/h'],
  survival: ['deaths/h'], none: [],
};

const PAIRED_TEST = 'Sem decomposição de tempos: compare 30 min com e 30 min sem o upgrade, mesma rota, tier e boosts.';

function observedBottleneck(input: AdviseUpgradesInputF5): { b: UpgradeBottleneck; basis: string } {
  const s = input.timeSplit;
  if (s && isNum(s.clearingMs) && isNum(s.travelMs) && isNum(s.recoveryMs)) {
    const parts: [UpgradeBottleneck, number][] = [['clearing', s.clearingMs], ['travel', s.travelMs], ['survival', s.recoveryMs]];
    const total = parts.reduce((a, [, v]) => a + v, 0);
    if (total > 0) {
      parts.sort((a, b) => b[1] - a[1]);
      if (parts[0][1] > parts[1][1]) {
        const pct = (n: number) => fmt(Math.round((n / total) * 100));
        return { b: parts[0][0], basis: clip(`tempo medido: limpeza ${pct(s.clearingMs)}%, deslocamento ${pct(s.travelMs)}%, recuperação ${pct(s.recoveryMs)}%`) };
      }
    }
  }
  const d = input.current?.deathsPerHour;
  if (usable(d) && d.unit === 'deaths/h' && d.value > 0) return { b: 'survival', basis: clip(`${fmt(d.value)} mortes/h medidas`) };
  if (!input.current) return { b: 'unknown', basis: 'sem leitura atual' };
  return { b: 'unknown', basis: 'sem decomposição de tempos nem mortes medidas' };
}

function payback(opt: UpgradeOptionF5, gain: Reading): Reading {
  const cur = involvedCurrencies(opt.cost);
  if (cur.length !== 1 || cur[0] !== 'orb') return gap('ms', 'mixed-currency', 'payback só com custo exclusivamente em Gemas');
  const cost = opt.cost.orb;
  if (!isNum(cost) || cost <= 0) return gap('ms', 'unknown-cost', 'custo em Gemas desconhecido');
  if (gain.unit !== 'orb/h' || !isNum(gain.value)) return gap('ms', 'not-observed', 'sem incremento em Gemas/h');
  if (gain.status !== 'measured') return gap('ms', 'not-observed', 'incremento em Gemas/h não demonstrado (só estimado)');
  if (gain.value <= 0) return gap('ms', 'invalid-input', 'incremento em Gemas/h não positivo');
  const hours = cost / gain.value;
  return estimate(hours * 3_600_000, 'ms', `${fmt(cost)} Gemas ÷ ${fmt(gain.value)} Gemas/h = ${fmt(hours)} h`, UPGRADE_VERSION);
}

export function adviseUpgradesDetailed(input: AdviseUpgradesInputF5): UpgradeAdvice {
  const { b: observed, basis } = observedBottleneck(input);
  const manual = new Map((input.manual ?? []).map((m) => [m.id, m.note]));
  const scenarios: UpgradeScenarioF5[] = input.options.map((opt) => {
    const notes: string[] = [];
    const add = (t: string) => { if (notes.length < FARM_LIMITS.maxNotes) notes.push(clip(t)); };
    let gain = opt.gain;
    let optGap = opt.gap;

    if (!GAIN_UNITS[opt.affects].includes(gain.unit) && gain.status !== 'unavailable') {
      gain = gap(gain.unit, 'invalid-input', 'ganho fora do indicador afetado: não contado');
      add('ganho fora do indicador afetado');
    }
    if (opt.boost) {
      const want = opt.boost.kind === 'loot' ? 'drops' : 'kills';
      if (opt.affects !== want) {
        gain = gap(gain.unit, 'invalid-input', `${opt.boost.kind === 'loot' ? 'Loot Boost' : 'Lure'} só afeta ${want === 'drops' ? 'drops' : 'encontros'}`);
        add('boost com indicador incompatível');
      }
      if (!isNum(opt.boost.durationMs) || opt.boost.durationMs <= 0) { add('duração do boost desconhecida'); optGap ??= 'not-observed'; }
      else add(`duração ${fmt(Math.round(opt.boost.durationMs / 60_000))} min`);
    }

    const fit = checkBudget(opt.cost, input.budget);
    if (fit.fit === 'budget-zero') { add('orçamento zero nesta moeda'); optGap ??= 'budget-zero'; }
    else if (fit.fit === 'mixed-currency') { add(`custo em ${fit.currencies.join('/')} sem orçamento nessa moeda`); optGap ??= 'mixed-currency'; }
    else if (fit.fit === 'unknown-cost') { add('custo desconhecido'); optGap ??= 'unknown-cost'; }
    else if (fit.fit === 'over-budget') add('acima do orçamento');

    if (opt.prerequisitesMet === false) add('pré-requisito não atendido');
    else if (opt.prerequisitesMet === null || (opt.prerequisitesMet === undefined && opt.requires.length > 0)) add('pré-requisito não confirmado');

    const positive = usable(gain) && gain.value > 0;
    if (usable(gain) && gain.value <= 0) add('ganho nulo ou negativo');
    const matches = observed === 'unknown' ? null : GROUP[opt.bottleneck] === GROUP[observed];
    if (matches === false) add('não ataca o gargalo observado');
    if (matches === null) add('gargalo não comprovado');
    const isManual = manual.has(opt.id) || opt.manualInputs === true;
    if (manual.has(opt.id)) add(`entrada manual: ${manual.get(opt.id)}`);

    const prereqOk = opt.prerequisitesMet === true || (opt.prerequisitesMet === undefined && opt.requires.length === 0);
    const suggested = matches === true && (fit.fit === 'fits' || fit.fit === 'free') && prereqOk && positive;

    const out: UpgradeScenarioF5 = {
      ...opt, gain, paybackHours: payback(opt, gain), group: GROUP[opt.bottleneck], budgetFit: fit.fit,
      matchesBottleneck: matches, suggested, notes,
    };
    if (isManual) out.manualInputs = true;
    if (optGap) out.gap = optGap; else delete out.gap;
    return out;
  });

  const rank = (s: UpgradeScenarioF5) => (s.suggested ? 0 : 4) + (s.matchesBottleneck ? 0 : 2) + (s.budgetFit === 'fits' || s.budgetFit === 'free' ? 0 : 1);
  const sorted = scenarios.map((s, i) => [s, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([s]) => s);
  return {
    observedBottleneck: observed, basis,
    pairedTest: observed === 'unknown' ? PAIRED_TEST : null,
    scenarios: sorted.slice(0, FARM_LIMITS.maxUpgradeScenarios),
  };
}

/** Forma do contrato F1: só a lista de cenários. A orientação de teste pareado vai nas notas. */
export const adviseUpgrades: AdviseUpgrades = (input) => {
  const a = adviseUpgradesDetailed(input as AdviseUpgradesInputF5);
  return a.scenarios;
};
