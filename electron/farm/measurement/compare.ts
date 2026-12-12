// Comparação 30/60 min (F2): pares de leituras com condições equivalentes, exceto a rota comparada.
// Nunca interpola: sem checkpoint exato na janela, diz quantos minutos ativos faltam. Nunca funde históricos.
import { measured, unavailable } from '../../../shared/farm';
import type { FarmCheckpoint, FarmComparison, FarmContext, FarmSegment, Reading } from '../../../shared/farm';

const MIN = 60_000;
type Divergence = FarmComparison['divergent'][number];

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const boostIds = (c: FarmContext) => c.boosts.map((b) => b.id).sort();
const teamKey = (c: FarmContext) => c.team.map((m) => [m.pokemonId, m.role, m.eligible]);
const autoKey = (c: FarmContext) => [...c.automation].sort((a, b) => a.id.localeCompare(b.id)).map((a) => [a.id, a.on]);

/** Condições que divergem entre duas leituras (slug e área ficam de fora: são a rota comparada). */
export function divergence(a: FarmContext, b: FarmContext): Divergence[] {
  const out: Divergence[] = [];
  if ((a.tier?.current ?? null) !== (b.tier?.current ?? null)) out.push('tier');
  if (!sameJson(boostIds(a), boostIds(b))) out.push('boosts');
  if ((a.active?.pokemonId ?? null) !== (b.active?.pokemonId ?? null)) out.push('active');
  if (!sameJson(teamKey(a), teamKey(b))) out.push('team');
  if ((a.seasonal?.effectId ?? null) !== (b.seasonal?.effectId ?? null)) out.push('seasonal');
  if (!sameJson(autoKey(a), autoKey(b))) out.push('automation');
  return out;
}

function delta(a: Reading, b: Reading): Reading {
  if (a.value === null) return unavailable(a.unit, a.gap ?? 'not-observed');
  if (b.value === null) return unavailable(b.unit, b.gap ?? 'not-observed');
  const partial = a.status === 'partial' || b.status === 'partial';
  return measured(a.value - b.value, a.unit, 'derived', partial ? { status: 'partial', gap: a.gap ?? b.gap ?? 'not-observed' } : {});
}

const ref = (s: FarmSegment) => ({ visitId: s.visitId, slug: s.context.slug, tier: s.context.tier?.current ?? null });
const at = (s: FarmSegment, windowMin: number): FarmCheckpoint | undefined => s.checkpoints.find((c) => c.atActiveMin === windowMin);

/**
 * Compara a leitura mais recente que já tem checkpoint na janela com a anterior, de outra visita e outra rota.
 * `segments` em qualquer ordem; o aberto pode estar junto (endedAt null).
 */
export function compareSegments(segments: readonly FarmSegment[], windowMin: 30 | 60): FarmComparison {
  const list = [...segments].sort((x, y) => y.startedAt - x.startedAt);
  const open = list.find((s) => s.endedAt === null) ?? null;
  const missingMin = (s: FarmSegment | null) => (s && !at(s, windowMin) ? Math.max(0, Math.ceil(windowMin - s.activeMs / MIN)) : null);
  const a = list.find((s) => at(s, windowMin));
  if (!a) {
    return { windowMin, status: 'missing', minutesMissing: missingMin(open) ?? windowMin, a: open ? ref(open) : null, b: null, deltas: null, divergent: [], gap: 'no-checkpoint' };
  }
  const candidates = list.filter((s) => s !== a && s.visitId !== a.visitId && s.context.slug !== a.context.slug && at(s, windowMin));
  if (!candidates.length) {
    // O aberto ainda caminhando para a janela é a próxima chance de par.
    const pending = open && open !== a && open.context.slug !== a.context.slug ? missingMin(open) : null;
    return { windowMin, status: 'missing', minutesMissing: pending, a: ref(a), b: null, deltas: null, divergent: [], gap: 'no-checkpoint' };
  }
  const compatible = candidates.find((s) => divergence(a.context, s.context).length === 0);
  if (!compatible) {
    const b = candidates[0];
    return { windowMin, status: 'incompatible', minutesMissing: null, a: ref(a), b: ref(b), deltas: null, divergent: divergence(a.context, b.context), gap: 'conflict' };
  }
  const ra = at(a, windowMin)!.rates, rb = at(compatible, windowMin)!.rates;
  return {
    windowMin, status: 'ready', minutesMissing: null, a: ref(a), b: ref(compatible), divergent: [],
    deltas: { xpPerHour: delta(ra.xpPerHour, rb.xpPerHour), netGoldPerHour: delta(ra.netGoldPerHour, rb.netGoldPerHour), killsPerHour: delta(ra.killsPerHour, rb.killsPerHour) },
  };
}
