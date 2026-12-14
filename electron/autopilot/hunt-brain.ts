// Cérebro de hunt: estima, para cada hunt liberada, o XP/h do treinador e do pokémon em campo e o risco, pelas
// fórmulas do jogo (combat.ts), e calibra com o que a conta mediu de verdade (benchmark e blocos travados),
// guardado em disco por conta. Também guarda o teto de nível das hunts, com o motivo, a hora e quem lutava: desce
// quando o time cai no Centro, sobe um degrau por vez com combate sem nocaute e vence (2 h, ativo +3 níveis, outro
// ativo ou teto sem origem) para ser reavaliado.
// A decisão final de troca continua no ranking (ranking.ts: risco alto fora, ganho mínimo de 10%).
// Puro: sem Electron, testável em Node.
import type { HuntBrainRow, HuntBrainView, HuntMemoryData, HuntMetric, HuntObjective, HuntRisk, HuntSampleRecord } from '../../shared/types';
import { type HuntEntry, huntRequirement } from '../automation/pokedex';
import type { Dict } from '../pokeidle/protocol';
import {
  CD_GOLPE_MS, CD_MOVIMENTO_MEDIO_MS, MAX_MOBS, MS_DESLOC_MS, MS_ONDA, type Fighter, type TypeTable, WILD_FIRST_HIT_MS, expectedDps, killsPerHour,
  ownedFighter, seasonalMult, typePt, wildFighter, wildHitDps, xpPerKill,
} from './combat';
import { computeRisk, objectiveValue } from './ranking';
import { goldReward } from './routes-meta';
import type { SpeciesInfo } from './species';

const HOUR = 3_600_000;

/** Perda de HP do ativo por abate (fração do HP máximo) que separa os riscos. */
export const RISK_MEDIUM_LOSS = 0.2;
export const RISK_HIGH_LOSS = 0.5;
/** Desconto do valor por risco (tempo de poção, desmaios, idas ao Centro). */
const RISK_DISCOUNT: Record<'low' | 'medium' | 'high', number> = { low: 1, medium: 0.85, high: 0.4 };
/**
 * Risco antes da primeira morte: chance de o time cair numa luta pela perda média de HP por abate (L, fração do HP
 * máximo), p = L^2,5. Passa por (1, 1): quem perde o HP inteiro numa luta média cai sempre. O expoente vem dos dados
 * reais (record.huntMemory, 11/12): rhyhorn com o Squirtle Nv 30 (L ≈ 0,25) caiu 1× em ~33 abates (p ≈ 0,03); o
 * weepinbell com o Charmander Nv 31–34 (L 0,25–0,4) e o resto (L ≤ 0,2) não caíram nas amostras. Bandos encostando
 * juntos e o sorteio alto do dano é o que derruba antes de L chegar a 1. Luta mais longa que TTK_MAX_S: risco alto.
 */
export const DEATH_CURVE_EXP = 2.5;
export const TTK_MAX_S = 60;
/** Tempo fora depois do desmaio do time (Centro e volta). */
export const DEATH_DOWNTIME_S = 8;
/** O desmaio do time tira 10% do XP que o treinador já tem dentro do nível (app.js FRAC_MORTE_PADRAO). */
export const DEATH_XP_FRACTION = 0.1;

/** Chance de o time cair numa luta, pela perda média de HP por abate. */
export function deathChancePerFight(loss: number | null): number {
  if (loss === null || !(loss > 0)) return 0;
  return Math.min(1, loss ** DEATH_CURVE_EXP);
}

/** XP/h líquido de mortes: tira o tempo fora e o XP perdido a cada desmaio. */
export function netOfDeaths(xph: number, deathsPerHour: number, deathXpCost: number): number {
  if (!(deathsPerHour > 0)) return xph;
  const uptime = 1 / (1 + (deathsPerHour * DEATH_DOWNTIME_S) / 3600);
  return xph * uptime - deathsPerHour * Math.max(0, deathXpCost);
}

/** Medição vale para o mesmo pokémon até essa diferença de nível. */
export const SAMPLE_LEVEL_SLACK = 3;
/** Medição perde metade do peso a cada X. */
export const SAMPLE_HALF_LIFE_MS = 6 * HOUR;
/** Medição recente: hunt não precisa de benchmark de novo. */
export const FRESH_MS = 2 * HOUR;
export const FRESH_MINUTES = 5;
export const MAX_SAMPLES = 80;
/** Escala do tempo de abate aprendida fica entre esses limites. */
export const ALPHA_MIN = 0.1;
export const ALPHA_MAX = 4;
/** Teto de nível vence depois disso sem mudar de degrau: volta a reavaliar todas as hunts liberadas. */
export const CEILING_TTL_MS = 2 * HOUR;
/** Teto vence quando o ativo sobe esses níveis desde que ele foi definido (o time ficou mais forte). */
export const CEILING_LEVEL_SLACK = 3;

export interface BrainInput {
  trainerLevel: number;
  /** Quem vai lutar (o ativo planejado: o inicial no foco do plano). */
  active: Dict | null;
  /** Quem está de fato em campo agora (estado.activeId); difere de `active` durante o treino do time. */
  inField?: Dict | null;
  hunts: HuntEntry[];
  species(pokeId: number, name?: string): SpeciesInfo | null;
  table: TypeTable;
  wildHpMult: number;
  wildDmgMult: number;
  /**
   * Multiplicador de XP vigente: o medido nos abates (XP com bônus ÷ XP base do evento de morte) quando há amostra;
   * senão VIP, XP Boost, guild, Twitch/Kick, evento do servidor e Atrasados pelo estado.
   */
  xpMult: { trainer: number; pokemon: number };
  /** XP do treinador perdido se o time desmaiar agora (10% do XP dentro do nível; 0 com o Boost dos Atrasados). */
  deathXpCost?: number;
  /** Tipo do dia sazonal e se a conta está no Shield do Novato. */
  dayType: string | null;
  shield: boolean;
  /** Gold por HP curado com a poção mais em conta (null = sem loja). */
  goldPerHp: number | null;
}

export interface HuntEstimate {
  slug: string;
  name: string;
  level: number;
  mobNames: string;
  mobTypes: string[];
  /** Efetividade (da hunt) do nosso melhor golpe contra os mobs e o tipo dele. */
  eff: number;
  attackType: string | null;
  killSec: number | null;
  /** Tempo de abate pela fórmula, sem a escala aprendida (ms). */
  rawKillMs?: number;
  points?: number;
  killsPerHour: number;
  xpPerKill: number;
  trainerXpPerHour: number;
  pokemonXpPerHour: number;
  goldPerHour: number;
  /** Fração do HP do ativo perdida por abate (null = sem dados). */
  hpLossPerKill: number | null;
  risk: 'low' | 'medium' | 'high';
  /** false = o ativo não mata um mob antes de desmaiar (ou não causa dano). */
  viable: boolean;
  potionGoldPerHour: number | null;
  /** Desmaios do time por hora previstos pela fórmula (antes de qualquer morte medida). */
  deathsPerHour: number;
  /** XP do treinador perdido por desmaio. */
  deathXpCost: number;
  /** XP/h do treinador descontado pelo risco e pelas mortes previstas (sem calibração). */
  netXpPerHour: number;
}

/** Estimativa de uma hunt para o ativo dado. null = hunt sem espécie conhecida. */
export function estimateHunt(h: HuntEntry, me: Fighter, input: BrainInput, alpha = 1, simultaneousTargets = 1): HuntEstimate | null {
  const mobs = h.species.map((s) => ({ s, sp: input.species(s.pokeId, s.name) })).filter((x): x is { s: typeof x.s; sp: SpeciesInfo } => x.sp !== null);
  if (!mobs.length) return null;
  const totalPts = mobs.reduce((t, m) => t + Math.max(1, m.s.points), 0);
  let killMs = 0;
  const fights: { w: number; sec: number; hit: number }[] = [];
  let effSum = 0;
  let attackType: string | null = null;
  let bestW = -1;
  let dead = false;
  const types = new Set<string>();
  for (const { s, sp } of mobs) {
    const w = Math.max(1, s.points) / totalPts;
    const mob = wildFighter(sp, h.level, input.wildHpMult);
    sp.types.forEach((t) => types.add(t));
    const day = input.dayType;
    const ours = expectedDps(me, mob, { table: input.table, mult: seasonalMult(day, me.types, input.shield ? [] : mob.types) });
    // Só o selvagem em luta revida, um golpe a cada 1,4 s (antes somava a recarga de todos os golpes dele).
    const theirs = wildHitDps(mob, me, { table: input.table, mult: input.wildDmgMult * seasonalMult(day, input.shield ? [] : mob.types, me.types) });
    if (ours.dps <= 0) { dead = true; continue; }
    const t = mob.maxHp / ours.dps;
    killMs += w * t * 1000;
    fights.push({ w, sec: t, hit: theirs });
    effSum += w * ours.bestEff;
    if (w > bestW) { bestW = w; attackType = ours.bestType; }
  }
  const pts = h.species.reduce((t, s) => t + Math.max(0, s.points), 0) || mobs.length;
  const xpk = xpPerKill(h.level);
  const deathXpCost = Math.max(0, input.deathXpCost ?? 0);
  if (dead && killMs === 0) {
    return {
      slug: h.slug, name: h.name, level: h.level, mobNames: mobs.map((m) => m.sp.name).join('/'), mobTypes: [...types], eff: 0, attackType: null,
      killSec: null, killsPerHour: 0, xpPerKill: xpk, trainerXpPerHour: 0, pokemonXpPerHour: 0, goldPerHour: 0,
      hpLossPerKill: null, risk: 'high', viable: false, potionGoldPerHour: null, deathsPerHour: 0, deathXpCost, netXpPerHour: 0,
    };
  }
  // alpha: escala do tempo de abate aprendida nas medições (o dano recebido escala junto: luta mais curta, menos dano).
  // O selvagem só começa a bater ~250 ms depois de encostar.
  killMs *= alpha;
  let dmgTaken = 0;
  for (const f of fights) dmgTaken += f.w * f.hit * Math.max(0, f.sec * alpha - WILD_FIRST_HIT_MS / 1000);
  const kph = killsPerHour(killMs, pts, simultaneousTargets);
  const loss = me.maxHp > 0 ? dmgTaken / me.maxHp : null;
  const viable = !dead && (loss === null || loss < 1);
  const longFight = killMs / 1000 > TTK_MAX_S;
  const risk: HuntEstimate['risk'] = !viable || longFight || (loss !== null && loss >= RISK_HIGH_LOSS) ? 'high' : loss !== null && loss >= RISK_MEDIUM_LOSS ? 'medium' : 'low';
  const trainerXp = kph * xpk * input.xpMult.trainer;
  const deathsPerHour = viable ? kph * deathChancePerFight(loss) : 0;
  return {
    slug: h.slug, name: h.name, level: h.level, mobNames: mobs.map((m) => m.sp.name).join('/'), mobTypes: [...types],
    eff: Math.round(effSum * 1000) / 1000, attackType,
    killSec: Math.round(killMs / 100) / 10,
    rawKillMs: Math.round(killMs / alpha),
    points: pts,
    killsPerHour: Math.round(kph),
    xpPerKill: xpk,
    trainerXpPerHour: Math.round(trainerXp),
    pokemonXpPerHour: Math.round(kph * xpk * input.xpMult.pokemon),
    goldPerHour: Math.round(kph * goldReward(h.level).total),
    hpLossPerKill: loss === null ? null : Math.round(loss * 1000) / 1000,
    risk,
    viable,
    potionGoldPerHour: input.goldPerHp !== null ? Math.round(kph * dmgTaken * input.goldPerHp) : null,
    deathsPerHour: Math.round(deathsPerHour * 10) / 10,
    deathXpCost: Math.round(deathXpCost),
    netXpPerHour: viable ? Math.max(0, Math.round(netOfDeaths(trainerXp * RISK_DISCOUNT[risk], deathsPerHour, deathXpCost))) : 0,
  };
}

// ---------------------------------------------------------------- memória medida (persistida)

export const emptyMemory = (): HuntMemoryData => ({ samples: [], ceiling: null });

export function normalizeMemory(m: unknown): HuntMemoryData {
  const o = typeof m === 'object' && m !== null ? (m as Partial<HuntMemoryData>) : {};
  const samples = (Array.isArray(o.samples) ? o.samples : []).filter((s): s is HuntSampleRecord =>
    !!s && typeof s.slug === 'string' && Number.isFinite(s.at) && Number.isFinite(s.minutes) && Number.isFinite(s.xph));
  const ceiling = typeof o.ceiling === 'number' && o.ceiling > 0 ? o.ceiling : null;
  const out: HuntMemoryData = { samples: samples.slice(-MAX_SAMPLES), ceiling };
  if (ceiling === null) return out;
  if (Number.isFinite(o.ceilingAt)) out.ceilingAt = o.ceilingAt;
  if (typeof o.ceilingWhy === 'string') out.ceilingWhy = o.ceilingWhy;
  const by = o.ceilingBy;
  if (by && Number.isFinite(by.level)) out.ceilingBy = { speciesId: Number.isFinite(by.speciesId) ? by.speciesId : null, level: by.level };
  return out;
}

/**
 * Minutos de combate sem nocaute desde `since`: medições com XP (benchmark ou bloco) depois do último nocaute.
 * Conta qualquer hunt, não só as do degrau do teto: senão um teto baixo nunca sobe, porque o benchmark só mede
 * abaixo dele.
 */
export function cleanMinutesSince(m: HuntMemoryData, since: number): { minutes: number; lastDeathAt: number | null } {
  let lastDeathAt: number | null = null;
  for (const s of m.samples) if (s.deaths > 0 && s.at >= since && (lastDeathAt === null || s.at > lastDeathAt)) lastDeathAt = s.at;
  const from = lastDeathAt ?? since;
  let minutes = 0;
  for (const s of m.samples) if (s.deaths === 0 && s.xph > 0 && s.at > from) minutes += s.minutes;
  return { minutes: Math.round(minutes * 10) / 10, lastDeathAt };
}

type BattleSample = HuntSampleRecord & { conditions?: string; kph?: number };

/** Indivíduo e modificadores de combate. O nível fica de fora: measuredFor já aceita ±3 níveis, e o level-up não deve zerar a medição. */
function conditions(i: BrainInput, pk = i.active): string {
  return JSON.stringify([pk?.id, pk?.speciesId, i.dayType, i.shield, i.wildHpMult, i.wildDmgMult]);
}

export const addSample = (m: HuntMemoryData, s: BattleSample): HuntMemoryData => ({ ...m, samples: [...m.samples, s].slice(-MAX_SAMPLES) });

const recency = (age: number): number => 0.5 ** (Math.max(0, age) / SAMPLE_HALF_LIFE_MS);

/** Escala do tempo de abate que explica uma medição: resolve abates/h medidos = killsPerHour(α × killMs). */
export function alphaOf(sm: HuntSampleRecord): number | null {
  if (!sm.killMs || !sm.xpk || !sm.mult || sm.xph <= 0 || sm.deaths > 0) return null;
  const kph = (sm as BattleSample).kph ?? sm.xph / (sm.xpk * sm.mult);
  const per = Math.min(MAX_MOBS, Math.max(1, sm.points ?? 16));
  // killsPerHour: per / ((per × (T + 2600) + 2600) / 1000) × 3600 → T
  const T = ((per * 3_600_000) / kph - MS_ONDA) / per - MS_DESLOC_MS - CD_MOVIMENTO_MEDIO_MS;
  return Math.min(ALPHA_MAX, Math.max(ALPHA_MIN, Math.max(CD_GOLPE_MS, T) / sm.killMs));
}

/**
 * Escala do tempo de abate da conta (média geométrica pesada por minutos e recência, últimas 24 h, sem nocaute).
 * O tempo fixo entre mobs (deslocamento, onda) não escala; por isso uma conta que mata rápido rende muito mais
 * nas hunts altas, que é o que um fator único de XP não enxergaria.
 */
export function calibrationAlpha(m: HuntMemoryData, now: number, key?: string): number {
  let wsum = 0;
  let lsum = 0;
  for (const s of m.samples) {
    if (key && (s as BattleSample).conditions !== key) continue;
    const age = now - s.at;
    const a = age <= 24 * HOUR && s.minutes >= 1 ? alphaOf(s) : null;
    if (a === null) continue;
    const w = s.minutes * recency(age);
    wsum += w;
    lsum += w * Math.log(a);
  }
  return wsum > 0 ? Math.exp(lsum / wsum) : 1;
}

export interface Measured { kph: number; xph: number; minutes: number; deaths: number; at: number }

/** O que já foi medido nessa hunt com o mesmo pokémon (±3 níveis), nas últimas 12 h. */
export function measuredFor(m: HuntMemoryData, slug: string, speciesId: number | null, level: number, now: number, key?: string, mult = 1): Measured | null {
  let w = 0;
  let x = 0;
  let kills = 0;
  let minutes = 0;
  let deaths = 0;
  let at = 0;
  for (const s of m.samples) {
    if (s.slug !== slug || now - s.at > 12 * HOUR || s.speciesId !== speciesId || Math.abs(s.level - level) > SAMPLE_LEVEL_SLACK) continue;
    const sample = s as BattleSample;
    if ((key && sample.conditions !== key) || !s.xpk || !s.mult || s.minutes <= 0) continue;
    const kph = sample.kph ?? s.xph / (s.xpk * s.mult);
    if (!Number.isFinite(kph) || kph < 0) continue;
    const ww = s.minutes * recency(now - s.at);
    w += ww;
    kills += ww * kph;
    x += ww * kph * s.xpk * mult;
    minutes += s.minutes;
    deaths += s.deaths;
    at = Math.max(at, s.at);
  }
  return w > 0 ? { kph: kills / w, xph: x / w, minutes, deaths, at } : null;
}

/** Peso do medido contra a estimativa: 5 min ≈ 1/3, 20 min ≈ 2/3, nunca 100% (o time muda). */
export const measuredWeight = (minutes: number): number => Math.min(0.85, minutes / (minutes + 10));

// ---------------------------------------------------------------- cérebro

export interface RankedHunt extends HuntEstimate {
  /** XP/h esperado: estimativa com o tempo de abate calibrado, com o medido da hunt por cima. */
  value: number;
  measured: Measured | null;
}

export interface HuntBrainDeps {
  input(): BrainInput | null;
  memory(): HuntMemoryData;
  save(m: HuntMemoryData): void;
  now(): number;
}

const fmtK = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000).toLocaleString('pt-BR')} mil` : String(Math.round(n)));
const fmtEff = (e: number): string => `×${(Math.round(e * 100) / 100).toLocaleString('pt-BR')}`;
const RISK_PT: Record<'low' | 'medium' | 'high', string> = { low: 'risco baixo', medium: 'risco médio', high: 'risco alto' };

export class HuntBrain {
  private why: string | null = null;
  private cache: { key: string; at: number; fighter: { f: Fighter; speciesId: number | null } | null } | null = null;

  constructor(private deps: HuntBrainDeps) {}

  /** Quem luta (convertido para Fighter), com cache curto. */
  private fighter(input: BrainInput): { f: Fighter; speciesId: number | null } | null {
    const pk = input.active;
    if (!pk) return null;
    const key = `${pk.id}:${pk.speciesId}:${pk.level}:${pk.maxHp}`;
    const now = this.deps.now();
    if (this.cache && this.cache.key === key && now - this.cache.at < 60_000) return this.cache.fighter;
    const sp = input.species(Number(pk.speciesId), typeof pk.nome === 'string' ? pk.nome : typeof pk.name === 'string' ? pk.name : undefined);
    const fighter = sp ? { f: ownedFighter(pk, sp), speciesId: sp.pokeId } : null;
    this.cache = { key, at: now, fighter };
    return fighter;
  }

  /** O pokémon em campo, quando difere do planejado (sem cache: é raro e muda no treino). */
  private fieldFighter(input: BrainInput): { f: Fighter; speciesId: number | null } | null {
    const pk = input.inField;
    if (!pk || !input.active || Number(pk.id) === Number(input.active.id)) return null;
    const sp = input.species(Number(pk.speciesId), typeof pk.nome === 'string' ? pk.nome : typeof pk.name === 'string' ? pk.name : undefined);
    return sp ? { f: ownedFighter(pk, sp), speciesId: sp.pokeId } : null;
  }

  /** Pronto para estimar (catálogo de espécies e ativo conhecidos). */
  ready(): boolean {
    const i = this.deps.input();
    return !!i && this.fighter(i) !== null;
  }

  activeLabel(): string | null {
    const i = this.deps.input();
    const f = i ? this.fighter(i) : null;
    return f ? `${f.f.name} Nv ${f.f.level}` : null;
  }

  get ceiling(): number | null { return this.deps.memory().ceiling; }
  set ceiling(v: number | null) { this.setCeiling(v, v === null ? '' : `teto Nv ${v} definido à mão`); }

  /** Define o teto com o motivo, a hora e quem lutava (para a validade e o log). */
  setCeiling(v: number | null, why: string): void {
    const { ceilingAt: _a, ceilingWhy: _w, ceilingBy: _b, ...mem } = this.deps.memory();
    if (v === null) { this.deps.save({ ...mem, ceiling: null }); return; }
    const i = this.deps.input();
    const me = i ? this.fighter(i) : null;
    this.deps.save({ ...mem, ceiling: v, ceilingAt: this.deps.now(), ceilingWhy: why, ...(me ? { ceilingBy: { speciesId: me.speciesId, level: me.f.level } } : {}) });
  }

  /** Teto atual com a origem (null = sem teto). */
  ceilingInfo(): { level: number; at: number | null; why: string | null; by: { speciesId: number | null; level: number } | null } | null {
    const m = this.deps.memory();
    if (m.ceiling === null) return null;
    return { level: m.ceiling, at: m.ceilingAt ?? null, why: m.ceilingWhy ?? null, by: m.ceilingBy ?? null };
  }

  /**
   * Teto velho vence: sem origem (gravado por versão antiga, inclusive pelos nocautes falsos do Centro), há mais de
   * CEILING_TTL_MS sem mudar de degrau, com outro pokémon lutando ou com o ativo CEILING_LEVEL_SLACK níveis acima.
   * Vencido, sai (todas as hunts liberadas voltam a contar; o risco medido e os nocautes novos seguram o resto).
   * Retorna o motivo para o log, ou null se o teto continua valendo.
   */
  expireCeiling(): string | null {
    const c = this.ceilingInfo();
    if (!c) return null;
    const i = this.deps.input();
    const me = i ? this.fighter(i) : null;
    const now = this.deps.now();
    let why: string | null = null;
    if (c.at === null) why = 'sem origem registrada (gravado por uma versão anterior)';
    else if (now - c.at >= CEILING_TTL_MS) why = `definido há ${Math.round((now - c.at) / 60_000)} min (${c.why ?? 'sem motivo'})`;
    else if (me && c.by && c.by.speciesId !== null && me.speciesId !== null && c.by.speciesId !== me.speciesId) why = 'definido para outro pokémon em campo';
    else if (me && c.by && me.f.level - c.by.level >= CEILING_LEVEL_SLACK) why = `definido com o ativo Nv ${c.by.level}; agora ${me.f.name} Nv ${me.f.level}`;
    if (why === null) return null;
    this.setCeiling(null, '');
    return `Teto Nv ${c.level} venceu (${why}): reavaliando todas as hunts liberadas.`;
  }

  /** Minutos de combate sem nocaute desde que o teto mudou de degrau (ou desde o último nocaute). */
  cleanMinutes(): number {
    const c = this.ceilingInfo();
    return c ? cleanMinutesSince(this.deps.memory(), c.at ?? 0).minutes : 0;
  }

  /** Níveis de hunt liberados (degraus do teto), do menor ao maior. */
  tiers(): number[] {
    const i = this.deps.input();
    if (!i) return [];
    return [...new Set(i.hunts.filter((h) => h.area !== 'outland' && h.level > 0 && huntRequirement(h) <= i.trainerLevel && h.species.length).map((h) => h.level))].sort((a, b) => a - b);
  }

  /** Desce o teto para o degrau abaixo de `fromLevel` (a hunt onde o time está caindo). */
  stepDown(fromLevel: number, why = `time caindo em hunt Nv ${fromLevel}`): number | null {
    const t = this.tiers();
    if (!t.length) return null;
    const below = t.filter((l) => l < fromLevel);
    const next = below.length ? below[below.length - 1] : t[0];
    this.setCeiling(next, why);
    return next;
  }

  /** Sobe o teto um degrau; no topo liberado volta a null (sem teto). */
  stepUp(why = 'time aguentou sem nocaute'): number | null {
    const c = this.ceiling;
    if (c === null) return null;
    const t = this.tiers();
    const next = t.find((l) => l > c);
    this.setCeiling(next === undefined || next >= t[t.length - 1] ? null : next, why);
    return this.ceiling;
  }

  /** Todas as hunts liberadas (até o teto), da melhor para a pior. */
  rank(opts: { exclude?: (slug: string) => boolean; ignoreCeiling?: boolean; area?: 'outland' } = {}): RankedHunt[] {
    const input = this.deps.input();
    if (!input) return [];
    const me = this.fighter(input);
    if (!me) return [];
    const now = this.deps.now();
    const mem = this.deps.memory();
    const key = conditions(input);
    const alpha = calibrationAlpha(mem, now, key);
    const cap = opts.ignoreCeiling ? null : mem.ceiling;
    const out: RankedHunt[] = [];
    for (const h of input.hunts) {
      // Libera pelo requisito do treinador; o teto (dificuldade) vale sobre o nível do mob.
      if ((h.area === 'outland') !== (opts.area === 'outland') || huntRequirement(h) > input.trainerLevel || (cap !== null && h.level > cap) || opts.exclude?.(h.slug)) continue;
      const est = estimateHunt(h, me.f, input, alpha);
      if (!est) continue;
      const m = measuredFor(mem, h.slug, me.speciesId, me.f.level, now, key, input.xpMult.trainer);
      let value = est.netXpPerHour;
      let risk = est.risk;
      let viable = est.viable;
      if (m) {
        const w = measuredWeight(m.minutes);
        // O medido traz o tempo perdido nos desmaios, mas não o XP que cada um tirou do treinador.
        const mdph = m.deaths / (Math.max(0.5, m.minutes) / 60);
        value = Math.max(0, w * (m.xph - mdph * est.deathXpCost) + (1 - w) * value);
        // Nocaute medido nessa hunt com esse pokémon pesa mais que a fórmula (mortes/h, como no ranking.ts).
        if (m.deaths > 0) {
          const r = computeRisk(m.deaths / (Math.max(0.5, m.minutes) / 60), Math.max(1, m.minutes));
          if (r === 'high' || (r === 'medium' && risk === 'low')) { value *= RISK_DISCOUNT[r] / RISK_DISCOUNT[risk]; risk = r; }
        }
        if (m.xph > 0 && m.deaths === 0 && !viable) viable = true;
      }
      out.push({ ...est, risk, viable, value: Math.round(value), measured: m });
    }
    return out.sort((a, b) => Number(b.viable) - Number(a.viable) || b.value - a.value || b.level - a.level);
  }

  /**
   * Candidatas ao benchmark: a melhor do degrau mais alto que o time aguenta, a melhor do degrau logo abaixo e as
   * melhores no geral (sem repetir), até `n`. Garante medir perto do teto: uma estimativa pessimista nunca prende a
   * conta em hunt baixa, porque a medição corrige a escala para todas.
   */
  candidates(ranked: RankedHunt[], n = 3): RankedHunt[] {
    const viable = ranked.filter((r) => r.viable && r.value > 0);
    if (!viable.length) return ranked.slice(0, 1);
    const levels = [...new Set(viable.map((r) => r.level))].sort((a, b) => b - a);
    const out: RankedHunt[] = [];
    const add = (r: RankedHunt | undefined) => { if (r && !out.some((x) => x.slug === r.slug) && out.length < n) out.push(r); };
    add(viable[0]);
    for (const lv of levels.slice(0, 2)) add(viable.find((r) => r.level === lv && r.risk !== 'high') ?? viable.find((r) => r.level === lv));
    for (const r of viable) add(r);
    return out;
  }

  /** Estimativa de uma hunt (sem o teto). */
  estimate(slug: string): RankedHunt | null { return this.rank({ ignoreCeiling: true }).find((r) => r.slug === slug) ?? null; }

  /**
   * Estimativa para outro pokémon da equipe na hunt dada (com a escala aprendida da conta). É o ponto de extensão
   * da troca de ativo por hunt/tipo (docs: roadmap, "Trocar pokémon"): hoje só alimenta o revisor de time.
   */
  estimateFor(pk: Dict, slug: string): HuntEstimate | null {
    const input = this.deps.input();
    const h = input?.hunts.find((x) => x.slug === slug);
    if (!input || !h) return null;
    const sp = input.species(Number(pk.speciesId), typeof pk.nome === 'string' ? pk.nome : undefined);
    if (!sp) return null;
    return estimateHunt(h, ownedFighter(pk, sp), input, calibrationAlpha(this.deps.memory(), this.deps.now(), conditions(input, pk)));
  }

  /** Hunt com medição recente (não precisa benchmark de novo). */
  fresh(slug: string): boolean {
    const input = this.deps.input();
    const me = input ? this.fighter(input) : null;
    if (!me || !input) return false;
    const m = measuredFor(this.deps.memory(), slug, me.speciesId, me.f.level, this.deps.now(), conditions(input), input.xpMult.trainer);
    return !!m && m.minutes >= FRESH_MINUTES && this.deps.now() - m.at < FRESH_MS;
  }

  deathCost(): number { return this.deps.input()?.deathXpCost ?? 0; }

  private windowBoost: { context: string; trainer: number; pokemon: number } | undefined;

  measurementKey(): string | null {
    const i = this.deps.input();
    if (!i || !i.active || i.inField === null) return null;
    // XP is rounded per kill. Compare to the window baseline, not the last kill,
    // so rounding noise cannot restart a benchmark and gradual changes still count.
    const context = conditions(i, i.inField ?? i.active);
    const prev = this.windowBoost;
    const changed = (base: number, value: number) => Math.abs(value - base) > Math.abs(base) * 0.01;
    if (!prev || prev.context !== context || changed(prev.trainer, i.xpMult.trainer) || changed(prev.pokemon, i.xpMult.pokemon)) {
      this.windowBoost = { context, trainer: i.xpMult.trainer, pokemon: i.xpMult.pokemon };
    }
    return JSON.stringify(this.windowBoost);
  }

  /** Guarda uma medição (benchmark ou bloco). */
  record(slug: string, xph: number, minutes: number, deaths: number, kph?: number): void {
    const input = this.deps.input();
    // A medição é de quem lutou: no treino do time é o treinado, não o inicial planejado.
    const me = input ? (this.fieldFighter(input) ?? this.fighter(input)) : null;
    if (!input || !me || minutes <= 0 || input.inField === null) return;
    const hunt = input ? input.hunts.find((h) => h.slug === slug) : undefined;
    const e = hunt && input ? estimateHunt(hunt, me.f, input) : null;
    this.deps.save(addSample(this.deps.memory(), {
      conditions: conditions(input, input.inField ?? input.active), kph,
      slug, at: this.deps.now(), minutes, xph: Math.round(xph), deaths,
      est: e?.netXpPerHour ?? 0, speciesId: me.speciesId, level: me.f.level,
      ...(e && e.rawKillMs && input ? { killMs: e.rawKillMs, points: e.points, xpk: e.xpPerKill, mult: input.xpMult.trainer } : {}),
    }));
  }

  /**
   * HuntMetric da estimativa, para a decisão do ranking.ts (risco alto fora, ganho mínimo). XP já é o líquido de
   * desmaios (uma vez só); ouro líquido só com o preço da cura conhecido (senão desconhecido, nunca custo zero).
   * Com `shinyTarget`, abates/h viram os abates elegíveis do alvo (0 quando ele não aparece na hunt).
   */
  metric(r: RankedHunt, shinyTarget: number | null = null): HuntMetric {
    const kph = shinyTarget === null ? r.killsPerHour : (this.targetShare(r.slug, shinyTarget) ?? 0) * r.killsPerHour;
    return {
      slug: r.slug, xpPerHour: r.value, netXpPerHour: r.value, goldPerHour: r.goldPerHour,
      netGoldPerHour: r.potionGoldPerHour !== null ? r.goldPerHour - r.potionGoldPerHour : null,
      killsPerHour: Math.round(kph), shinies: 0,
      deaths: r.measured?.deaths ?? 0, deathsPerHour: r.measured && r.measured.minutes > 0 ? Math.round((r.measured.deaths / (r.measured.minutes / 60)) * 10) / 10 : 0,
      minutes: r.measured?.minutes ?? 0, risk: r.viable ? r.risk : 'high',
    };
  }

  /**
   * Fração dos abates da hunt que são da espécie (pelos pontos do catálogo; uma espécie só = 1). null = a hunt não
   * está no catálogo ou os pontos não permitem dividir; 0 = a espécie não aparece nela.
   */
  targetShare(slug: string, pokeId: number): number | null {
    const h = this.deps.input()?.hunts.find((x) => x.slug === slug);
    if (!h) return null;
    const t = h.species.find((s) => s.pokeId === pokeId);
    if (!t) return 0;
    if (h.species.length === 1) return 1;
    if (h.species.some((s) => !(s.points > 0))) return null;
    return t.points / h.species.reduce((sum, s) => sum + s.points, 0);
  }

  /** Hunts liberadas do catálogo onde a espécie aparece (para "alvo ausente"). */
  huntsWith(pokeId: number): string[] {
    const i = this.deps.input();
    if (!i) return [];
    return i.hunts.filter((h) => h.area !== 'outland' && huntRequirement(h) <= i.trainerLevel && h.species.some((s) => s.pokeId === pokeId)).map((h) => h.slug);
  }

  /**
   * "chikorita (mobs Nv 20, Planta; Fogo ×2,5): ~64 mil XP/h, risco baixo; charmander (Nv 20, Fogo ×0,33) rende 9× menos."
   * Fora do XP, explica na unidade do objetivo (ouro líquido/h, abates elegíveis/h) com a alternativa.
   */
  explain(best: RankedHunt, ranked: RankedHunt[], objective: HuntObjective = 'xp', shinyTarget: number | null = null): string {
    if (objective !== 'xp') return this.explainObjective(best, ranked, objective, shinyTarget);
    const head = `${best.name} (mobs Nv ${best.level}, ${best.mobTypes.map(typePt).join('/')}; ${typePt(best.attackType)} ${fmtEff(best.eff)}): ~${fmtK(best.value)} XP/h`
      + `${best.measured ? ` (${+best.measured.minutes.toFixed(1)} min válidos, peso da medição ${Math.round(100 * measuredWeight(best.measured.minutes))}%)` : ' estimado'}, ${RISK_PT[best.risk]}`;
    // Compara com a melhor hunt de nível acima (por que não subir), a pior do mesmo nível (tipo) e a melhor abaixo.
    const others = ranked.filter((r) => r.slug !== best.slug);
    const high = others.filter((r) => r.level > best.level).sort((a, b) => b.value - a.value)[0];
    const same = others.filter((r) => r.level === best.level && r.value < best.value).sort((a, b) => a.value - b.value)[0];
    const low = others.filter((r) => r.level < best.level).sort((a, b) => b.level - a.level || b.value - a.value)[0];
    const cmp = (r: RankedHunt | undefined) => {
      if (!r) return '';
      if (!r.viable || r.value <= 0) return `; ${r.name} (Nv ${r.level}, ${typePt(r.attackType)} ${fmtEff(r.eff)}) não rende (o ativo não aguenta ou não causa dano)`;
      const x = best.value / Math.max(1, r.value);
      const risk = r.risk !== 'low' ? `, ${RISK_PT[r.risk]}` : '';
      return x >= 1.05 ? `; ${r.name} (Nv ${r.level}${r.level === best.level ? `, ${typePt(r.attackType)} ${fmtEff(r.eff)}` : ''}${risk}) rende ${(x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('pt-BR')}× menos` : '';
    };
    return head + cmp(high) + cmp(same) + cmp(low);
  }

  private explainObjective(best: RankedHunt, ranked: RankedHunt[], objective: HuntObjective, shinyTarget: number | null): string {
    const unit = objective === 'gold' ? 'ouro líquido/h' : objective === 'shiny' ? (shinyTarget !== null ? 'abates do alvo/h' : 'abates elegíveis/h') : 'abates/h';
    const val = (r: RankedHunt): number | null => objectiveValue(this.metric(r, shinyTarget), objective);
    const v = val(best);
    const head = `${best.name} (mobs Nv ${best.level}, ${best.mobTypes.map(typePt).join('/')}; ${typePt(best.attackType)} ${fmtEff(best.eff)}): `
      + `${v === null ? 'valor desconhecido' : `~${fmtK(v)} ${unit}`}${best.measured ? '' : ' estimado'}, ${RISK_PT[best.risk]}`;
    const alt = ranked.filter((r) => r.slug !== best.slug && r.viable && r.risk !== 'high')
      .map((r) => ({ r, v: val(r) })).filter((x): x is { r: RankedHunt; v: number } => x.v !== null).sort((a, b) => b.v - a.v)[0];
    return alt ? `${head}; alternativa ${alt.r.name} (Nv ${alt.r.level}) ~${fmtK(alt.v)} ${unit}` : head;
  }

  setWhy(text: string): void { this.why = text; }

  view(): HuntBrainView | null {
    const input = this.deps.input();
    if (!input) return null;
    const ranked = this.rank();
    const rows: HuntBrainRow[] = ranked.slice(0, 8).map((r) => ({
      slug: r.slug, name: r.name, level: r.level, mobTypes: r.mobTypes.map(typePt).join('/'), eff: r.eff, xph: r.value,
      pokemonXph: Math.round(r.value * (input.xpMult.pokemon / Math.max(0.01, input.xpMult.trainer))),
      risk: r.risk as HuntRisk, viable: r.viable, measuredMinutes: Number((r.measured?.minutes ?? 0).toFixed(1)),
      measuredWeight: r.measured ? measuredWeight(r.measured.minutes) : 0, potionGoldPerHour: r.potionGoldPerHour,
    }));
    return { active: this.activeLabel(), ceiling: this.ceiling, factor: Math.round(calibrationAlpha(this.deps.memory(), this.deps.now(), conditions(input)) * 100) / 100, ranking: rows, why: this.why };
  }
}

// ---------------------------------------------------------------- captura

/** Fator do degrau de captura (welcome.captura.porDegrau / FATOR_CAPTURA_DO_DEGRAU). */
export const CAPTURE_STAGE_FACTOR: Record<number, number> = { 20: 2.8669, 40: 3.5745, 100: 4.4681 };

/** Chance por arremesso num corpo caído (Wiki "A chance por arremesso"), limitada a 0,30%–10%. */
export function captureChance(ballEff: number, cap: number | null): number {
  const f = CAPTURE_STAGE_FACTOR[cap ?? 100] ?? CAPTURE_STAGE_FACTOR[100];
  return Math.min(0.1, Math.max(0.003, 0.0075 * (ballEff / f) * 1.4));
}

export interface CaptureOption { pokeId: number; slug: string; preferred: boolean }
export interface CaptureScore { pokeId: number; slug: string; chance: number; successInWindow: number; xph: number; score: number; viable: boolean }

/**
 * Ordem dos alvos de captura: espécie preferida (Prey de captura) primeiro; depois a que tem a melhor chance de sair
 * na janela de captura vezes o XP/h que a hunt rende enquanto isso. Hunt onde o ativo não mata (sem corpo, sem bola)
 * fica de fora: era o que travava a conta em hunt de nível baixo ou de tipo errado.
 */
export function scoreCaptureTargets(
  targets: CaptureOption[], est: (slug: string) => RankedHunt | null, chanceOf: (pokeId: number) => number, windowMin: number,
): CaptureScore[] {
  const out: CaptureScore[] = [];
  for (const t of targets) {
    const r = est(t.slug);
    const chance = chanceOf(t.pokeId);
    if (!r) { out.push({ pokeId: t.pokeId, slug: t.slug, chance, successInWindow: 0, xph: 0, score: 0, viable: true }); continue; }
    const bodies = (r.killsPerHour * windowMin) / 60;
    const success = 1 - (1 - chance) ** bodies;
    out.push({ pokeId: t.pokeId, slug: t.slug, chance, successInWindow: success, xph: r.value, score: r.viable ? success * Math.max(1, r.value) : 0, viable: r.viable });
  }
  return out;
}
