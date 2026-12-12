// Ranking de hunts por objetivo + risco de morte. Puro, sem Electron.
// Inspirado em RankingHunts.cs (Multideck, MIT).
// Uma política só para candidatas, escolha, fallback, reavaliação, plano e explicação:
//  - XP: XP líquido do treinador (desmaios já descontados uma vez); ouro: líquido de combate depois dos usos;
//    shiny: volume elegível (abates/h do alvo, ou de todos sem alvo); drops: abates/h estáveis na Outland.
//  - Valor desconhecido (custo sem preço, ouro só da carteira) nunca vence como se fosse zero.
//  - Troca só com ganho mínimo sobre |atual| (negativos e zero sem pingue-pongue); risco alto fora; fuga segura.
import type {
  FarmObjective, GapCode, PrecedenceReason, RankRoutes, RankRoutesInput, Reading, RouteDecision, RouteRow,
} from '../../shared/farm';
import { FARM_LIMITS, FARM_RULES_VERSION } from '../../shared/farm';
import type { HuntMetric, HuntObjective, HuntRisk } from '../../shared/types';
import { OUTLAND_MIN_LEVEL, planFarm } from './farm-policy';

export type { HuntMetric, HuntObjective, HuntRisk };

/** Ganho mínimo para trocar sozinho (evita ping-pong entre hunts parecidas). */
export const MIN_SWITCH_GAIN = 0.10;
/** Ganho absoluto mínimo (unidade/h) quando a atual está perto de zero. */
export const MIN_SWITCH_ABS = 1;

/** Risco pelas mortes/h medidas. `null` = sem dados. */
export function computeRisk(deathsPerHour: number, minutes: number): HuntRisk {
  if (!(minutes > 0)) return null;
  if (minutes >= 1 && deathsPerHour >= 2) return 'high';
  if (deathsPerHour >= 0.5) return 'medium';
  return 'low';
}

/**
 * Valor que decide, na unidade do objetivo. null = desconhecido (não vence). Métrica antiga sem os campos líquidos
 * (ex.: lista montada à mão) cai no bruto, como antes.
 */
export function objectiveValue(h: HuntMetric, objective: HuntObjective): number | null {
  switch (objective) {
    case 'gold':
      // Carteira é diagnóstico legado: venda, compra e repasse não são ganho de caça.
      if (h.goldSource === 'wallet') return null;
      return h.netGoldPerHour === undefined ? h.goldPerHour : h.netGoldPerHour;
    case 'shiny': return h.killsPerHour + h.shinies * 0.001;
    case 'drops': return h.killsPerHour;
    default: return h.netXpPerHour ?? h.xpPerHour;
  }
}

/** Valor de exibição (o bruto quando o líquido é desconhecido). Para decidir, use objectiveValue. */
export function huntValue(h: HuntMetric, objective: HuntObjective): number {
  const v = objectiveValue(h, objective);
  if (v !== null) return v;
  return objective === 'gold' ? h.goldPerHour : objective === 'xp' ? h.xpPerHour : h.killsPerHour;
}

/** Ganho suficiente para trocar: sobre o módulo da atual (negativo ou zero não vira pingue-pongue). */
export function gainEnough(best: number, cur: number, minGain = MIN_SWITCH_GAIN): boolean {
  return best > cur && best - cur >= Math.max(Math.abs(cur) * minGain, MIN_SWITCH_ABS) - 1e-9;
}

/** Ordena: valores conhecidos primeiro (decrescente), depois desconhecidos pelo bruto; empate: menos mortes/h. */
export function rankHunts(list: HuntMetric[], objective: HuntObjective): HuntMetric[] {
  return [...list].sort((a, b) => {
    const va = objectiveValue(a, objective);
    const vb = objectiveValue(b, objective);
    if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
    return (va !== null && vb !== null ? vb - va : huntValue(b, objective) - huntValue(a, objective)) || a.deathsPerHour - b.deathsPerHour;
  });
}

/**
 * Slug para onde trocar, ou `null` para ficar na hunt atual (ou se não há candidata segura).
 * Exclui risco `high` e valor desconhecido. Troca se a atual estiver em risco alto/ausente; senão só com ganho
 * suficiente (`gainEnough`). Atual com valor desconhecido fica (não há como provar ganho).
 */
export function pickBestHuntSwitch(
  list: HuntMetric[],
  objective: HuntObjective,
  currentSlug: string | null,
  minGain = MIN_SWITCH_GAIN,
): string | null {
  const best = rankHunts(list.filter((h) => h.risk !== 'high' && objectiveValue(h, objective) !== null), objective)[0];
  if (!best) return null;
  const cur = currentSlug ? list.find((h) => h.slug === currentSlug) : undefined;
  if (!cur || cur.risk === 'high') return best.slug;
  if (best.slug === cur.slug) return null;
  const c = objectiveValue(cur, objective);
  if (c === null) return null;
  return gainEnough(objectiveValue(best, objective)!, c, minGain) ? best.slug : null;
}

// ---------------------------------------------------------------- RouteDecision (contrato F1)

const usable = (r: Reading | undefined): r is Reading & { value: number } =>
  !!r && r.value !== null && Number.isFinite(r.value) && r.status !== 'unavailable';

/** Leitura que ordena a linha no objetivo. Nunca cai do líquido para o bruto. */
export function primaryReading(row: RouteRow, objective: FarmObjective): Reading {
  switch (objective) {
    case 'gold': return row.netGoldPerHour;
    case 'shiny': return row.killsPerHour;
    case 'drops': return row.dropsPerHour && usable(row.dropsPerHour) ? row.dropsPerHour : row.killsPerHour;
    default: return row.netXpPerHour;
  }
}

const RISK_RANK = { low: 0, medium: 1, high: 2 } as const;
const clip = (s: string): string => (s.length > FARM_LIMITS.maxReasonChars ? `${s.slice(0, FARM_LIMITS.maxReasonChars - 1)}…` : s);

type Blocker = RouteDecision['blockers'][number];
type RowBlock = NonNullable<RouteRow['blocked']>;

export interface RankRoutesExtra {
  /** Alvo shiny presente na rota (null = não se sabe). Proposta de contrato: RouteRow.targetPresent. */
  targetPresent?(slug: string): boolean | null;
  /** Maior tier de Outland liberado pelo estado (null = nenhum). Sem isso, inferido das linhas de Outland. */
  outlandTier?: number | null;
  /** Autopilot completo com rota do plano em vigor. */
  planRoute?: boolean;
  /** Ganho mínimo para tirar a trava. */
  minGain?: number;
}

/**
 * Decide a rota com a mesma regra do engine: precedência do modo, áreas permitidas, bloqueios (nível, quarentena,
 * imunidade, teto, risco alto, conflito), valor desconhecido não vence, trava válida só cai com ganho suficiente.
 * Manual só recomenda. Estimativa vira `evidence: 'estimated'` e não libera ação adicional.
 */
export function rankRoutesWith(input: RankRoutesInput, extra: RankRoutesExtra = {}): RouteDecision {
  const outlandRows = input.candidates.filter((r) => r.area === 'outland');
  const inferredTier = outlandRows.reduce<number | null>((m, r) => {
    const t = r.tier?.allowedMax ?? null;
    return t !== null && (m === null || t > m) ? t : m;
  }, null);
  const plan = planFarm({
    mode: input.mode, objective: input.objective, trainerLevel: input.trainerLevel,
    outlandTier: extra.outlandTier !== undefined ? extra.outlandTier : inferredTier, planRoute: extra.planRoute,
  });
  const objective = plan.effective;
  const quarantine = new Set(input.quarantined);
  const blockers: Blocker[] = [];
  const pushBlock = (b: Blocker) => { if (blockers.length < FARM_LIMITS.maxBlockers) blockers.push(b.reason ? { ...b, reason: clip(b.reason) } : b); };
  if (plan.block) pushBlock({ code: plan.block.code, reason: plan.block.reason });

  const lv = input.trainerLevel ?? 0;
  const rows: RouteRow[] = input.candidates.map((r) => {
    let blocked: RowBlock | undefined = r.blocked;
    if (!blocked && quarantine.has(r.slug)) blocked = 'quarantine';
    if (!blocked && r.area === 'outland' && lv < OUTLAND_MIN_LEVEL) blocked = 'below-requirement';
    if (!blocked && r.area === 'outland' && input.objective === 'shiny') blocked = 'conflict';
    if (!blocked && r.risk === 'high') blocked = 'cap';
    if (!blocked && input.objective === 'shiny' && input.shinyTargetId !== null && extra.targetPresent?.(r.slug) === false) blocked = 'not-observed';
    const primary = primaryReading(r, objective);
    return { ...r, primary, ...(blocked ? { blocked } : {}) };
  });
  // A vencedora fica na área do plano: Outland só quando o modo/objetivo a pede (drops, Outland legado); em XP e ouro
  // as linhas de Outland ficam como comparação, sem impor a ida. Modo Outland legado: só a Outland enquanto liberada.
  const inArena = (r: RouteRow) => (plan.arena === 'outland' ? r.area === 'outland' : r.area !== 'outland');
  const eligible = plan.arena === 'none' ? [] : rows.filter((r) => !r.blocked && usable(r.primary) && inArena(r));
  const order = (a: RouteRow, b: RouteRow) =>
    (b.primary.value as number) - (a.primary.value as number) || RISK_RANK[a.risk ?? 'low'] - RISK_RANK[b.risk ?? 'low'];
  eligible.sort(order);
  for (const r of rows) {
    if (r.blocked && r.blocked !== 'conflict' && blockers.length < FARM_LIMITS.maxBlockers) {
      const code: Blocker['code'] = r.blocked === 'level' ? 'below-requirement' : r.blocked;
      pushBlock({ code, slug: r.slug, reason: BLOCK_PT[code] ?? undefined });
    }
  }

  let winner: RouteRow | null = eligible[0] ?? null;
  let precedence: PrecedenceReason = plan.precedence;
  const held = input.locked ? eligible.find((r) => r.slug === input.locked) : undefined;
  if (held && winner && held.slug !== winner.slug
      && !gainEnough(winner.primary.value as number, held.primary.value as number, extra.minGain ?? MIN_SWITCH_GAIN)) {
    winner = held;
    precedence = 'lock-held';
  } else if (held && winner?.slug === held.slug) precedence = plan.precedence === 'manual-recommends' ? plan.precedence : 'lock-held';
  if (plan.arena === 'none') winner = null;
  const alternative = eligible.find((r) => r.slug !== winner?.slug) ?? null;

  const evidence: RouteDecision['evidence'] = !winner ? 'estimated'
    : winner.primary.status === 'measured' && (winner.basis === 'visit' || winner.basis === 'hunt-memory')
      ? (alternative && alternative.primary.status !== 'measured' ? 'mixed' : 'measured')
      : winner.basis === 'catalog-estimate' || winner.primary.status === 'estimated' ? 'estimated' : 'mixed';
  const kept = [...(winner ? [winner] : []), ...(alternative ? [alternative] : []),
    ...eligible.filter((r) => r !== winner && r !== alternative),
    // Comparação: linhas fora da área do plano (ex.: Outland em XP) e as bloqueadas ficam visíveis, sem vencer.
    ...rows.filter((r) => !eligible.includes(r) && !r.blocked), ...rows.filter((r) => !!r.blocked)]
    .slice(0, FARM_LIMITS.maxDecisionRows);
  return {
    requestedObjective: input.objective,
    effectiveObjective: objective,
    precedence,
    winner,
    alternative,
    rows: kept,
    blockers,
    evidence,
    basis: clip(plan.arena === 'outland' && !winner
      ? `Outland${extra.outlandTier != null ? ` tier ${extra.outlandTier}` : ''} pela maior tier liberada; abates/h ainda sem medida.`
      : plan.arena === 'none' ? (plan.block?.reason ?? 'Objetivo incompatível com o modo.') : basisText(plan.acts, objective, winner, evidence)),
    ruleVersion: FARM_RULES_VERSION,
    asOf: input.clock.now(),
  };
}

export const rankRoutes: RankRoutes = (input) => rankRoutesWith(input);

const BLOCK_PT: Partial<Record<GapCode | 'quarantine' | 'immune' | 'cap', string>> = {
  quarantine: 'em quarentena anti-wipe',
  immune: 'o ativo não causa dano (imunidade)',
  cap: 'risco alto ou acima do teto de segurança',
  'below-requirement': 'abaixo do nível exigido',
  'not-observed': 'alvo shiny não aparece nessa rota',
  'unknown-cost': 'custo dos usos desconhecido',
};

const UNIT_PT: Record<FarmObjective, string> = { xp: 'XP líquido/h', gold: 'ouro líquido/h', shiny: 'abates elegíveis/h', drops: 'abates/h' };

function basisText(acts: boolean, objective: FarmObjective, winner: RouteRow | null, evidence: RouteDecision['evidence']): string {
  if (!winner) return 'Sem rota elegível com valor conhecido.';
  const ev = evidence === 'measured' ? 'medido' : evidence === 'mixed' ? 'medido e estimado' : 'estimado';
  return `${acts ? '' : 'Recomendação: '}${winner.name ?? winner.slug} pelo ${UNIT_PT[objective]} (${ev}).`;
}
