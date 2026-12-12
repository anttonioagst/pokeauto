// Revisor de time: olha cada pokémon da equipe (nível, IV, qualidade, potência, nota, tipos) e diz o papel dele no
// plano, quem deve lutar, quem precisa de XP e quem é peso morto, e o que falta para evoluir.
// Faz sozinho só o que é seguro e sem custo (pôr o foco em campo, pela Progressão). Com as opções do Autopilot ligadas
// (desligadas por padrão), também evolui com a pedra que já está na bolsa (planEvolution) e diz quem vale treinar
// (trainWorth); trocar de ativo por tipo e tirar alguém da equipe continuam sugestão.
// Evolução (app.js v1.540.10, infoEvolucao/pedirEvolucao): { t:'pokemon.evoluir', pokemonId, alvoId } com nível ≥ o do
// destino e 1 pedra do tipo (pedraDaEspecie: TIPO_DA_PEDRA_POR_ESPECIE, senão o tipo primário; shiny usa Shiny Stone).
// Puro: sem Electron.
import type { TeamMemberView, TeamReviewView, TeamRole } from '../../shared/types';
import type { HuntEstimate } from '../autopilot/hunt-brain';
import { type SpeciesInfo, stoneTypeOf } from '../autopilot/species';
import { typePt } from '../autopilot/combat';
import type { Dict } from '../pokeidle/protocol';
import { OUTLAND_POKE_MIN } from './pokedex';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const IV_MAX = 32;
/** Abaixo disso do nível do foco, o pokémon precisa de XP de fora (XP Share/posto) para voltar a ser útil. */
export const TRAIN_GAP = 5;
/** Peso morto: tão atrás do treinador e de IV/potência fracos. */
export const DEAD_GAP = 10;
export const DEAD_IV_PCT = 50;
/** Outro do time rende tanto a mais na hunt atual que vale sugerir a troca de ativo. */
export const SWITCH_SUGGEST_GAIN = 1.5;

export const teamList = (estado: Dict): Dict[] => {
  const p = estado.pokemons;
  return (Array.isArray(p) ? p : isObj(p) ? Object.values(p) : []).filter(isObj)
    .filter((x) => x.slot !== null && x.slot !== undefined && fin(x.slot) !== null && fin(x.id) !== null)
    .sort((a, b) => Number(a.slot) - Number(b.slot));
};

const nameOf = (pk: Dict, sp: SpeciesInfo | null): string =>
  typeof pk.nome === 'string' && pk.nome ? pk.nome : typeof pk.name === 'string' && pk.name ? pk.name : sp?.name ?? `#${pk.speciesId ?? '?'}`;

export const labelOf = (pk: Dict, sp: SpeciesInfo | null = null): string => `${nameOf(pk, sp)} Nv ${fin(pk.level) ?? '?'}`;

/** podeUsarPokemon (shared/pokemon-nivel-treinador.mjs): o inicial sempre; os outros até o nível do treinador + 5. */
export const USE_LEVEL_MARGIN = 5;
export const podeUsarPokemon = (trainerLevel: number, pk: Dict): boolean =>
  pk.starter === true || (fin(pk.level) ?? 0) <= trainerLevel + USE_LEVEL_MARGIN;

/** Desmaiado (HP 0): o jogo tira de campo sozinho e recusa pô-lo de volta até curar. HP desconhecido conta como vivo. */
export const fainted = (pk: Dict): boolean => { const hp = fin(pk.hp); return hp !== null && hp <= 0; };

/**
 * Quem deve lutar. Inicial primeiro (o plano é subir o inicial antes do resto: ele sempre pode lutar e tem a melhor
 * qualidade); sem inicial na equipe, ou com `starterFirst` desligado, o usável de maior nível.
 */
export function plannedActive(estado: Dict, starterFirst: boolean): Dict | null {
  const team = teamList(estado);
  if (!team.length) return null;
  const lv = fin(estado.level) ?? 0;
  if (starterFirst) {
    const s = team.find((p) => p.starter === true);
    if (s) return s;
  }
  const usable = team.filter((p) => podeUsarPokemon(lv, p));
  if (!usable.length) return null;
  return usable.reduce((a, b) => ((fin(b.level) ?? 0) > (fin(a.level) ?? 0) ? b : a));
}

export function ivPct(pk: Dict): number | null {
  const iv = pk.ivs;
  if (!isObj(iv)) return null;
  const vals = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'].map((k) => fin(iv[k])).filter((v): v is number => v !== null);
  return vals.length ? Math.round((vals.reduce((t, v) => t + v, 0) / vals.length / IV_MAX) * 100) : null;
}

export interface EvolveInfo {
  toId: number; to: string; level: number; stone: string; stoneItemId: number | null; have: number; ready: boolean; text: string;
  /** Níveis que faltam (0 = já tem o nível). */
  levelsLeft: number;
}

/** O que falta para evoluir (null = não evolui, variante Outland ou espécie desconhecida). */
export function evolveInfo(pk: Dict, sp: SpeciesInfo | null, ctx: { species(id: number): SpeciesInfo | null; stones: unknown; estado: Dict }): EvolveInfo | null {
  if (!sp || sp.pokeId >= OUTLAND_POKE_MIN || sp.evolvesToId === null) return null;
  const dest = ctx.species(sp.evolvesToId);
  const to = dest?.name ?? `#${sp.evolvesToId}`;
  const level = sp.evolveLevel ?? 1;
  const lv = fin(pk.level) ?? 0;
  let stone: string;
  let itemId: number | null = null;
  let have: number;
  if (pk.shiny === true) {
    stone = 'Shiny Stone';
    const ss = ctx.estado.shinyStone;
    have = isObj(ss) ? fin(ss.pedras) ?? 0 : 0;
  } else {
    const type = stoneTypeOf(sp);
    const tbl = isObj(ctx.stones) ? ctx.stones : {};
    const row = type && isObj(tbl[type]) ? (tbl[type] as Dict) : null;
    itemId = row ? fin(row.itemId) : null;
    stone = row && typeof row.nome === 'string' ? row.nome : `pedra ${typePt(type)}`;
    const items = isObj(ctx.estado.items) ? ctx.estado.items : {};
    have = itemId !== null ? fin(items[itemId]) ?? 0 : 0;
  }
  const ready = lv >= level && have >= 1;
  const text = ready
    ? `pode evoluir para ${to} agora (tem ${stone})`
    : lv >= level ? `evolui para ${to} com ${stone} (0 na bolsa)` : `evolui para ${to} no Nv ${level} com ${stone} (${have} na bolsa)`;
  return { toId: sp.evolvesToId, to, level, stone, stoneItemId: itemId, have, ready, text, levelsLeft: Math.max(0, level - lv) };
}

/**
 * Espécies com mais de um destino de evolução (shared/evolucoes-ramificadas.mjs: Gloom, Poliwhirl, Slowpoke, Eevee,
 * Tyrogue, Wurmple, Kirlia, Nincada, Snorunt, Clamperl, Burmy, Cosmoem, Applin, Toxel, Charcadet). O catálogo só traz um
 * evolvesToId: a escolha é do jogador, então "Evoluir sozinho" não mexe nelas.
 */
export const BRANCHED_EVOLUTION: ReadonlySet<number> = new Set([44, 61, 79, 133, 236, 265, 281, 290, 361, 366, 412, 790, 840, 848, 935]);

/**
 * Por que "Evoluir sozinho" não evolui este pokémon agora; null = pode (nível e pedra na bolsa).
 * Ordem: pedido do jogador, shiny (Shiny Stone é rara: fica com ele), destino com escolha, pedra desconhecida, nível, pedra.
 * Nunca compra a pedra: sem ela, espera o drop (gemas e diamantes nunca entram; a loja do NPC não vende pedra).
 */
export function evolveHold(pk: Dict, sp: SpeciesInfo | null, evo: EvolveInfo | null, noEvolve: ReadonlySet<number>): string | null {
  if (!evo || !sp) return null;
  if (noEvolve.has(Number(pk.id))) return 'você pediu para não evoluir';
  if (pk.shiny === true) return 'shiny: a Shiny Stone fica com você';
  if (BRANCHED_EVOLUTION.has(sp.pokeId)) return 'tem mais de um destino: a escolha fica com você';
  if (evo.stoneItemId === null) return `não sei qual item é a ${evo.stone}`;
  if (evo.levelsLeft > 0) return `faltam ${evo.levelsLeft} níveis`;
  if (evo.have < 1) return `sem ${evo.stone} na bolsa (não compro pedra: espero o drop)`;
  return null;
}

export interface EvolvePlan { pokemonId: number; alvoId: number; from: string; to: string; level: number; stone: string; stoneItemId: number }

/**
 * Próxima evolução que "Evoluir sozinho" pode fazer: só da equipe, o foco primeiro (o inicial é o plano), depois pela
 * ordem dos slots. Duas evoluções que pedem a mesma pedra não disputam: sai uma por vez e a próxima relê a bolsa.
 * `skip` = pokémon em que o jogo já recusou (espera antes de tentar de novo).
 */
export function planEvolution(d: {
  estado: Dict; starterFirst: boolean; species(pokeId: number, name?: string): SpeciesInfo | null; stones: unknown;
  noEvolve: ReadonlySet<number>; skip?: ReadonlySet<number>;
}): EvolvePlan | null {
  const team = teamList(d.estado);
  const focus = plannedActive(d.estado, d.starterFirst);
  const order = focus ? [focus, ...team.filter((p) => Number(p.id) !== Number(focus.id))] : team;
  for (const pk of order) {
    if (d.skip?.has(Number(pk.id))) continue;
    const sp = d.species(Number(pk.speciesId), typeof pk.nome === 'string' ? pk.nome : undefined);
    const evo = evolveInfo(pk, sp, { species: (id) => d.species(id), stones: d.stones, estado: d.estado });
    if (!evo || evolveHold(pk, sp, evo, d.noEvolve) !== null || !evo.ready || evo.stoneItemId === null) continue;
    return { pokemonId: Number(pk.id), alvoId: evo.toId, from: labelOf(pk, sp), to: evo.to, level: evo.level, stone: evo.stone, stoneItemId: evo.stoneItemId };
  }
  return null;
}

/** "Bem acima do resto": o foco tem pelo menos isso de níveis a mais para valer pôr outro para treinar. */
export const TRAIN_START_GAP = 10;
/** O treino acaba quando o treinado chega a isso do foco (deixa de ser "treino" no revisor). */
export const TRAIN_STOP_GAP = TRAIN_GAP;

/**
 * Vale treinar (pôr em campo por um bloco no lugar do foco)? Só quem o jogo deixa lutar, de pé, sem ser peso morto e
 * bem atrás do foco. A segurança da hunt (risco baixo, XP/h não cai demais) é conferida pela Progressão com o cérebro.
 */
export function trainWorth(m: Pick<TeamMemberView, 'role' | 'level' | 'starter'>, focusLevel: number, trainerLevel: number, fainted_ = false): string | null {
  if (m.role === 'foco') return null;
  if (m.role === 'peso-morto') return null;
  if (fainted_) return null;
  if (!m.starter && m.level > trainerLevel + USE_LEVEL_MARGIN) return null;
  return focusLevel - m.level >= TRAIN_START_GAP ? `${focusLevel - m.level} níveis atrás do foco` : null;
}

export interface ReviewDeps {
  estado: Dict;
  trainerLevel: number;
  starterFirst: boolean;
  species(pokeId: number, name?: string): SpeciesInfo | null;
  /** welcome.pedrasEvolucao. */
  stones: unknown;
  /** Opções do Autopilot (desligadas = só sugestão). */
  autoEvolve?: boolean;
  noEvolve?: readonly number[];
  trainTeam?: boolean;
  /** Treino em andamento (Progressão). */
  training?: TeamReviewView['training'];
  /** Hunt atual e a estimativa de um pokémon nela (cérebro de hunt); ausentes = sem comparação por tipo. */
  huntSlug?: string | null;
  huntName?: string | null;
  estimate?(pk: Dict, slug: string): HuntEstimate | null;
}

/** Papel, notas e sugestões de cada pokémon da equipe. */
export function reviewTeam(d: ReviewDeps): TeamReviewView | null {
  const team = teamList(d.estado);
  if (!team.length) return null;
  const focus = plannedActive(d.estado, d.starterFirst);
  const focusLv = fin(focus?.level) ?? 0;
  const activeId = fin(d.estado.activeId);
  const suggestions: string[] = [];
  const noEvolve = new Set(d.noEvolve ?? []);
  const training = d.training ?? null;
  const here = new Map<number, HuntEstimate | null>();
  if (d.huntSlug && d.estimate) for (const pk of team) here.set(Number(pk.id), d.estimate(pk, d.huntSlug));
  const members: TeamMemberView[] = team.map((pk) => {
    const sp = d.species(Number(pk.speciesId), typeof pk.nome === 'string' ? pk.nome : undefined);
    const lv = fin(pk.level) ?? 0;
    const iv = ivPct(pk);
    const pot = fin(pk.potencia);
    const isFocus = focus !== null && Number(pk.id) === Number(focus.id);
    const notes: string[] = [];
    let role: TeamRole;
    if (isFocus) role = 'foco';
    else if (pk.starter !== true && pk.shiny !== true && lv <= d.trainerLevel - DEAD_GAP && (iv === null || iv < DEAD_IV_PCT) && (pot === null || pot <= 2)) role = 'peso-morto';
    else if (lv < focusLv - TRAIN_GAP) role = 'treino';
    else role = 'reserva';
    if (lv > d.trainerLevel + 5 && pk.starter !== true) notes.push(`acima do nível do treinador + 5: não pode lutar até o treinador chegar ao Nv ${lv - 5}`);
    if (role === 'treino') notes.push(`${focusLv - lv} níveis atrás do foco: XP Share/posto de casa`);
    if (role === 'peso-morto') notes.push(`IV ${iv ?? '?'}%${pot !== null ? `, potência ${pot}` : ''} e ${d.trainerLevel - lv} níveis atrás do treinador`);
    const evo = evolveInfo(pk, sp, { species: (id) => d.species(id), stones: d.stones, estado: d.estado });
    const hold = evolveHold(pk, sp, evo, noEvolve);
    if (evo?.ready) {
      if (d.autoEvolve && hold === null) suggestions.push(`${labelOf(pk, sp)} ${evo.text}: "Evoluir sozinho" faz isso no próximo passo (gasta 1 ${evo.stone}).`);
      else if (!noEvolve.has(Number(pk.id))) suggestions.push(`${labelOf(pk, sp)} ${evo.text}: evoluir gasta a pedra e não volta, fica com você${hold ? ` (${hold})` : ''}.`);
    }
    const est = here.get(Number(pk.id)) ?? null;
    const isTraining = training !== null && training.id === Number(pk.id);
    const worth = isTraining ? null : trainWorth({ role, level: lv, starter: pk.starter === true }, focusLv, d.trainerLevel, fainted(pk));
    if (worth && est && !est.viable) notes.push('não rende na hunt atual: treina em outra');
    return {
      id: Number(pk.id), name: nameOf(pk, sp), level: lv, types: (sp?.types ?? []).map(typePt).join('/'),
      starter: pk.starter === true, shiny: pk.shiny === true, inField: activeId !== null && Number(pk.id) === activeId, role,
      ivPct: iv, quality: fin(pk.quality), potencia: pot, nota: fin(pk.nota),
      evolve: evo?.text ?? null, evolveReady: !!evo?.ready,
      evolveInLevels: evo ? evo.levelsLeft : null, noEvolve: noEvolve.has(Number(pk.id)), evolveHold: hold,
      train: isTraining ? 'treinando' : worth ? 'vale' : null,
      trainWhy: isTraining ? training!.why : worth,
      hereXph: est ? (est.viable ? est.trainerXpPerHour : 0) : null, hereEff: est ? est.eff : null, notes,
    };
  });
  // Troca de ativo por tipo: só sugestão (o plano sobe o foco primeiro; ver roadmap "Trocar pokémon").
  const f = members.find((m) => m.role === 'foco');
  if (f && d.huntName && f.hereXph !== null) {
    const sw = switchCandidate(members, d.trainerLevel);
    if (sw) suggestions.push(`Em ${d.huntName}, ${sw.to.name} Nv ${sw.to.level} (${sw.to.types}) renderia ~${Math.round(sw.gain * 10) / 10}× o XP/h de ${f.name}: troca de ativo por hunt ainda não é automática.`);
    if (f.hereXph === 0) suggestions.push(`${f.name} não rende em ${d.huntName} (tipo ou nível): o cérebro de hunt evita essa hunt para ele.`);
  }
  const dead = members.filter((m) => m.role === 'peso-morto');
  if (dead.length) suggestions.push(`Peso morto na equipe: ${dead.map((m) => `${m.name} Nv ${m.level}`).join(', ')}. Troque por uma captura melhor quando aparecer (não solto nada sozinho).`);
  const worthy = members.filter((m) => m.train === 'vale');
  if (worthy.length && !d.trainTeam && !training) {
    suggestions.push(`Vale treinar ${worthy.map((m) => `${m.name} Nv ${m.level}`).join(', ')} (${TRAIN_START_GAP}+ níveis atrás do foco): ligue "Treinar o time" ou ponha em campo à mão numa hunt fácil.`);
  }
  return {
    focus: focus ? labelOf(focus, d.species(Number(focus.speciesId))) : null, members, suggestions,
    autoEvolve: !!d.autoEvolve, trainTeam: !!d.trainTeam, training,
  };
}

/**
 * PONTO DE EXTENSÃO "Trocar pokémon por hunt" (desligado; roadmap-extensoes-e-agentes.md, item 26 e §1.4). A outra
 * metade do item 26, o rodízio de treino, já existe: "Treinar o time" (ProgressionRunner.train, trainWorth).
 *
 * quem da equipe renderia pelo menos SWITCH_SUGGEST_GAIN× o XP/h do foco na hunt atual. Hoje só vira sugestão no
 * revisor. Para ligar: a Progressão, na parte 'team', mandaria { t:'team.active', pokemonId: to.id } quando a config
 * `switchByHunt` estiver ligada, travando a troca pelo bloco do plano (sem ping-pong) e voltando ao foco ao sair da
 * hunt; o cérebro passaria a estimar cada hunt com o melhor do time para ela (HuntBrain.estimateFor) em vez de só o foco.
 */
export function switchCandidate(members: TeamMemberView[], trainerLevel: number): { to: TeamMemberView; gain: number } | null {
  const f = members.find((m) => m.role === 'foco');
  if (!f || f.hereXph === null) return null;
  const usable = members.filter((m) => m.role !== 'foco' && (m.starter || m.level <= trainerLevel + 5) && (m.hereXph ?? 0) > 0);
  const better = usable.sort((a, b) => (b.hereXph ?? 0) - (a.hereXph ?? 0))[0];
  if (!better) return null;
  const gain = (better.hereXph ?? 0) / Math.max(1, f.hereXph);
  return gain >= SWITCH_SUGGEST_GAIN ? { to: better, gain } : null;
}
