// Linhagem de evolução das espécies: ancestrais (para o piso da nota oficial) e destinos (para o degrau de captura).
// O catálogo público (/assets/creatures.json + creatures-novos.json) só traz um evolvesToId por espécie; o cliente
// completa as evoluções ramificadas com /shared/evolucoes-ramificadas.mjs. A tabela abaixo segue esse arquivo, e um
// destino só vale se a espécie existir no catálogo carregado (destino validado).
// Puro: sem Electron. O índice corrente é registrado por captureCaps (capture-stage.ts), que já recebe o catálogo.
import type { BaseStats } from '../autopilot/species';

/** Destinos de cada espécie com mais de uma evolução (as chaves são as de team-review BRANCHED_EVOLUTION). */
export const BRANCH_DESTINATIONS: Readonly<Record<number, readonly number[]>> = {
  44: [45, 182], // Gloom → Vileplume, Bellossom
  61: [62, 186], // Poliwhirl → Poliwrath, Politoed
  79: [80, 199], // Slowpoke → Slowbro, Slowking
  133: [134, 135, 136, 196, 197, 470, 471, 700], // Eevee
  236: [106, 107, 237], // Tyrogue → Hitmonlee, Hitmonchan, Hitmontop
  265: [266, 268], // Wurmple → Silcoon, Cascoon
  281: [282, 475], // Kirlia → Gardevoir, Gallade
  290: [291, 292], // Nincada → Ninjask, Shedinja
  361: [362, 478], // Snorunt → Glalie, Froslass
  366: [367, 368], // Clamperl → Huntail, Gorebyss
  412: [413, 414], // Burmy → Wormadam, Mothim
  790: [791, 792], // Cosmoem → Solgaleo, Lunala
  840: [841, 842, 1011], // Applin → Flapple, Appletun, Dipplin
  848: [849], // Toxel → Toxtricity (duas formas, um id)
  935: [936, 937], // Charcadet → Armarouge, Ceruledge
};

const MAX_DEPTH = 8;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const posInt = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export interface EvolutionIndex {
  /** Stats-base crus de cada espécie do catálogo. */
  bases: Map<number, BaseStats>;
  /** Espécie → destinos (evolvesToId + destinos ramificados validados). */
  next: Map<number, Set<number>>;
  /** Espécie → de quem ela evolui. */
  prev: Map<number, Set<number>>;
}

export interface Ancestor { pokeId: number; bases: BaseStats; passos: number }

/** Índice a partir de um ou mais catálogos ({creatures:[...]} ou a lista direto). */
export function buildEvolutionIndex(...sources: unknown[]): EvolutionIndex {
  const bases = new Map<number, BaseStats>();
  const to = new Map<number, number | null>();
  for (const src of sources) {
    const list = Array.isArray(src) ? src : isObj(src) && Array.isArray(src.creatures) ? src.creatures : [];
    for (const c of list) {
      if (!isObj(c)) continue;
      const id = posInt(c.pokeId);
      if (id === null) continue;
      const evo = posInt(c.evolvesToId);
      if (!to.has(id) || (to.get(id) === null && evo !== null)) to.set(id, evo !== null && evo !== id ? evo : null);
      if (!bases.has(id)) {
        bases.set(id, {
          hp: fin(c.baseHp) ?? 50, atk: fin(c.baseAtk) ?? 50, def: fin(c.baseDef) ?? 50,
          spAtk: fin(c.baseSpAtk) ?? 50, spDef: fin(c.baseSpDef) ?? 50, speed: fin(c.baseSpeed) ?? 50,
        });
      }
    }
  }
  const next = new Map<number, Set<number>>();
  const prev = new Map<number, Set<number>>();
  // evolvesToId vale como o catálogo diz (igual ao cliente); destino ramificado só se a espécie existir no catálogo.
  const link = (a: number, b: number, validate: boolean) => {
    if (a === b || (validate && !to.has(b))) return;
    if (!next.has(a)) next.set(a, new Set());
    next.get(a)!.add(b);
    if (!prev.has(b)) prev.set(b, new Set());
    prev.get(b)!.add(a);
  };
  for (const [id, evo] of to) {
    if (!next.has(id)) next.set(id, new Set());
    if (evo !== null) link(id, evo, false);
    for (const d of BRANCH_DESTINATIONS[id] ?? []) link(id, d, true);
  }
  return { bases, next, prev };
}

/** Ancestrais da espécie com a distância em evoluções (o mais próximo primeiro). */
export function ancestorsOf(index: EvolutionIndex, pokeId: number): Ancestor[] {
  const out: Ancestor[] = [];
  const seen = new Set([pokeId]);
  let frontier = [pokeId];
  for (let passos = 1; passos <= MAX_DEPTH && frontier.length; passos++) {
    const nextFrontier: number[] = [];
    for (const id of frontier) {
      for (const p of index.prev.get(id) ?? []) {
        if (seen.has(p)) continue;
        seen.add(p);
        nextFrontier.push(p);
        const bases = index.bases.get(p);
        if (bases) out.push({ pokeId: p, bases, passos });
      }
    }
    frontier = nextFrontier;
  }
  return out;
}

let current: EvolutionIndex | null = null;

/** Registra o índice do catálogo carregado (vazio não substitui um índice bom). */
export function setEvolutionIndex(index: EvolutionIndex): void {
  if (index.bases.size) current = index;
}

/** Índice corrente; null até o catálogo carregar. */
export const evolutionIndex = (): EvolutionIndex | null => current;
