// Ranking "Canais que mais pagam": pontos por hora assistida, medidos pelo saldo de cada canal.
// Lógica pura, usada pelo farmer (escolha de canal) e pela tela de Lives.
import type { DailyChannelStat, LivePlatform } from './types';
import { dayKeyOffset } from './livesStats';

/** Valor nominal do baú da Twitch (sem sub). */
export const CHEST_POINTS = 50;
/** Abaixo disso de tempo tocando, o pontos/h ainda oscila muito: a tela avisa "amostra curta". */
export const SHORT_SAMPLE_MS = 60 * 60_000;

/**
 * Multiplicador de sub sobre o ganho por tempo assistido (passivo + baú). Raid, sequência e outros
 * eventos não multiplicam.
 * - Twitch: 1,2x / 1,4x / 2x por tier (guia de pontos de canal da Twitch).
 * - Kick: preço único e o inscrito ganha o dobro no canal em que é sub (20 a cada 5 min em vez de 10).
 */
export interface SubOption { tier: string; mult: number; price: string; priceNote?: string }
export const SUB_OPTIONS: Record<LivePlatform, SubOption[]> = {
  twitch: [
    { tier: 'T1', mult: 1.2, price: 'R$ 9,90/mês' },
    { tier: 'T2', mult: 1.4, price: '≈ R$ 19,80/mês', priceNote: 'estimado: 2× o T1 (proporção da Twitch)' },
    { tier: 'T3', mult: 2, price: '≈ R$ 49,50/mês', priceNote: 'estimado: 5× o T1 (proporção da Twitch)' },
  ],
  kick: [{ tier: 'Sub', mult: 2, price: 'US$ 5/mês' }],
};

/** Ganho de um intervalo entre duas leituras, separado por origem. */
export interface GainSplit { passive: number; chest: number; bonus: number }

/**
 * Teto do ganho passivo num intervalo: 10 pontos a cada 5 min, com folga para sub T3/Kick (20) e
 * para o crédito que cai logo depois da leitura (+1 bloco).
 */
export function passiveCap(elapsedMs: number): number {
  return 20 * (Math.floor(Math.max(0, elapsedMs) / 300_000) + 1);
}

/**
 * Separa uma alta de saldo: primeiro os baús resgatados no intervalo (50 cada), depois o passivo até o
 * teto do intervalo; o que sobra é bônus (sequência de lives, raid, seguir, primeiro a assistir...).
 * Sem player tocando no intervalo não há passivo nem baú: tudo é bônus.
 */
export function splitGain(delta: number, elapsedMs: number, chests: number, wasPlaying: boolean): GainSplit {
  const d = Math.max(0, delta);
  if (!wasPlaying) return { passive: 0, chest: 0, bonus: d };
  const chest = Math.min(d, Math.max(0, chests) * CHEST_POINTS);
  const passive = Math.min(d - chest, passiveCap(elapsedMs));
  return { passive, chest, bonus: d - chest - passive };
}

export interface ChannelRank {
  platform: LivePlatform;
  slug: string;
  watchedMs: number;
  points: number;
  passive: number;
  chest: number;
  bonus: number;
  chests: number;
  /** Pontos por hora tocando (tudo). */
  perHour: number;
  passivePerHour: number;
  chestPerHour: number;
  bonusPerHour: number;
  /** Menos de 1 h tocando no período. */
  short: boolean;
  /** Dias com tempo tocando no período. */
  days: number;
  /** Média de horas tocando por dia com live. */
  hoursPerDay: number;
  /** Pontos por dia no ritmo medido (pontos/h × horas/dia). */
  pointsPerDay: number;
  /** Pontos/h estimados com cada sub (multiplica passivo e baú; bônus fica igual). */
  withSub: (SubOption & { perHour: number; gainPerHour: number })[];
}

/**
 * Registros antigos (antes da separação) só têm `points` e `chests`: o baú vale 50 cada e o resto
 * conta como passivo.
 */
function parts(h: DailyChannelStat): GainSplit {
  const known = { passive: h.passive ?? 0, chest: h.chestPoints ?? 0, bonus: h.bonus ?? 0 };
  // Dia que começou antes da separação: a parte sem origem segue a regra antiga.
  const rest = Math.max(0, h.points - known.passive - known.chest - known.bonus);
  const chest = Math.min(rest, Math.max(0, h.chests * CHEST_POINTS - known.chest));
  return { passive: known.passive + rest - chest, chest: known.chest + chest, bonus: known.bonus };
}

/** Ranking do período (canais com tempo tocando), do que mais paga por hora ao que menos paga. */
export function rankChannels(list: DailyChannelStat[], platform: LivePlatform, days: number, nowMs: number = Date.now()): ChannelRank[] {
  const cutoff = dayKeyOffset(nowMs, Math.max(1, days) - 1);
  const map = new Map<string, { watchedMs: number; points: number; chests: number; dates: Set<string> } & GainSplit>();
  for (const h of list) {
    if (h.platform !== platform || h.date < cutoff) continue;
    const s = map.get(h.slug) ?? { watchedMs: 0, points: 0, chests: 0, passive: 0, chest: 0, bonus: 0, dates: new Set<string>() };
    const p = parts(h);
    s.watchedMs += h.watchedMs; s.points += h.points; s.chests += h.chests;
    s.passive += p.passive; s.chest += p.chest; s.bonus += p.bonus;
    if (h.watchedMs > 0) s.dates.add(h.date);
    map.set(h.slug, s);
  }
  const out: ChannelRank[] = [];
  for (const [slug, s] of map) {
    if (s.watchedMs <= 0) continue;
    const hours = s.watchedMs / 3_600_000;
    const passivePerHour = s.passive / hours;
    const chestPerHour = s.chest / hours;
    const bonusPerHour = s.bonus / hours;
    const perHour = s.points / hours;
    const nDays = Math.max(1, s.dates.size);
    const hoursPerDay = hours / nDays;
    out.push({
      platform, slug, watchedMs: s.watchedMs, points: s.points, passive: s.passive, chest: s.chest, bonus: s.bonus, chests: s.chests,
      perHour, passivePerHour, chestPerHour, bonusPerHour,
      short: s.watchedMs < SHORT_SAMPLE_MS, days: s.dates.size, hoursPerDay, pointsPerDay: perHour * hoursPerDay,
      withSub: SUB_OPTIONS[platform].map((o) => {
        const watch = (passivePerHour + chestPerHour) * o.mult;
        return { ...o, perHour: watch + bonusPerHour, gainPerHour: watch - passivePerHour - chestPerHour };
      }),
    });
  }
  return out.sort((a, b) => b.perHour - a.perHour || b.watchedMs - a.watchedMs || a.slug.localeCompare(b.slug));
}

/** Horas de bônus do PokeIdle que `points` compram (cada resgate de `cost` dá `minutes`). */
export function bonusHours(points: number, cost: number, minutes = 60): number {
  return cost > 0 ? (points / cost) * (minutes / 60) : 0;
}

/**
 * Nota de cada canal para a escolha do farmer: pontos/h medido com amostra de 1 h ou mais; sem amostra
 * suficiente, a mediana dos medidos (assim canal novo ainda ganha vez de ser medido). `null` = sem dado algum.
 */
export function channelScores(list: DailyChannelStat[], platform: LivePlatform, days: number, nowMs: number = Date.now()): { scores: Map<string, number>; fallback: number | null } {
  const ranks = rankChannels(list, platform, days, nowMs);
  const solid = ranks.filter((r) => !r.short).map((r) => r.perHour).sort((a, b) => a - b);
  const fallback = solid.length ? solid[Math.floor((solid.length - 1) / 2)] : null;
  const scores = new Map<string, number>();
  for (const r of ranks) if (!r.short) scores.set(r.slug, r.perHour);
  return { scores, fallback };
}
