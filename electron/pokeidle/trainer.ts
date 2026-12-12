// Cartão do treinador lido do estado do jogo: retrato (looktype + cores da roupa), XP do nível e pokémon em campo.
// Mesmas regras do cliente oficial (app.js: pintarTreinador, spriteDeMim; cores-outfit.mjs: normalizarVisual). Sem Electron.
import type { TrainerCard, TrainerLook } from '../../shared/types';
import type { Dict, EstadoState } from './protocol';

/** LOOKTYPE_TREINADOR do app.js: o boneco padrão quando a loja não informa outro. */
export const DEFAULT_TRAINER_LOOKTYPE = 159;
/** VISUAL_PADRAO de cores-outfit.mjs (cabeça, corpo, pernas, pés). */
export const DEFAULT_VISUAL: TrainerLook['visual'] = [78, 69, 114, 114];
/** PALETA tem 19 tons × 7 faixas. */
export const PALETTE_SIZE = 133;
const REGIONS = ['cabeca', 'corpo', 'pernas', 'pes'] as const;

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** normalizarVisual + empacotarVisual: aceita array ou objeto por região; cor inválida vira a padrão. */
export function packVisual(v: unknown): TrainerLook['visual'] {
  const read = (i: number): unknown => (Array.isArray(v) ? v[i] : isObj(v) ? v[REGIONS[i]] : undefined);
  return DEFAULT_VISUAL.map((def, i) => {
    const n = Number(read(i));
    return Number.isInteger(n) && n >= 0 && n < PALETTE_SIZE ? n : def;
  }) as TrainerLook['visual'];
}

/** Retrato do treinador; `null` sem estado do jogo (a loja ainda não chegou). */
export function readTrainerLook(estado: EstadoState): TrainerLook | null {
  const loja = estado.loja;
  if (!isObj(loja)) return null;
  const lt = fin(loja.looktype);
  return { looktype: lt !== null && lt > 0 ? Math.round(lt) : DEFAULT_TRAINER_LOOKTYPE, visual: packVisual(loja.visual) };
}

export const sameLook = (a: TrainerLook | null | undefined, b: TrainerLook | null | undefined): boolean =>
  !!a && !!b && a.looktype === b.looktype && a.visual.every((c, i) => c === b.visual[i]);

/** XP dentro do nível atual e quanto falta no total do nível (barra do HUD do jogo). */
export function readXp(e: Dict): TrainerCard['xp'] {
  const xp = fin(e.xp);
  const base = fin(e.xpNivel);
  const next = fin(e.xpProximo);
  if (xp === null || base === null || next === null || next <= base) return null;
  return { into: Math.max(0, xp - base), span: next - base };
}

function readActive(estado: EstadoState): TrainerCard['active'] {
  const id = fin(estado.activeId);
  if (id === null) return null;
  const pk = Object.values(estado.pokemons).find((p) => fin(p.id) === id) ?? estado.pokemons[String(id)];
  if (!pk) return null;
  const name = typeof pk.name === 'string' ? pk.name : typeof pk.nome === 'string' ? pk.nome : null;
  if (!name) return null;
  const lt = fin(pk.looktype);
  return { name, level: fin(pk.level) ?? fin(pk.nivel) ?? 0, looktype: lt !== null && lt > 1 ? lt : null, shiny: pk.shiny === true };
}

/** O que a Início mostra do treinador; `null` sem estado (conta no modo visual ou ainda conectando). */
export function readTrainerCard(estado: EstadoState): TrainerCard | null {
  if (!isObj(estado.loja) && fin(estado.level) === null) return null;
  return { xp: readXp(estado), active: readActive(estado) };
}
