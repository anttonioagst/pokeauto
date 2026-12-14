// Rotas meta da comunidade + helpers de seleção (hunt / outland). Puro, sem Electron.
import type { Starter } from '../../shared/types';
import type { Dict, EstadoState } from '../pokeidle/protocol';

export interface HuntInfo { slug: string; name: string; minLevel: number; area?: string }
export interface OutlandTier { tier: number; minLevel: number; multiplier?: number }

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Normaliza `welcome.hunts` (array ou objeto por slug). Campos de nível são tolerantes. */
export function normalizeHunts(raw: unknown): HuntInfo[] {
  const list: [string | null, unknown][] = Array.isArray(raw)
    ? raw.map((h) => [null, h])
    : isObj(raw) ? Object.entries(raw) : [];
  const out: HuntInfo[] = [];
  for (const [key, h] of list) {
    if (!isObj(h)) continue;
    const slug = typeof h.slug === 'string' ? h.slug : key;
    if (!slug) continue;
    const minLevel = n(h.nivelMin) ?? n(h.minNivel) ?? n(h.lvMin) ?? n(h.nivel) ?? n(h.lvl) ?? 0;
    const info: HuntInfo = { slug, name: typeof h.nome === 'string' ? h.nome : slug, minLevel };
    if (typeof h.area === 'string') info.area = h.area;
    out.push(info);
  }
  return out.sort((a, b) => a.minLevel - b.minLevel);
}

// ---- Fórmulas puras do REA (PokeIdle v1.539.8, relatorio-pokeidle.md) ----
/** XP base por abate de um mob de nível `level`. Origem: REA `shared/sell-value.mjs → xpDoNivel`. */
export function xpForMobLevel(level: number): number {
  const n = level;
  return n <= 150 ? Math.floor(0.6 * n * n) + 8 : Math.round(13500 * Math.pow(n / 150, 1.25));
}

/** Ouro base por abate. Origem: REA `shared/sell-value.mjs → ouroPorKillDoNivel` (teto 15776 a partir de 25000). */
export function goldForMobLevel(level: number): number {
  const exponent = Math.log(6000 / 36) / Math.log(5000);
  return Math.round(36 * Math.min(25000, Math.max(1, level)) ** exponent);
}

/** recompensa-hunt.mjs: o teto vale só para a base. O excedente é loot. */
export function goldReward(level: number) {
  const base = goldForMobLevel(level);
  const total = Math.round(base * Math.max(1, level / 25000) ** 0.30 * 1.15);
  return { base, loot: total - base, total };
}

/** XP total acumulado do treinador no nível L (cúbica). Origem: REA `shared/boost-atrasados.mjs → xpTotalDoNivel`. */
export function trainerXpForLevel(level: number): number {
  const L = level;
  return Math.round((50 / 3) * (L ** 3 - 6 * L ** 2 + 17 * L - 12));
}

// ---- Marcos de nível da meta da comunidade ----
/** Gates reais de região (REA `escala-hunt-level.mjs`, pokeidle.blog.br, pokeidlegame.wiki). */
export const LEVEL_MILESTONES = [10, 150, 200, 500, 1000, 5000, 10000, 25000, 40000, 75000] as const;

export interface MetaBracket {
  id: string;
  minLevel: number;
  maxLevel: number;
  label: string;
  /** Fonte do gate (REA / comunidade). */
  source: string;
  /** Slugs preferidos da comunidade (filtrados pelo catálogo real; ausentes são ignorados). */
  prefer: string[];
}

const SRC_REA = 'REA escala-hunt-level.mjs';
const SRC_BLOG = 'pokeidle.blog.br';
const SRC_WIKI = 'pokeidlegame.wiki';

export const META_BRACKETS: MetaBracket[] = [
  { id: 'early', minLevel: 1, maxLevel: 9, label: 'Início (starter)', source: `${SRC_BLOG}, ${SRC_WIKI}`, prefer: [] },
  { id: 'kanto', minLevel: 10, maxLevel: 149, label: 'Kanto', source: `${SRC_REA}, ${SRC_BLOG}`, prefer: [] },
  { id: 'outland', minLevel: 150, maxLevel: 199, label: 'Outland (sem shiny)', source: `${SRC_REA} outland-tiers.mjs, ${SRC_BLOG}, ${SRC_WIKI}`, prefer: [] },
  { id: 'johto', minLevel: 200, maxLevel: 499, label: 'Johto', source: SRC_BLOG, prefer: [] },
  { id: 'hoenn', minLevel: 500, maxLevel: 999, label: 'Hoenn', source: `${SRC_REA}, ${SRC_BLOG}`, prefer: [] },
  { id: 'sinnoh', minLevel: 1000, maxLevel: 4999, label: 'Sinnoh', source: `${SRC_REA}, ${SRC_BLOG}`, prefer: [] },
  { id: 'unova', minLevel: 5000, maxLevel: 9999, label: 'Unova', source: SRC_REA, prefer: [] },
  { id: 'kalos', minLevel: 10000, maxLevel: 24999, label: 'Kalos', source: SRC_REA, prefer: [] },
  { id: 'alola', minLevel: 25000, maxLevel: 39999, label: 'Alola', source: SRC_REA, prefer: [] },
  { id: 'galar', minLevel: 40000, maxLevel: 74999, label: 'Galar', source: SRC_REA, prefer: [] },
  { id: 'paldea', minLevel: 75000, maxLevel: Infinity, label: 'Paldea', source: SRC_REA, prefer: [] },
];

export type StarterKey = 'squirtle' | 'charmander' | 'bulbasaur';

/** Rotas iniciais por starter (slugs candidatos; filtrados pelo catálogo; o benchmark de XP/h decide). */
export const STARTER_ROUTES: Record<StarterKey, { label: string; source: string; prefer: string[] }> = {
  squirtle: { label: 'Squirtle', source: `${SRC_BLOG}, ${SRC_WIKI}`, prefer: ['rota-1', 'route-1', 'viridian-forest'] },
  charmander: { label: 'Charmander', source: `${SRC_BLOG}, ${SRC_WIKI}`, prefer: ['rota-1', 'route-1', 'viridian-forest'] },
  bulbasaur: { label: 'Bulbasaur', source: `hertemus.com.br, ${SRC_BLOG}`, prefer: ['rota-1', 'route-1', 'viridian-forest'] },
};

export function bracketFor(level: number): MetaBracket {
  return META_BRACKETS.find((b) => level >= b.minLevel && level <= b.maxLevel) ?? META_BRACKETS[0];
}

/**
 * Candidatos de hunt para o benchmark. Estratégia:
 * 1. slugs preferidos (starter/marco) presentes no catálogo e liberados;
 * 2. completa com as hunts liberadas de maior `xpForMobLevel(minLevel)` (curva real do REA),
 *    deixando o benchmark de XP/h do AutopilotEngine dar a palavra final.
 */
export function pickMetaCandidates(level: number, hunts: HuntInfo[], starter: Starter, max = 3): string[] {
  const unlocked = hunts.filter((h) => h.minLevel <= level);
  const bySlug = new Set(unlocked.map((h) => h.slug));
  const bracket = bracketFor(level);
  const prefer = [
    ...(level < 10 && starter ? STARTER_ROUTES[starter].prefer : []),
    ...bracket.prefer,
  ].filter((s) => bySlug.has(s));
  const out = [...new Set(prefer)];
  const ranked = [...unlocked].sort((a, b) => xpForMobLevel(b.minLevel) - xpForMobLevel(a.minLevel));
  for (const h of ranked) {
    if (out.length >= max) break;
    if (!out.includes(h.slug)) out.push(h.slug);
  }
  return out.slice(0, Math.max(max, prefer.length));
}

// ---- Outland ----
/** Âncoras reais (nível, multiplicador). Origem: REA `shared/outland-tiers.mjs`. */
export const OUTLAND_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [150, 1], [500, 1.1], [1000, 1.25], [2250, 2], [5000, 3], [10000, 4], [40000, 10], [65000, 20],
];

function outlandMultiplier(level: number): number {
  const A = OUTLAND_ANCHORS;
  if (level <= A[0][0]) return A[0][1];
  for (let i = 1; i < A.length; i++) {
    if (level <= A[i][0]) {
      const [l0, m0] = A[i - 1], [l1, m1] = A[i];
      return m0 + ((m1 - m0) * (level - l0)) / (l1 - l0);
    }
  }
  return A[A.length - 1][1];
}

/**
 * Fallback (40 degraus, nível 150 → 65000) caso `welcome.outlandTiers` não traga requisito de nível.
 * Níveis interpolados geometricamente entre as âncoras extremas do REA; multiplicador ×1 → ×20 pelas âncoras.
 * O servidor sempre tem prioridade. Outland não gera shiny.
 */
export const OUTLAND_TABLE: OutlandTier[] = Array.from({ length: 40 }, (_, i) => {
  const first = OUTLAND_ANCHORS[0][0], last = OUTLAND_ANCHORS[OUTLAND_ANCHORS.length - 1][0];
  const minLevel = i === 0 ? first : i === 39 ? last : Math.round(first * Math.pow(last / first, i / 39));
  return { tier: i + 1, minLevel, multiplier: Math.round(outlandMultiplier(minLevel) * 100) / 100 };
});

export function normalizeOutland(raw: unknown): OutlandTier[] {
  const list: [string | null, unknown][] = Array.isArray(raw)
    ? raw.map((t, i) => [String(i + 1), t])
    : isObj(raw) ? Object.entries(raw) : [];
  const out: OutlandTier[] = [];
  for (const [key, t] of list) {
    if (typeof t === 'number') { out.push({ tier: Number(key), minLevel: t }); continue; }
    if (!isObj(t)) continue;
    const tier = n(t.tier) ?? n(t.nivelTier) ?? Number(key);
    const minLevel = n(t.nivelMin) ?? n(t.minNivel) ?? n(t.lvMin) ?? n(t.nivel) ?? n(t.req);
    if (!Number.isFinite(tier) || minLevel === null) continue;
    // Multiplicador só quando o catálogo do servidor o traz (positivo); a tabela de fallback não comprova nada.
    const mult = n(t.multiplier) ?? n(t.mult) ?? n(t.multiplicador);
    out.push(mult !== null && mult > 0 ? { tier, minLevel, multiplier: mult } : { tier, minLevel });
  }
  return out.sort((a, b) => a.tier - b.tier);
}

// The official client uses legacy values 1–8 or the current ladder 101–140.
export const knownOutlandTier = (tier: number): boolean =>
  Number.isInteger(tier) && ((tier >= 1 && tier <= 8) || (tier >= 101 && tier <= 140));

/** Maior tier de Outland liberado para o nível dado (`maxTier` opcional vem do estado). */
export function pickOutlandTier(level: number, rawTiers: unknown, maxTier?: number | null): number | null {
  const parsed = normalizeOutland(rawTiers);
  const table = parsed.length ? parsed : OUTLAND_TABLE;
  let best: number | null = null;
  for (const t of table) {
    if (t.minLevel <= level && (maxTier == null || t.tier <= maxTier)) best = t.tier;
  }
  return best;
}

// ---- Multiplicadores de tipo (meta da comunidade) ----
/** ×2 → 2.5 · ×4 → 5.5 · ×0.5 → 0.333 · ×0.25 → 0.111. */
export function effectiveTypeMultiplier(raw: number): number {
  if (raw >= 4) return 5.5;
  if (raw >= 2) return 2.5;
  if (raw === 0) return 0;
  if (raw <= 0.25) return 0.111;
  if (raw <= 0.5) return 0.333;
  return raw;
}

/** Multiplicador efetivo de um tipo atacante contra os tipos defensores (usa `tabelaTipos[atk][def]`). */
export function typeAdvantage(attacker: string, defenders: string[], tabelaTipos: unknown): number {
  if (!isObj(tabelaTipos)) return 1;
  const row = tabelaTipos[attacker];
  if (!isObj(row)) return 1;
  let raw = 1;
  for (const d of defenders) {
    const m = n(row[d]);
    if (m !== null) raw *= m;
  }
  return effectiveTypeMultiplier(raw);
}

// ---- Dia sazonal: vira às 18h BRT (UTC-3 → 21:00 UTC) ----
export const SEASON_ROLLOVER_UTC_HOUR = 21;

/** Chave (YYYY-MM-DD) do "dia sazonal" corrente; muda às 18h BRT. */
export function seasonKey(nowMs: number): string {
  const shifted = new Date(nowMs - SEASON_ROLLOVER_UTC_HOUR * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}

// ---- Nível do jogador a partir do estado ----
export function playerLevel(estado: EstadoState): number {
  const direct = n(estado.nivel) ?? n(estado.level) ?? n(estado.lvl);
  if (direct !== null) return direct;
  let max = 0;
  for (const pk of Object.values(estado.pokemons)) {
    const l = n(pk.nivel) ?? n(pk.level) ?? n(pk.lvl) ?? 0;
    if (l > max) max = l;
  }
  return max;
}
