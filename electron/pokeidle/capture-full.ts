import type { SpeciesInfo } from '../autopilot/species';
import { captureGrade, meetsGrade } from '../automation/grade';
import type { Dict } from './protocol';

// O evento {k:'capturado'} às vezes chega sem IVs (e sem nota). O pokémon completo vem em estado.pokemons (pkMud),
// às vezes antes, às vezes logo depois do evento. Sem IVs a nota oficial não sai e o alerta high_grade não dispara.

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** Pokémon completo do estado pelo id do evento. */
export function findFullPokemon(pokemons: Record<string, Dict>, id: unknown): Dict | undefined {
  const n = fin(id);
  if (n === null) return undefined;
  return pokemons[String(n)] ?? Object.values(pokemons).find((p) => fin(p.id) === n);
}

/** Pokémon do evento completado com o do estado: o evento vale; IVs e nota que faltarem vêm do estado. */
export function mergeCapturedPokemon(ev: Dict, full: Dict | undefined): Dict {
  if (!full) return ev;
  const out: Dict = { ...full, ...ev };
  if (!isObj(ev.ivs) && isObj(full.ivs)) out.ivs = full.ivs;
  if (fin(ev.nota) === null && fin(full.nota) !== null) out.nota = full.nota;
  return out;
}

/** `batalha` com os pokémons capturados completados pelo estado (o msg original não é alterado). */
export function enrichCaptureEvents(msg: Dict, pokemons: Record<string, Dict>): Dict {
  if (!Array.isArray(msg.ev)) return msg;
  let changed = false;
  const ev = (msg.ev as unknown[]).map((e) => {
    if (!isObj(e) || e.k !== 'capturado' || !isObj(e.pokemon)) return e;
    const full = findFullPokemon(pokemons, e.pokemon.id);
    if (!full) return e;
    changed = true;
    return { ...e, pokemon: mergeCapturedPokemon(e.pokemon, full) };
  });
  return changed ? { ...msg, ev } : msg;
}

export const PENDING_GRADE_MS = 10 * 60_000;
const MAX_PENDING = 20;

export interface LateGrade { pokemonId: number; name: string; grade: number; alert: boolean }

/**
 * Capturas que saíram sem nota (sem IVs no evento nem no estado ainda). Quando o estado traz o pokémon com IVs,
 * calcula a nota e diz se o alerta de nota alta vale (uma vez por captura).
 */
export class PendingCaptureGrades {
  private pending: { id: number; pokemon: Dict; at: number }[] = [];

  get size(): number { return this.pending.length; }

  /** Registra as capturas do `batalha` (já completado) que ficaram sem nota. */
  track(msg: Dict, now: number, findSpecies?: (pk: Dict) => SpeciesInfo | null): void {
    for (const e of Array.isArray(msg.ev) ? (msg.ev as unknown[]) : []) {
      if (!isObj(e) || e.k !== 'capturado' || !isObj(e.pokemon)) continue;
      const id = fin(e.pokemon.id);
      if (id === null || captureGrade(e.pokemon, findSpecies?.(e.pokemon)) !== null) continue;
      if (this.pending.some((p) => p.id === id)) continue;
      this.pending.push({ id, pokemon: e.pokemon, at: now });
      if (this.pending.length > MAX_PENDING) this.pending.shift();
    }
  }

  /** Estado novo: resolve as pendentes que agora têm nota. Vencidas (> PENDING_GRADE_MS) caem. */
  resolve(pokemons: Record<string, Dict>, now: number, minGrade?: number, findSpecies?: (pk: Dict) => SpeciesInfo | null): LateGrade[] {
    if (!this.pending.length) return [];
    const out: LateGrade[] = [];
    this.pending = this.pending.filter((p) => {
      if (now - p.at > PENDING_GRADE_MS) return false;
      const full = findFullPokemon(pokemons, p.id);
      if (!full) return true;
      const pk = mergeCapturedPokemon(p.pokemon, full);
      const grade = captureGrade(pk, findSpecies?.(pk));
      if (grade === null) return true;
      const name = String(pk.nome ?? pk.especie ?? 'Captura');
      out.push({ pokemonId: p.id, name, grade, alert: meetsGrade(grade, minGrade) });
      return false;
    });
    return out;
  }

  clear(): void { this.pending = []; }
}
