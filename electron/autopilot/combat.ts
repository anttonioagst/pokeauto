// Fórmulas de combate do PokeIdle para estimar uma hunt antes de ir até ela. Fontes (cliente oficial v1.540.10):
// - stats: Wiki "Stats, Qualidade e IV": stat = round((base + 2×IV) × nível/100 × qualidade^expo × mult);
//   expo 0,95 (HP, Speed) e 0,8 (resto) (/shared/nota-pokemon.mjs EXPO_QUALIDADE); HP de combate = max(24, round(hp×12)).
// - selvagem: HP ×5 e dano ×1,8 (welcome.multHpSelvagem / multDanoSelvagem, app.js l. 1572).
// - dano: base = ((2×nível/5+2) × power × atk/def)/50 + 2; final = base × STAB 1,5 × efetividade × aleatório(0,85–1).
// - tipos: /shared/tipo-efetividade.mjs (diagonal própria: Fogo×Fogo 0,5, Fantasma/Dragão 2) e a tabela do welcome;
//   na hunt a vantagem é amplificada (×2→2,5, ×4→5,5, ×0,5→0,333, ×0,25→0,167).
// - ritmo: /hunt-analyser.mjs killsPorHora (16 mobs por onda, 0,9 s de golpe + 0,6 s de deslocamento + 2 s de
//   movimento, 2,6 s entre ondas), estendido com o tempo real de matar cada mob.
// - Investida: power 30 a cada 2 s − 10 ms por ponto de IV de SPD, no primeiro tipo do pokémon.
// - recarga dos golpes: /shared/cooldown-golpes.mjs (cooldownDoPoder quando o golpe não traz a dele e o desconto do
//   Speed: cd × (1 − min(7, base≤120 ? base/20 : 6+(base−120)/40) × iv/32 %)); entre dois golpes quaisquer há um
//   intervalo de max(400, 900 − 10×IV de SPD) ms, e o servidor só age no próximo ciclo de 250 ms.
// - selvagem: só o alvo em luta revida, um golpe a cada 1,4 s (~250 ms depois de encostar), o melhor golpe pronto e
//   a Investida por último. Ritmo do servidor, sem fonte no cliente: vem do Simulador (Japasjp, MIT, calibrado contra
//   gravação real) e bate com o Vigia e o Piloto.
// - Dia sazonal: /shared/dia-sazonal.mjs multDanoSazonal (Shield do Novato tira o bônus dos selvagens).
// O que o cliente não mostra (IV/qualidade dos selvagens, quantos batem ao mesmo tempo) vira premissa, e o
// fator de calibração do cérebro de hunt (medido por conta) corrige o resto. Puro: sem Electron.
import type { Dict } from '../pokeidle/protocol';
import type { Attack, BaseStats, SpeciesInfo } from './species';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };

/** Tabela de tipos crua (Wiki "Tipos: forças e fraquezas"); o welcome.tabelaTipos tem prioridade quando vem. */
export const TYPE_CHART: Record<string, Record<string, number>> = {
  NORMAL: { ROCK: 0.5, GHOST: 0, STEEL: 0.5 },
  FIRE: { FIRE: 0.5, WATER: 0.5, GRASS: 2, ICE: 2, BUG: 2, ROCK: 0.5, DRAGON: 0.5, STEEL: 2 },
  WATER: { FIRE: 2, WATER: 0.5, GRASS: 0.5, GROUND: 2, ROCK: 2, DRAGON: 0.5 },
  GRASS: { FIRE: 0.5, WATER: 2, GRASS: 0.5, POISON: 0.5, GROUND: 2, FLYING: 0.5, BUG: 0.5, ROCK: 2, DRAGON: 0.5, STEEL: 0.5 },
  ELECTRIC: { WATER: 2, GRASS: 0.5, ELECTRIC: 0.5, GROUND: 0, FLYING: 2, DRAGON: 0.5 },
  ICE: { FIRE: 0.5, WATER: 0.5, GRASS: 2, ICE: 0.5, GROUND: 2, FLYING: 2, DRAGON: 2, STEEL: 0.5 },
  FIGHTING: { NORMAL: 2, ICE: 2, POISON: 0.5, FLYING: 0.5, PSYCHIC: 0.5, BUG: 0.5, ROCK: 2, GHOST: 0, DARK: 2, STEEL: 2, FAIRY: 0.5 },
  POISON: { GRASS: 2, POISON: 0.5, GROUND: 0.5, ROCK: 0.5, GHOST: 0.5, STEEL: 0, FAIRY: 2 },
  GROUND: { FIRE: 2, GRASS: 0.5, ELECTRIC: 2, POISON: 2, FLYING: 0, BUG: 0.5, ROCK: 2, STEEL: 2 },
  FLYING: { GRASS: 2, ELECTRIC: 0.5, FIGHTING: 2, BUG: 2, ROCK: 0.5, STEEL: 0.5 },
  PSYCHIC: { FIGHTING: 2, POISON: 2, PSYCHIC: 0.5, DARK: 0, STEEL: 0.5 },
  BUG: { FIRE: 0.5, GRASS: 2, FIGHTING: 0.5, POISON: 0.5, FLYING: 0.5, PSYCHIC: 2, GHOST: 0.5, DARK: 2, STEEL: 0.5, FAIRY: 0.5 },
  ROCK: { FIRE: 2, ICE: 2, FIGHTING: 0.5, GROUND: 0.5, FLYING: 2, BUG: 2, STEEL: 0.5 },
  GHOST: { NORMAL: 0, PSYCHIC: 2, GHOST: 2, DARK: 0.5 },
  DRAGON: { DRAGON: 2, STEEL: 0.5, FAIRY: 0 },
  DARK: { FIGHTING: 0.5, PSYCHIC: 2, GHOST: 2, DARK: 0.5, FAIRY: 0.5 },
  STEEL: { FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, ICE: 2, ROCK: 2, STEEL: 0.5, FAIRY: 2 },
  FAIRY: { FIRE: 0.5, FIGHTING: 2, POISON: 0.5, DRAGON: 2, DARK: 2, STEEL: 0.5 },
};

/** /shared/tipo-efetividade.mjs DIAGONAL_DE_TIPOS: golpe contra o próprio tipo. */
const DIAGONAL: Record<string, number> = {
  FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, GRASS: 0.5, ICE: 0.5, POISON: 0.5, PSYCHIC: 0.5, DARK: 0.5, STEEL: 0.5, GHOST: 2, DRAGON: 2,
};

export type TypeTable = Record<string, Record<string, number>>;

/** welcome.tabelaTipos se parecer completa (linhas por tipo em maiúsculas); senão a tabela da Wiki. */
export function typeTable(raw: unknown): TypeTable {
  if (isObj(raw) && isObj(raw.FIRE) && isObj(raw.WATER)) return raw as TypeTable;
  return TYPE_CHART;
}

/** Efetividade crua de um golpe contra 1–2 tipos (efetividade do cliente oficial). */
export function rawEffectiveness(atk: string, def: string[], table: TypeTable = TYPE_CHART): number {
  const a = atk.toUpperCase();
  const row = table[a] ?? {};
  let v = 1;
  const seen = new Set<string>();
  for (const d0 of def) {
    const d = d0.toUpperCase();
    if (!d || seen.has(d)) continue;
    seen.add(d);
    v *= d === a ? DIAGONAL[a] ?? 1 : fin(row[d]) ?? 1;
  }
  return v;
}

/** Na hunt a vantagem é 1,5× mais forte, nos dois sentidos (Wiki "Na hunt a vantagem é 1.5× mais forte"). */
export function huntMultiplier(raw: number): number {
  if (raw === 0) return 0;
  if (raw >= 4) return 5.5;
  if (raw >= 2) return 2.5;
  if (raw <= 0.25) return 0.167;
  if (raw <= 0.5) return 0.333;
  return raw;
}

export const huntEffectiveness = (atk: string, def: string[], table?: TypeTable): number => huntMultiplier(rawEffectiveness(atk, def, table));

// ---------------------------------------------------------------- stats

export const QUALITY_EXP: BaseStats = { hp: 0.95, atk: 0.8, def: 0.8, spAtk: 0.8, spDef: 0.8, speed: 0.95 };
const POTENCY_BONUS = [0, 0.05, 0.1, 0.25, 1];
export const potencyMult = (p: number): number => 1 + (POTENCY_BONUS[(Math.round(p) || 1) - 1] ?? 0);

/**
 * Premissas do selvagem (o servidor não manda): IV médio do sorteio 1–32 e qualidade "Comum". Os simuladores usam
 * qualidade 1, mas o cliente oficial não mostra a do selvagem (é do servidor), então fica 1,05 até haver fonte.
 */
export const WILD_IV = 16.5;
export const WILD_QUALITY = 1.05;

export const combatHp = (hpStat: number): number => Math.max(24, Math.round(hpStat * 12));

export function statsFrom(base: BaseStats, level: number, iv: Partial<BaseStats> | number, quality: number, mult: number): BaseStats {
  const ivOf = (k: keyof BaseStats) => (typeof iv === 'number' ? iv : fin(iv[k]) ?? 16);
  const s = (k: keyof BaseStats) => Math.max(1, Math.round((base[k] + 2 * ivOf(k)) * (level / 100) * quality ** QUALITY_EXP[k] * mult));
  return { hp: s('hp'), atk: s('atk'), def: s('def'), spAtk: s('spAtk'), spDef: s('spDef'), speed: s('speed') };
}

export interface Fighter {
  name: string;
  level: number;
  types: string[];
  stats: BaseStats;
  maxHp: number;
  attacks: Attack[];
  /** Intervalo da Investida (ms). */
  tackleMs: number;
  /** Intervalo mínimo entre dois golpes quaisquer (ms): 1,4 s no selvagem. */
  gapMs: number;
}

// ---------------------------------------------------------------- ritmo dos golpes

/** Ciclo do servidor: uma ação só sai no ciclo seguinte ao fim do intervalo. */
export const SERVER_CYCLE_MS = 250;
export const onServerCycle = (ms: number): number => Math.max(1, Math.ceil(ms / SERVER_CYCLE_MS - 1e-9)) * SERVER_CYCLE_MS;
/** Selvagem engajado: um golpe a cada 1,4 s, o primeiro ~250 ms depois de encostar. */
export const WILD_GAP_MS = 1400;
export const WILD_FIRST_HIT_MS = 250;
const ATTACK_GAP_MS = 900;
const TACKLE_MS = 2000;
const MIN_ACTION_MS = 400;

/** Intervalo entre golpes do nosso pokémon (max(400, 900 − 10×IV de SPD)). */
export const attackGapMs = (ivSpeed: number): number => Math.max(MIN_ACTION_MS, ATTACK_GAP_MS - 10 * ivSpeed);
export const tackleIntervalMs = (ivSpeed: number): number => Math.max(MIN_ACTION_MS, TACKLE_MS - 10 * ivSpeed);

/** /shared/cooldown-golpes.mjs cooldownDoPoder: recarga do golpe pelo poder (15 → 10 s, 100 → 30 s, 600 → 60 s). */
export function cooldownFromPower(power: number): number {
  const p = Number.isFinite(power) && power > 15 ? power : 15;
  const sec = p <= 100 ? 10 + ((p - 15) * 20) / 85 : 30 + ((p - 100) * 30) / 500;
  return Math.round(sec * 10) * 100;
}

/** /shared/cooldown-golpes.mjs descontoDoSpeedPct: até 7% de recarga a menos pelo Speed base, na proporção do IV. */
export function speedDiscountPct(speedBase: number, ivSpeed: number): number {
  const s = Math.max(0, speedBase || 0);
  const pot = Math.min(7, s <= 120 ? s / 20 : 6 + (s - 120) / 40);
  const iv = Math.min(32, Math.max(1, Math.round(ivSpeed || 1)));
  return pot * (iv / 32);
}

/** /shared/cooldown-golpes.mjs cooldownGolpeComSpeed. */
export function moveCooldownMs(cooldownMs: number, speedBase: number, ivSpeed: number): number {
  const base = Math.max(0, cooldownMs || 0);
  return base <= 0 ? base : Math.round(base * (1 - speedDiscountPct(speedBase, ivSpeed) / 100));
}

const withSpeed = (attacks: Attack[], speedBase: number, ivSpeed: number): Attack[] =>
  attacks.map((a) => ({ ...a, cooldownMs: moveCooldownMs(a.cooldownMs > 0 ? a.cooldownMs : cooldownFromPower(a.power), speedBase, ivSpeed) }));

/** Pokémon nosso: stats do servidor quando vêm (pk.stats, pk.maxHp); senão pela fórmula com IV/qualidade/potência. */
export function ownedFighter(pk: Dict, sp: SpeciesInfo): Fighter {
  const level = Math.max(1, fin(pk.level) ?? fin(pk.nivel) ?? 1);
  const starter = pk.starter === true;
  const quality = fin(pk.quality) ?? fin(pk.qualidade) ?? (starter ? 1.6 : 1.05);
  const ivs = isObj(pk.ivs) ? (pk.ivs as Partial<BaseStats>) : starter ? 27 : WILD_IV;
  const mult = potencyMult(fin(pk.potencia) ?? 1) * (pk.shiny === true ? 3 : 1);
  const calc = statsFrom(sp.base, level, ivs, quality, mult);
  const st = isObj(pk.stats) ? pk.stats : null;
  const stats: BaseStats = st ? {
    hp: fin(st.hp) ?? calc.hp, atk: fin(st.atk) ?? calc.atk, def: fin(st.def) ?? calc.def,
    spAtk: fin(st.spAtk) ?? calc.spAtk, spDef: fin(st.spDef) ?? calc.spDef, speed: fin(st.speed) ?? calc.speed,
  } : calc;
  const ivSpd = typeof ivs === 'number' ? ivs : fin(ivs.speed) ?? 16;
  return {
    name: typeof pk.nome === 'string' ? pk.nome : typeof pk.name === 'string' ? pk.name : sp.name,
    level,
    types: isObj(pk) && Array.isArray(pk.tipos) && pk.tipos.length ? (pk.tipos as unknown[]).map((t) => String(t).toUpperCase()) : sp.types,
    stats,
    maxHp: fin(pk.maxHp) ?? combatHp(stats.hp),
    attacks: withSpeed(sp.attacks.filter((a) => a.learnLevel <= level), sp.base.speed, ivSpd),
    tackleMs: tackleIntervalMs(ivSpd),
    gapMs: attackGapMs(ivSpd),
  };
}

/** Selvagem da hunt no nível dela, com o multiplicador de HP de selvagem por cima do HP de combate. */
export function wildFighter(sp: SpeciesInfo, level: number, hpMult = 5): Fighter {
  const stats = statsFrom(sp.base, Math.max(1, level), WILD_IV, WILD_QUALITY, 1);
  return {
    name: sp.name, level: Math.max(1, level), types: sp.types, stats,
    maxHp: combatHp(stats.hp) * hpMult,
    attacks: withSpeed(sp.attacks.filter((a) => a.learnLevel <= Math.max(1, level)), sp.base.speed, WILD_IV),
    tackleMs: tackleIntervalMs(WILD_IV),
    gapMs: WILD_GAP_MS,
  };
}

// ---------------------------------------------------------------- dano

export interface FightCtx {
  table: TypeTable;
  /** Multiplicador extra do atacante (×1,8 do selvagem, dia sazonal...). */
  mult?: number;
}

const RANDOM_AVG = 0.925;

export function hitDamage(att: Fighter, def: Fighter, power: number, type: string, category: 'PHYSICAL' | 'SPECIAL', ctx: FightCtx): number {
  const atk = category === 'PHYSICAL' ? att.stats.atk : att.stats.spAtk;
  const dfs = Math.max(1, category === 'PHYSICAL' ? def.stats.def : def.stats.spDef);
  const base = ((2 * att.level / 5 + 2) * power * atk / dfs) / 50 + 2;
  const stab = att.types.includes(type.toUpperCase()) ? 1.5 : 1;
  const eff = huntEffectiveness(type, def.types, ctx.table);
  if (eff === 0) return 0;
  return Math.max(1, base * stab * eff * RANDOM_AVG * (ctx.mult ?? 1));
}

export interface DpsResult {
  dps: number;
  /** Efetividade (já da hunt) do melhor golpe que causa dano contra esse alvo. */
  bestEff: number;
  bestType: string | null;
}

/**
 * Dano por segundo esperado num ritmo de `gapMs` entre golpes: a cada vez o atacante usa o golpe pronto de maior
 * dano e, sem nenhum pronto, a Investida. Em regime, cada golpe sai uma vez por recarga enquanto couber no ritmo
 * (do mais forte ao mais fraco), e a Investida ocupa as vagas que sobram, até uma a cada `tackleMs`. Por isso o DPS
 * nunca passa de (maior dano ÷ intervalo), e a Investida não some quando há muitos golpes em recarga.
 */
function paceDps(att: Fighter, def: Fighter, ctx: FightCtx, gapMs: number): DpsResult {
  const slots = 1000 / onServerCycle(gapMs); // golpes por segundo no máximo
  const moves: { d: number; perSec: number; type: string }[] = [];
  for (const a of att.attacks) {
    const d = hitDamage(att, def, a.power, a.type, a.category, ctx);
    if (d > 0) moves.push({ d, perSec: 1000 / onServerCycle(Math.max(gapMs, a.cooldownMs)), type: a.type });
  }
  const tType = att.types.find((t) => huntEffectiveness(t, def.types, ctx.table) > 0) ?? null;
  const tackle = tType ? hitDamage(att, def, 30, tType, 'PHYSICAL', ctx) : 0;
  moves.sort((a, b) => b.d - a.d);
  let left = slots;
  let dps = 0;
  for (const m of moves) {
    const use = Math.min(m.perSec, left);
    dps += use * m.d;
    left -= use;
  }
  if (tackle > 0) dps += Math.min(1000 / onServerCycle(Math.max(gapMs, att.tackleMs)), Math.max(0, left)) * tackle;
  const top = moves[0];
  const bestType = top && top.d >= tackle ? top.type : tType ?? top?.type ?? null;
  return { dps, bestEff: bestType ? huntEffectiveness(bestType, def.types, ctx.table) : 0, bestType };
}

/** DPS do nosso pokémon (ou de quem ataca no ritmo dele) contra `def`. */
export function expectedDps(att: Fighter, def: Fighter, ctx: FightCtx): DpsResult {
  return paceDps(att, def, ctx, att.gapMs);
}

/** Dano por segundo que o selvagem em luta causa: um golpe a cada 1,4 s, só o alvo engajado revida. */
export function wildHitDps(mob: Fighter, me: Fighter, ctx: FightCtx): number {
  return paceDps(mob, me, ctx, WILD_GAP_MS).dps;
}

/** Ritmo da onda (/hunt-analyser.mjs). */
export const MS_ONDA = 2600;
export const MAX_MOBS = 16;
export const CD_GOLPE_MS = 900;
export const MS_DESLOC_MS = 600;
export const CD_MOVIMENTO_MEDIO_MS = 2000;

/** Abates/h com o tempo de matar cada mob (o analisador oficial supõe 1 golpe: matar em 0,9 s). */
export function killsPerHour(killMs: number, points: number, simultaneousTargets = 1): number {
  const perWave = Math.min(MAX_MOBS, Math.max(1, points));
  // Scenario with known pack size: one fight and movement cycle per pack, one pause per wave.
  const packSize = Number.isFinite(simultaneousTargets) ? Math.max(1, Math.floor(simultaneousTargets)) : 1;
  const packs = Math.ceil(perWave / packSize);
  const msPerPack = Math.max(CD_GOLPE_MS, killMs) + MS_DESLOC_MS + CD_MOVIMENTO_MEDIO_MS;
  return (perWave / ((packs * msPerPack + MS_ONDA) / 1000)) * 3600;
}

/** /shared/sell-value.mjs xpDoNivel (= /shared/recompensa-hunt.mjs xpPorDerrota). */
export { xpForMobLevel as xpPerKill } from './routes-meta';

/** /shared/dia-sazonal.mjs multDanoSazonal. */
export function seasonalMult(dayType: string | null, attacker: string[], defender: string[]): number {
  if (!dayType) return 1;
  return (attacker.includes(dayType) ? 2 : 1) / (defender.includes(dayType) ? 4 : 1);
}

/** Tipos em português para o log. */
export const TYPE_PT: Record<string, string> = {
  NORMAL: 'Normal', FIRE: 'Fogo', WATER: 'Água', GRASS: 'Planta', ELECTRIC: 'Elétrico', ICE: 'Gelo', FIGHTING: 'Lutador',
  POISON: 'Veneno', GROUND: 'Terra', FLYING: 'Voador', PSYCHIC: 'Psíquico', BUG: 'Inseto', ROCK: 'Pedra', GHOST: 'Fantasma',
  DRAGON: 'Dragão', DARK: 'Sombrio', STEEL: 'Aço', FAIRY: 'Fada',
};
export const typePt = (t: string | null | undefined): string => (t ? TYPE_PT[t.toUpperCase()] ?? t : '?');
