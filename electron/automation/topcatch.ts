// Top Catch da semana: espécies diferentes capturadas com bola nesta semana (wiki oficial 2026-12-11, "Top Catch da semana").
// - A semana vai de domingo 00:00 a sábado 23:59 (Brasília, UTC−3, sem horário de verão).
// - Conta a captura com bola (evento de batalha {k:'capturado'}); evolução, ovo e compra no Mercado não contam.
// - A Pokédex não zera: espécie antiga conta de novo na semana nova; a mesma espécie duas vezes na semana conta uma.
// Só leitura: não há comando do jogo para isso. Mostra a fila de espécies que faltam na semana e a projeção até a virada.
// Puro: sem Electron, testável em Node.
import type { TopCatchState } from '../../shared/types';
import type { DexEntry, HuntEntry } from './pokedex';
import { missingTargets } from './pokedex';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const BRT = -3 * HOUR;
/** 1970-01-04 foi domingo: âncora para a semana de domingo em Brasília. */
const SUNDAY_ANCHOR = 3 * DAY;

/** Início (UTC ms) da semana do Top Catch que contém `serverNow`. */
export function topCatchWeekStart(serverNow: number): number {
  const local = serverNow + BRT;
  return Math.floor((local - SUNDAY_ANCHOR) / WEEK) * WEEK + SUNDAY_ANCHOR - BRT;
}

export const topCatchResetAt = (serverNow: number): number => topCatchWeekStart(serverNow) + WEEK;

export const emptyTopCatch = (serverNow: number): TopCatchState => ({ week: topCatchWeekStart(serverNow), since: serverNow, caught: [] });

/** Estado salvo normalizado para a semana atual (semana passada não bloqueia captura nova). */
export function currentTopCatch(saved: TopCatchState | undefined, serverNow: number): TopCatchState {
  const week = topCatchWeekStart(serverNow);
  if (!saved || saved.week !== week || !Array.isArray(saved.caught)) return { week, since: saved && saved.week === week ? saved.since : serverNow, caught: [] };
  return saved;
}

/** Registra uma captura com bola. Devolve o novo estado, ou null se não mudou (espécie já contada na semana). */
export function recordTopCatch(saved: TopCatchState | undefined, pokeId: number | null, serverNow: number): TopCatchState | null {
  const cur = currentTopCatch(saved, serverNow);
  const changedWeek = cur !== saved;
  if (pokeId === null || !(pokeId > 0) || cur.caught.includes(pokeId)) return changedWeek ? cur : null;
  return { ...cur, caught: [...cur.caught, pokeId] };
}

export interface TopCatchView {
  caught: number;
  /** Espécies das hunts liberadas que ainda não entraram nesta semana. */
  remaining: number;
  queue: { pokeId: number; name: string; slug: string; huntLevel: number }[];
  resetAt: number;
  /** Projeção até a virada pelo ritmo desde que o app começou a contar (null = pouco tempo de amostra). */
  projected: number | null;
  /** O app começou a contar no meio da semana: capturas anteriores não aparecem. */
  partial: boolean;
}

/**
 * Fila da semana: espécies das hunts liberadas pelo nível (fora da Outland e das hunts arriscadas) ainda não capturadas
 * nesta semana, das hunts mais baixas primeiro (mais abates por hora e menos risco de nocaute).
 */
export function topCatchView(state: TopCatchState, hunts: HuntEntry[], level: number, serverNow: number, opts: { risky?: Set<string>; limit?: number } = {}): TopCatchView {
  const weekDex: Record<string, DexEntry> = {};
  for (const id of state.caught) weekDex[String(id)] = { k: 0, c: 1 };
  const all = missingTargets(weekDex, hunts, level, { risky: opts.risky }).sort((a, b) => a.huntLevel - b.huntLevel || a.pokeId - b.pokeId);
  const resetAt = state.week + WEEK;
  const elapsed = serverNow - state.since;
  const projected = elapsed >= 2 * HOUR && state.caught.length
    ? Math.min(state.caught.length + all.length, Math.floor(state.caught.length + (state.caught.length / elapsed) * Math.max(0, resetAt - serverNow)))
    : null;
  return {
    caught: state.caught.length, remaining: all.length,
    queue: all.slice(0, opts.limit ?? 5).map((t) => ({ pokeId: t.pokeId, name: t.name, slug: t.slug, huntLevel: t.huntLevel })),
    resetAt, projected, partial: state.since > state.week + 60_000,
  };
}

const fmtLeft = (ms: number): string => {
  const h = Math.max(0, Math.floor(ms / HOUR));
  return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${h} h`;
};

/** Linha da rotina "Top Catch" no painel. */
export function topCatchMessage(v: TopCatchView, serverNow: number): string {
  const head = `${v.caught} espécie(s) com bola nesta semana${v.partial ? ' (contando desde que o app abriu)' : ''}; vira em ${fmtLeft(v.resetAt - serverNow)}.`;
  if (!v.remaining) return `${head} Nenhuma espécie nova nas hunts liberadas.`;
  const next = v.queue.map((q) => `${q.name} (${q.slug})`).join(', ');
  const proj = v.projected !== null ? ` No ritmo atual, ${v.projected} até a virada.` : '';
  return `${head} Faltam ${v.remaining}: ${next}${v.remaining > v.queue.length ? '…' : ''}.${proj}`;
}
