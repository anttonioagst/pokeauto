// F5 · XP das reservas (XP Share). Estimativa pura, sem tocar no XP do treinador nem no do ativo.
//
//  - Até quatro reservas IDENTIFICADAS (pokemonId conhecido); sem identificação não há projeção individual.
//  - 5% do XP do ativo por abate elegível, cada uma: estimativa do anúncio de 08/12. Sem arredondamento presumido,
//    sem presumir crédito efetivo nem empilhamento com Loja ou casa.
//  - Medido por membro fica à parte da estimativa; nunca somados, nem entre membros.
import { FARM_LIMITS } from '../../../shared/farm';
import type { MemberXp, Reading, ReserveView, ReserveXpEntry, ReserveXpFn, ReserveXpInput } from '../../../shared/farm';
import { clip, estimate, fmt, gap, isNum, usable } from '../projections/common';

export const XP_SHARE_PCT = 5;
export const XP_SHARE_VERSION = 'xp-share-anuncio-2026-12-08' as const;

export interface ReserveXpEntryF5 extends ReserveXpEntry {
  /** Participação confirmada (true), recusada (false) ou não sabida (null). */
  eligible: boolean | null;
}

export interface ReserveViewF5 extends ReserveView {
  entries: ReserveXpEntryF5[];
  notes: string[];
}

/** Medido de um membro: uma fonte só (evento > delta > inferido), sem somar fontes do mesmo fato. */
function measuredFor(pokemonId: number, measured: readonly MemberXp[]): Reading {
  const mine = measured.filter((m) => m.role === 'reserve' && m.pokemonId === pokemonId);
  const pick = (['event', 'counter-delta', 'inferred'] as const).find((by) => mine.some((m) => m.by === by && isNum(m.xp)));
  if (!pick) {
    return mine.some((m) => m.xp === null) ? gap('xp', 'not-observed', 'XP do membro lido como desconhecido') : gap('xp', 'not-observed', 'sem XP medido deste membro');
  }
  const total = mine.filter((m) => m.by === pick && isNum(m.xp)).reduce((s, m) => s + (m.xp as number), 0);
  if (pick === 'inferred') return { value: total, unit: 'xp', source: 'derived', status: 'estimated', reason: 'inferido' };
  return { value: total, unit: 'xp', source: pick === 'event' ? 'event' : 'counter', status: 'measured' };
}

export function reserveXpDetailed(input: ReserveXpInput): ReserveViewF5 {
  const notes: string[] = [];
  const active = input.activeXpPerKill;
  const reserves = input.team.filter((m) => m.role === 'reserve');
  const identified = reserves.filter((m) => isNum(m.pokemonId));
  if (identified.length < reserves.length) notes.push('reserva sem identificação: sem projeção individual');
  if (identified.length > FARM_LIMITS.maxReserves) notes.push(`mais de ${FARM_LIMITS.maxReserves} reservas: só as ${FARM_LIMITS.maxReserves} primeiras`);
  const chosen = identified.slice(0, FARM_LIMITS.maxReserves);

  if (chosen.length === 0) return { entries: [], activeXpPerKill: active, gap: 'no-team', notes };

  const activeOk = usable(active) && active.unit === 'xp' && active.value >= 0;
  const activeGap = !active || active.unit !== 'xp' ? 'invalid-input' as const : (active.gap ?? 'not-observed');
  const entries: ReserveXpEntryF5[] = chosen.map((m) => {
    let est: Reading;
    if (!activeOk) est = gap('xp', activeGap, 'sem XP do ativo por abate');
    else if (m.eligible === false) est = gap('xp', 'below-requirement', 'reserva fora da participação');
    else {
      est = estimate(active.value * XP_SHARE_PCT / 100, 'xp',
        `${XP_SHARE_PCT}% de ${fmt(active.value)} XP do ativo por abate (anúncio 08/12; sem arredondamento presumido)`, XP_SHARE_VERSION);
      if (m.eligible === null) est.reason = clip(`${est.reason}; participação não confirmada`);
    }
    return { pokemonId: m.pokemonId, speciesId: m.speciesId, estimatePerKill: est, measuredTotal: measuredFor(m.pokemonId as number, input.measured), eligible: m.eligible };
  });
  const view: ReserveViewF5 = { entries, activeXpPerKill: active, notes };
  if (!activeOk) view.gap = activeGap;
  return view;
}

export const reserveXp = reserveXpDetailed satisfies ReserveXpFn;
