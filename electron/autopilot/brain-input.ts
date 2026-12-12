// Monta a entrada do cérebro de hunt a partir do estado e do welcome da conta. Puro: sem Electron.
import { type HuntEntry, parseHuntCatalog, vipActive } from '../automation/pokedex';
import { readXpMult } from '../automation/bag';
import type { ShopEntry } from '../automation/shop';
import { effectiveHeal } from '../automation/shop';
import { plannedActive } from '../automation/team-review';
import type { Catalogs, Dict } from '../pokeidle/protocol';
import { typeTable } from './combat';
import { DEATH_XP_FRACTION, type BrainInput } from './hunt-brain';
import { trainerXpForLevel } from './routes-meta';
import type { SpeciesCatalog } from './species';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** VIP_MULT_XP do servidor (XP do treinador e do pokémon); boosts de XP da loja: ×1,5 cada (tipoDeBoost.mult). */
export const VIP_XP_MULT = 1.5;
export const BOOST_XP_MULT = 1.5;
/** Tipos que o dia sazonal pode ter (dia-sazonal.mjs TIPOS_SAZONAIS são os 18 tipos). */
const SEASON_TYPES = new Set(['NORMAL', 'FIRE', 'WATER', 'GRASS', 'ELECTRIC', 'ICE', 'FIGHTING', 'POISON', 'GROUND', 'FLYING', 'PSYCHIC', 'BUG', 'ROCK', 'GHOST', 'DRAGON', 'DARK', 'STEEL', 'FAIRY']);

/** Gold por HP curado com a poção mais em conta da loja (para o custo de poção/h). */
export function goldPerHp(shop: ShopEntry[], maxHp: number): number | null {
  let best: number | null = null;
  for (const e of shop) {
    if (e.category !== 'heal' || !e.buyable || !(e.price > 0)) continue;
    const heal = effectiveHeal(e, Math.max(1, maxHp));
    if (heal <= 0) continue;
    const g = e.price / heal;
    if (best === null || g < best) best = g;
  }
  return best;
}

// ---------------------------------------------------------------- multiplicador de XP

/** Abates usados na mediana do multiplicador medido e quantos precisa para valer. */
export const XP_METER_SIZE = 15;
export const XP_METER_MIN = 5;
/** Abate mais velho que isso sai da conta (o bônus pode ter mudado com a conta parada). */
export const XP_METER_MAX_AGE_MS = 15 * 60_000;

const median = (xs: number[]): number => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/**
 * Multiplicador de XP medido nos abates: o evento {k:'morte', quem:'selvagem'} traz o XP base (`xp`) e o que caiu
 * com todos os bônus (`xpTreinador`, `xpPokemon`). A mediana dos últimos 15 pega VIP, boosts, guild, Twitch/Kick,
 * evento do servidor e Atrasados de uma vez, e acompanha quando um deles liga ou desliga.
 */
export class XpMultMeter {
  private kills: { at: number; tr: number; pk: number }[] = [];

  add(ev: Dict, now: number): void {
    if (ev.k !== 'morte' || ev.safari === true || ev.quem !== 'selvagem') return;
    const base = fin(ev.xp);
    if (base === null || base <= 0) return;
    const tr = fin(ev.xpTreinador) ?? base;
    const pk = fin(ev.xpPokemon) ?? base;
    const ok = (r: number) => r >= 0.5 && r <= 10_000;
    if (!ok(tr / base) || !ok(pk / base)) return;
    this.kills.push({ at: now, tr: tr / base, pk: pk / base });
    if (this.kills.length > XP_METER_SIZE) this.kills.shift();
  }

  reset(): void { this.kills = []; }

  /** null = menos de 5 abates recentes. */
  current(now: number): { trainer: number; pokemon: number } | null {
    const live = this.kills.filter((k) => now - k.at <= XP_METER_MAX_AGE_MS);
    if (live.length < XP_METER_MIN) return null;
    return { trainer: median(live.map((k) => k.tr)), pokemon: median(live.map((k) => k.pk)) };
  }
}

/** XP do treinador perdido se o time desmaiar agora: 10% do que ele já tem dentro do nível; 0 com os Atrasados. */
export function deathXpCost(e: Dict): number {
  const level = fin(e.level) ?? 0;
  if (level <= 0) return 0;
  const loja = isObj(e.loja) ? e.loja : {};
  const atr = isObj(loja.atrasados) ? fin(loja.atrasados.alvo) : fin(loja.alvoAtrasados);
  if (atr !== null && atr > level) return 0;
  const floor = trainerXpForLevel(level);
  const xp = fin(e.xp);
  // Sem o XP do estado, o meio do nível.
  const inside = xp !== null && xp >= floor ? xp - floor : (trainerXpForLevel(level + 1) - floor) / 2;
  return Math.floor(inside * DEATH_XP_FRACTION);
}

export interface BrainInputDeps {
  estado: Dict;
  catalogs: Catalogs;
  species: SpeciesCatalog;
  serverNow: number;
  starterFirst: boolean;
  shop: ShopEntry[];
  /** Cache do catálogo de hunts (o welcome tem ~1000). */
  hunts(raw: unknown): HuntEntry[];
  /** Multiplicador medido nos abates (XpMultMeter); manda sobre o estado quando existe. */
  measuredXpMult?: { trainer: number; pokemon: number } | null;
}

/** O pokémon com id === estado.activeId (quem está lutando de fato). */
function fieldPokemon(e: Dict): Dict | null {
  const id = Number(e.activeId);
  const list = isObj(e.pokemons) ? Object.values(e.pokemons) : Array.isArray(e.pokemons) ? e.pokemons : [];
  const pk = Number.isFinite(id) ? list.find((p) => isObj(p) && Number(p.id) === id) : undefined;
  return isObj(pk) ? pk : null;
}

export function buildBrainInput(d: BrainInputDeps): BrainInput | null {
  const e = d.estado;
  if (!d.species.size || Object.keys(e).length <= 2) return null;
  const level = fin(e.level) ?? 0;
  if (!level) return null;
  const active = plannedActive(e, d.starterFirst);
  const loja = isObj(e.loja) ? e.loja : {};
  const boosts = isObj(loja.boosts) ? loja.boosts : {};
  const on = (k: string) => (fin(boosts[k]) ?? 0) > d.serverNow;
  const vip = vipActive(e, d.serverNow) === true ? VIP_XP_MULT : 1;
  const day = isObj(e.diaSazonal) && typeof e.diaSazonal.tipo === 'string' && SEASON_TYPES.has(e.diaSazonal.tipo) ? e.diaSazonal.tipo : null;
  const median = fin(loja.medianaServidor);
  const hpMult = fin(d.catalogs.multHpSelvagem);
  const dmgMult = fin(d.catalogs.multDanoSelvagem);
  // Medido nos abates > estado.bonusXp (o total que o servidor manda) > VIP e XP Boost da loja.
  const fromState = readXpMult(e.bonusXp, d.serverNow);
  const xpMult = d.measuredXpMult ?? (fromState ? { trainer: fromState.trainer, pokemon: fromState.pokemon }
    : { trainer: vip * (on('xp') ? BOOST_XP_MULT : 1), pokemon: vip * (on('pokexp') ? BOOST_XP_MULT : 1) });
  return {
    trainerLevel: level,
    active,
    inField: fieldPokemon(e),
    hunts: d.hunts(d.catalogs.hunts),
    species: (id, name) => d.species.find(id, name),
    table: typeTable(d.catalogs.tabelaTipos),
    wildHpMult: hpMult && hpMult > 0 ? hpMult : 5,
    wildDmgMult: dmgMult && dmgMult > 0 ? dmgMult : 1.8,
    xpMult,
    deathXpCost: deathXpCost(e),
    dayType: day,
    // escudoSazonal (dia-sazonal.mjs): abaixo da mediana do servidor, os selvagens não ganham o bônus do dia.
    shield: median !== null && median > 1 && level < median,
    goldPerHp: goldPerHp(d.shop, fin(active?.maxHp) ?? 100),
  };
}

/** Cache simples do parse do catálogo de hunts pela referência do welcome. */
export function huntCache(): (raw: unknown) => HuntEntry[] {
  let last: { raw: unknown; list: HuntEntry[] } | null = null;
  return (raw) => {
    if (!last || last.raw !== raw) last = { raw, list: parseHuntCatalog(raw) };
    return last.list;
  };
}
