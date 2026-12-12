// Catálogo de espécies do jogo (tipos, stats-base, golpes, evolução). O cliente oficial (app.js v1.540.10,
// carregarCatalogoEspecies) monta estado.especies com /assets/creatures.json + creatures-novos.json; o welcome
// não traz isso. O cérebro de hunt precisa dos tipos e stats dos mobs e do nosso time, então o processo
// principal baixa o mesmo JSON (cache em disco, como o items.json) e guarda aqui.
// Ajustes copiados de /shared/ajustes-especie-espelho.mjs (AJUSTE_TIPOS) e /shared/evolucoes-ramificadas.mjs
// (TIPO_DA_PEDRA_POR_ESPECIE). Puro: sem Electron.
import type { Dict } from '../pokeidle/protocol';
import { cooldownFromPower } from './combat';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const CREATURES_URLS = ['https://pokeidle.io/assets/creatures.json', 'https://pokeidle.io/assets/creatures-novos.json'];

export interface Attack { name: string; power: number; type: string; category: 'PHYSICAL' | 'SPECIAL'; cooldownMs: number; learnLevel: number }

export interface BaseStats { hp: number; atk: number; def: number; spAtk: number; spDef: number; speed: number }

export interface SpeciesInfo {
  pokeId: number;
  name: string;
  types: string[];
  base: BaseStats;
  huntLevel: number;
  evolvesToId: number | null;
  evolveLevel: number | null;
  attacks: Attack[];
  /** valorBase da venda ao NPC (creatures.json `sellValue`). */
  sellValue?: number;
  /** COMMON … EPIC, LEGENDARY, MYTHIC. */
  rarity?: string;
}

/** /shared/ajustes-especie-espelho.mjs */
const AJUSTE_TIPOS: Record<number, [string, string | null]> = { 448: ['FIGHTING', 'STEEL'] };

/** /shared/evolucoes-ramificadas.mjs: pássaros NORMAL/FLYING pedem Feather Stone. */
export const TIPO_DA_PEDRA_POR_ESPECIE: Record<number, string> = {
  16: 'FLYING', 17: 'FLYING', 21: 'FLYING', 163: 'FLYING', 276: 'FLYING', 333: 'FLYING',
  396: 'FLYING', 397: 'FLYING', 627: 'FLYING', 661: 'FLYING', 731: 'FLYING', 732: 'FLYING',
};

/** Tipo da pedra que a evolução pede (pedraDaEspecie do cliente: forçado, senão o tipo primário). */
export const stoneTypeOf = (s: SpeciesInfo): string | null => TIPO_DA_PEDRA_POR_ESPECIE[s.pokeId] ?? s.types[0] ?? null;

function parseAttack(a: unknown): Attack | null {
  if (!isObj(a)) return null;
  const power = fin(a.power);
  if (power === null || power <= 0 || typeof a.type !== 'string') return null;
  return {
    name: typeof a.name === 'string' ? a.name : '?',
    power,
    type: a.type.toUpperCase(),
    category: a.category === 'PHYSICAL' ? 'PHYSICAL' : 'SPECIAL',
    // Golpe sem recarga própria usa a curva do jogo (/shared/cooldown-golpes.mjs cooldownDoPoder).
    cooldownMs: Math.max(900, fin(a.cooldownMs) ?? cooldownFromPower(power)),
    learnLevel: Math.max(1, fin(a.learnLevel) ?? 1),
  };
}

/** creatures.json (ou a lista `creatures`) → espécies normalizadas. */
export function parseCreatures(json: unknown): SpeciesInfo[] {
  const list = isObj(json) && Array.isArray(json.creatures) ? json.creatures : Array.isArray(json) ? json : [];
  const out: SpeciesInfo[] = [];
  for (const c of list) {
    if (!isObj(c)) continue;
    const pokeId = fin(c.pokeId);
    if (pokeId === null || pokeId < 1 || typeof c.type1 !== 'string') continue;
    const fix = AJUSTE_TIPOS[pokeId];
    const types = (fix ? [fix[0], fix[1]] : [c.type1, c.type2]).filter((t): t is string => typeof t === 'string' && !!t).map((t) => t.toUpperCase());
    const evo = fin(c.evolvesToId);
    out.push({
      pokeId,
      name: typeof c.name === 'string' ? c.name : `#${pokeId}`,
      types,
      base: {
        hp: fin(c.baseHp) ?? 50, atk: fin(c.baseAtk) ?? 50, def: fin(c.baseDef) ?? 50,
        spAtk: fin(c.baseSpAtk) ?? 50, spDef: fin(c.baseSpDef) ?? 50, speed: fin(c.baseSpeed) ?? 50,
      },
      huntLevel: fin(c.huntLevel) ?? 0,
      evolvesToId: evo !== null && evo > 0 && evo !== pokeId ? evo : null,
      evolveLevel: fin(c.evolveLevel) && Number(c.evolveLevel) > 0 ? Number(c.evolveLevel) : null,
      attacks: (Array.isArray(c.attacks) ? c.attacks : []).map(parseAttack).filter((a): a is Attack => a !== null),
      ...(fin(c.sellValue) !== null ? { sellValue: Number(c.sellValue) } : {}),
      ...(typeof c.rarity === 'string' && c.rarity ? { rarity: c.rarity.toUpperCase() } : {}),
    });
  }
  return out;
}

const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Espécies por id e por nome (o nome do pokémon na equipe às vezes é o apelido; o id manda). */
export class SpeciesCatalog {
  private byId = new Map<number, SpeciesInfo>();
  private byName = new Map<string, SpeciesInfo>();

  setBase(list: SpeciesInfo[]): void {
    this.byId = new Map();
    this.byName = new Map();
    for (const s of list) {
      if (!this.byId.has(s.pokeId)) this.byId.set(s.pokeId, s);
      const k = norm(s.name);
      if (k && !this.byName.has(k)) this.byName.set(k, s);
    }
  }

  get size(): number { return this.byId.size; }
  /** Espécies com pokeId abaixo de `max` (a Pokédex sem a Outland: max = 2001). */
  countBelow(max: number): number { let n = 0; for (const id of this.byId.keys()) if (id < max) n++; return n; }
  get(pokeId: number | null | undefined): SpeciesInfo | null { return pokeId == null ? null : this.byId.get(Number(pokeId)) ?? null; }
  named(name: unknown): SpeciesInfo | null { return typeof name === 'string' ? this.byName.get(norm(name)) ?? null : null; }
  /** Pelo id da espécie; sem ele, pelo nome. */
  find(pokeId: unknown, name?: unknown): SpeciesInfo | null { return this.get(fin(pokeId)) ?? this.named(name); }
}

export const speciesCatalog = new SpeciesCatalog();
