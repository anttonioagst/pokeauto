// Nota oficial do pokémon (0–10), a mesma da Calculadora e do Mercado do jogo.
// Reimplementação em TypeScript de /shared/nota-pokemon.mjs (NOTA_FORMULA_VERSAO 2, cliente v1.540.10) e do
// basesComRefino de /shared/refino-stats.mjs. Nada do jogo roda aqui: o módulo foi lido como texto e portado.
//
// Como o jogo calcula:
// 1. Soma dos stats de nascimento: Σ round((base + 2·IV) · qualidade^expo · mult), expo 0,95 em HP/Speed e 0,8 no
//    resto, mult = potência (P1 1×, P2 1,05×, P3 1,1×, P4 1,25×, P5 2×) × shiny 3×.
// 2. Score = posição log da soma entre o pior e o melhor pokémon da espécie de referência (bases 80).
// 3. Nota = score reescalado entre o pior (IV 6, Q 0,8, P1, normal) e o melhor (IV 192, Q 1,8, P5, shiny) da
//    própria espécie. Refino soma nos stats-base, mas os limites usam a espécie crua.
// Puro: sem Electron.
import type { BaseStats, SpeciesInfo } from '../autopilot/species';
import type { Dict } from '../pokeidle/protocol';
import { type Ancestor, type EvolutionIndex, ancestorsOf, evolutionIndex } from './ancestry';

export const NOTA_FORMULA_VERSAO = 2;

export const IV_POR_STAT = { min: 1, max: 32 };
const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'] as const;
type StatKey = (typeof STAT_KEYS)[number];
export const IV_MIN = STAT_KEYS.length * IV_POR_STAT.min;
export const IV_MAX = STAT_KEYS.length * IV_POR_STAT.max;

export const QUALIDADE_MIN = 0.8;
export const QUALIDADE_MAX = 1.8;
export const EXPO_QUALIDADE: Record<StatKey, number> = { hp: 0.95, atk: 0.8, def: 0.8, spAtk: 0.8, spDef: 0.8, speed: 0.95 };

export const POTENCIA_MIN = 1;
export const POTENCIA_MAX = 5;
export const BONUS_POTENCIA = [0, 0.05, 0.1, 0.25, 1];
export const MULT_SHINY_STATS = 3;
export const MULT_LENDARIO_STATS = 4;

export const REF_BASE: BaseStats = { hp: 80, atk: 80, def: 80, spAtk: 80, spDef: 80, speed: 80 };
/** Piso da nota de uma evolução: nota do ancestral + 0,1 por passo. */
export const GANHO_MIN_EVOLUCAO = 0.1;
/** Faixa mínima do Mercado para pokémon comum (shiny, P5 e lendário entram sempre). */
export const MERCADO_POKEMON_MIN = { level: 50, nota: 3.5 };

/** As 10 faixas da Calculadora: a nota vai para a primeira faixa com nota ≤ `ate`. */
export const FAIXAS_NOTA = [
  { id: 'extremamente-fraco', ate: 1 }, { id: 'fraco', ate: 2 }, { id: 'mediano', ate: 3 }, { id: 'razoavel', ate: 4 },
  { id: 'bom', ate: 5 }, { id: 'forte', ate: 6 }, { id: 'poderoso', ate: 7 }, { id: 'mitico', ate: 8 },
  { id: 'legendario', ate: 9 }, { id: 'divino', ate: 10 },
] as const;
export type FaixaNota = (typeof FAIXAS_NOTA)[number]['id'];

const limitar = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** Number(v) || fallback, como o cliente faz (0, NaN, null e texto inválido caem no fallback). */
const numOr = (v: unknown, fallback: number) => Number(v) || fallback;

export function faixaDaNota(n: unknown): FaixaNota {
  const v = Number(n);
  if (!Number.isFinite(v)) return FAIXAS_NOTA[0].id;
  return FAIXAS_NOTA.find((f) => v <= f.ate)?.id ?? 'divino';
}

export const atendeNotaMercado = (nota: number | null | undefined): boolean => nota != null && Number(nota) >= MERCADO_POKEMON_MIN.nota - 1e-9;

export const multPotencia = (n: number): number => 1 + (BONUS_POTENCIA[(Math.round(n) || 1) - 1] ?? 0);

export const multDeNascenca = (potencia: number, shiny: boolean, lendario = false): number =>
  multPotencia(potencia) * (shiny ? MULT_SHINY_STATS : 1) * (lendario ? MULT_LENDARIO_STATS : 1);

/** IVs espalhados a partir da soma (o que a Calculadora usa quando só há o total). */
export function ivsDeSoma(soma: unknown): Record<StatKey, number> {
  const s = limitar(Math.round(numOr(soma, IV_MIN)), IV_MIN, IV_MAX);
  const med = Math.floor(s / STAT_KEYS.length);
  const ivs = Object.fromEntries(STAT_KEYS.map((k) => [k, med])) as Record<StatKey, number>;
  for (let i = 0; i < s - med * STAT_KEYS.length; i++) ivs[STAT_KEYS[i % STAT_KEYS.length]]++;
  return ivs;
}

interface BirthArgs {
  iv?: number;
  ivs?: Dict | null;
  qualidade?: number;
  potencia?: number;
  shiny?: boolean;
  lendario?: boolean;
  bases?: BaseStats | null;
}

/** Soma dos 6 stats de nascimento (somaStatsNascimento). */
export function birthStatSum({ iv, ivs, qualidade, potencia, shiny = false, lendario = false, bases }: BirthArgs): number {
  const b = bases ?? REF_BASE;
  const spread: Dict = ivs ?? ivsDeSoma(iv);
  const q = limitar(numOr(qualidade, 1), QUALIDADE_MIN, QUALIDADE_MAX);
  const p = limitar(Math.round(numOr(potencia, POTENCIA_MIN)), POTENCIA_MIN, POTENCIA_MAX);
  const mult = multDeNascenca(p, shiny, lendario);
  let soma = 0;
  for (const k of STAT_KEYS) soma += Math.round((b[k] + 2 * numOr(spread[k], IV_POR_STAT.min)) * q ** EXPO_QUALIDADE[k] * mult);
  return soma;
}

function strengthLimits(bases?: BaseStats | null): { min: number; max: number } {
  const min = birthStatSum({ iv: IV_MIN, qualidade: QUALIDADE_MIN, potencia: POTENCIA_MIN, shiny: false, bases });
  const max = birthStatSum({ iv: IV_MAX, qualidade: QUALIDADE_MAX, potencia: POTENCIA_MAX, shiny: true, bases });
  return { min: Math.max(1, min), max: Math.max(min + 1, max) };
}

const REF_LIMITS = strengthLimits(REF_BASE);

/** notaDeForca: posição log da soma entre os limites, 0–10. */
function strengthGrade(soma: number, { min, max }: { min: number; max: number }): number {
  const s = limitar(numOr(soma, min), min, max);
  if (max <= min) return 0;
  const bruta = (10 * (Math.log(Math.max(1, s)) - Math.log(min))) / (Math.log(max) - Math.log(min));
  return round3(limitar(bruta, 0, 10));
}

/** scoreForca com limitesRef: 0–1 na régua da espécie de referência. */
const refScore = (args: BirthArgs): number => limitar(strengthGrade(birthStatSum(args), REF_LIMITS) / 10, 0, 1);

function speciesScoreLimits(bases?: BaseStats | null): { min: number; max: number } {
  const b = bases ?? REF_BASE;
  const min = refScore({ iv: IV_MIN, qualidade: QUALIDADE_MIN, potencia: POTENCIA_MIN, shiny: false, bases: b });
  const max = refScore({ iv: IV_MAX, qualidade: QUALIDADE_MAX, potencia: POTENCIA_MAX, shiny: true, bases: b });
  return { min, max: Math.max(min, max) };
}

function scoreToGrade(score: number, { min, max }: { min: number; max: number }): number {
  const s = limitar(numOr(score, min), min, max);
  if (max <= min) return 0;
  return round3((10 * (s - min)) / (max - min));
}

export interface NotaArgs {
  /** Soma dos IVs (6–192). Usada para espalhar os IVs quando `ivs` falta. */
  iv: number;
  ivs?: Dict | null;
  qualidade?: number;
  potencia?: number;
  shiny?: boolean;
  /** Stats-base com refino. */
  bases?: BaseStats | null;
  /** Stats-base crus da espécie (os limites da nota). Padrão: `bases`. */
  basesLimites?: BaseStats | null;
  /** Ancestrais da evolução: a nota nunca fica abaixo da nota do ancestral + 0,1 por passo. */
  basesAncestrais?: { bases: BaseStats; passos?: number }[] | null;
}

/** notaPokemon: só a nota e a faixa. */
export function officialNota(a: NotaArgs): { nota: number; faixa: FaixaNota } {
  const basesLimites = a.basesLimites ?? a.bases;
  const birth: BirthArgs = { iv: a.iv, ivs: a.ivs, qualidade: a.qualidade, potencia: a.potencia, shiny: a.shiny ?? false, bases: a.bases };
  let nota = scoreToGrade(refScore(birth), speciesScoreLimits(basesLimites));
  for (const { bases, passos } of a.basesAncestrais ?? []) {
    const anc = scoreToGrade(refScore({ ...birth, bases }), speciesScoreLimits(bases));
    nota = Math.max(nota, Math.min(10, anc + numOr(passos, 1) * GANHO_MIN_EVOLUCAO));
  }
  nota = round3(nota);
  return { nota, faixa: faixaDaNota(nota) };
}

const REFINAVEIS = ['hp', 'atk', 'def', 'spAtk', 'spDef'] as const;
const REFINO_TETO = 9999;

/** normalizarRefino: níveis inteiros 0–9999 por stat (Speed não refina); aceita objeto ou JSON. */
export function normalizeRefino(raw: unknown): Record<(typeof REFINAVEIS)[number], number> {
  let v = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
  const src = typeof v === 'object' && v !== null ? (v as Dict) : {};
  const out = {} as Record<(typeof REFINAVEIS)[number], number>;
  for (const k of REFINAVEIS) {
    const n = Math.floor(Number(src[k]) || 0);
    out[k] = n > 0 ? Math.min(REFINO_TETO, n) : 0;
  }
  return out;
}

/** basesComRefino: +1 no stat-base por nível de refino. */
export function basesWithRefino(base: BaseStats, refino: unknown): BaseStats {
  const r = normalizeRefino(refino);
  return { hp: base.hp + r.hp, atk: base.atk + r.atk, def: base.def + r.def, spAtk: base.spAtk + r.spAtk, spDef: base.spDef + r.spDef, speed: base.speed };
}

/** Stats-base que o próprio card traz (pk.bases), quando completos; aceita {hp…} ou {baseHp…}. */
function cardBases(pk: Dict): BaseStats | null {
  const b = pk.bases;
  if (typeof b !== 'object' || b === null || Array.isArray(b)) return null;
  const o = b as Dict;
  const pick = (k: string) => {
    const v = Number(o[k] ?? o[`base${k[0].toUpperCase()}${k.slice(1)}`]);
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const out = { hp: pick('hp'), atk: pick('atk'), def: pick('def'), spAtk: pick('spAtk'), spDef: pick('spDef'), speed: pick('speed') };
  return Object.values(out).every((v) => v !== null) ? (out as BaseStats) : null;
}

/** De onde vieram os stats-base: catálogo da espécie, o card (pk.bases) ou a régua de referência (aproximação). */
export type NotaSource = 'species' | 'card' | 'reference';

export interface NotaInfo {
  nota: number;
  source: NotaSource;
  /** true = sem espécie conhecida ou sem a linhagem dela: a nota pode ficar abaixo da do jogo. */
  approximate: boolean;
}

/**
 * Nota com a procedência. Ancestrais vêm do índice de evolução (ancestry.ts, registrado ao carregar o catálogo),
 * ou de `ancestors` quando passados. Sem catálogo, usa pk.bases; sem nada, a régua de referência (bases 80).
 */
export function pokemonNotaInfo(
  pk: Dict, species?: SpeciesInfo | null, ancestors?: readonly Ancestor[] | null, index: EvolutionIndex | null = evolutionIndex(),
): NotaInfo | null {
  const ivs = typeof pk.ivs === 'object' && pk.ivs !== null && !Array.isArray(pk.ivs) ? (pk.ivs as Dict) : null;
  // Desvio consciente: o cliente aceita `ivs: {}` (soma 0); aqui IVs sem nenhum número contam como desconhecidos.
  const hasIvs = ivs !== null && Object.values(ivs).some((v) => Number.isFinite(Number(v)) && v !== null && v !== '');
  const iv = pk.iv ?? pk.ivTotal ?? (hasIvs ? Object.values(ivs).reduce((s: number, v) => s + (Number(v) || 0), 0) : null);
  if (iv == null || !Number.isFinite(Number(iv))) return null;
  const raw = species ? species.base : cardBases(pk);
  const source: NotaSource = species ? 'species' : raw ? 'card' : 'reference';
  const speciesId = species?.pokeId ?? (Number.isInteger(Number(pk.speciesId)) ? Number(pk.speciesId) : null);
  const lineage = ancestors ?? (index && speciesId !== null && index.bases.has(speciesId) ? ancestorsOf(index, speciesId) : null);
  const nota = officialNota({
    iv: Math.round(Number(iv)),
    ivs,
    qualidade: numOr(pk.quality ?? pk.qualidade, 1),
    potencia: Math.min(POTENCIA_MAX, Math.max(POTENCIA_MIN, numOr(pk.potencia, 1))),
    shiny: !!pk.shiny,
    bases: raw ? basesWithRefino(raw, pk.refino) : null,
    basesLimites: raw,
    basesAncestrais: lineage?.map((a) => ({ bases: a.bases, passos: a.passos })) ?? null,
  }).nota;
  return { nota, source, approximate: source === 'reference' || lineage === null };
}

/**
 * notaDePokemon: a nota de um pokémon do jogo ({ivs | iv | ivTotal, quality, potencia, shiny, refino}).
 * null = sem IVs (o jogo também não dá nota sem eles). Sem a espécie, usa pk.bases ou a régua de referência
 * (bases 80), como o cliente faz. Com o catálogo de evolução carregado, aplica o piso ancestral (+0,1 por passo).
 */
export function pokemonNota(pk: Dict, species?: SpeciesInfo | null, ancestors?: readonly Ancestor[] | null): number | null {
  return pokemonNotaInfo(pk, species, ancestors)?.nota ?? null;
}
