// Helpers puros de estatística de lives (usados pelo main, store e testes).
import type { DailyChannelStat, DailyLivesStat, LivePlatform } from './types';

export const HISTORY_DAYS = 90;

/** Data local `YYYY-MM-DD` (sempre fuso local, consistente para gravar e ler). */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Data local de `days` dias antes de `ms` (usa meio-dia para fugir de saltos de horário de verão). */
export function dayKeyOffset(ms: number, days: number): string {
  const d = new Date(ms);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return dayKey(d.getTime());
}

/** Mantém só os últimos 90 dias (inclui hoje), ordenado por data e plataforma. */
export function trimHistory(list: DailyLivesStat[], nowMs: number = Date.now()): DailyLivesStat[] {
  const cutoff = dayKeyOffset(nowMs, HISTORY_DAYS - 1);
  return list
    .filter((x) => x.date >= cutoff)
    .sort((a, b) => (a.date === b.date ? a.platform.localeCompare(b.platform) : a.date.localeCompare(b.date)));
}

export interface HistorySummary {
  days: 7 | 30 | 90;
  platform: LivePlatform | 'all';
  totals: { watchedMs: number; points: number; chests: number };
  /** Uma entrada por dia (do mais antigo ao de hoje), zeradas quando não houve atividade. */
  series: { date: string; watchedMs: number; points: number; chests: number }[];
}

export function summarizeHistory(history: DailyLivesStat[], days: 7 | 30 | 90, platform?: LivePlatform, nowMs: number = Date.now()): HistorySummary {
  const series: HistorySummary['series'] = [];
  const idx = new Map<string, number>();
  for (let i = days - 1; i >= 0; i--) {
    const date = dayKeyOffset(nowMs, i);
    idx.set(date, series.length);
    series.push({ date, watchedMs: 0, points: 0, chests: 0 });
  }
  const totals = { watchedMs: 0, points: 0, chests: 0 };
  for (const h of history) {
    if (platform && h.platform !== platform) continue;
    const i = idx.get(h.date);
    if (i === undefined) continue;
    series[i].watchedMs += h.watchedMs; series[i].points += h.points; series[i].chests += h.chests;
    totals.watchedMs += h.watchedMs; totals.points += h.points; totals.chests += h.chests;
  }
  return { days, platform: platform ?? 'all', totals, series };
}

/** Igual a trimHistory, para o histórico por canal. */
export function trimChannelHistory(list: DailyChannelStat[], nowMs: number = Date.now()): DailyChannelStat[] {
  const cutoff = dayKeyOffset(nowMs, HISTORY_DAYS - 1);
  return list
    .filter((x) => x.date >= cutoff)
    .sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : a.platform !== b.platform ? a.platform.localeCompare(b.platform) : a.slug.localeCompare(b.slug)));
}

export interface ChannelSummary { slug: string; points: number; chests: number; watchedMs: number }

/** Totais por canal no período (só canais com alguma atividade), do que mais rendeu ao que menos rendeu. */
export function summarizeChannels(list: DailyChannelStat[], days: 7 | 30 | 90, platform: LivePlatform, nowMs: number = Date.now()): ChannelSummary[] {
  const cutoff = dayKeyOffset(nowMs, days - 1);
  const map = new Map<string, ChannelSummary>();
  for (const h of list) {
    if (h.platform !== platform || h.date < cutoff) continue;
    const s = map.get(h.slug) ?? { slug: h.slug, points: 0, chests: 0, watchedMs: 0 };
    s.points += h.points; s.chests += h.chests; s.watchedMs += h.watchedMs;
    map.set(h.slug, s);
  }
  return [...map.values()]
    .filter((s) => s.points > 0 || s.chests > 0 || s.watchedMs > 0)
    .sort((a, b) => b.points - a.points || b.watchedMs - a.watchedMs || a.slug.localeCompare(b.slug));
}

/** Dia com mais pontos na série (null se nenhum ponto no período). */
export function bestDay(series: HistorySummary['series']): { date: string; points: number } | null {
  let best: { date: string; points: number } | null = null;
  for (const d of series) if (d.points > 0 && (!best || d.points > best.points)) best = { date: d.date, points: d.points };
  return best;
}
