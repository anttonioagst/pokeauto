// Progressão do Autopilot completo: Pokédex (captura das espécies que faltam), rota por objetivo
// (captura, gold, XP) e o build sem custo (Prey Picker, Garagem, XP Share, Auto Coleção, equipe ativa).
// Toda mensagem é a do cliente oficial (app.js v1.540.10), com o payload exato e confirmação pelo estado:
//   auto.set (pacoteAutoSet, l. 32876)            → estado.automation.autoBallAteCapturar / ballIds
//   ball.throw {ballId, slot} (l. 33007)          → evento {k:'capturado'} / Pokédex c > 0
//   prey.escolher {cartela, dia, pk} (l. 77269)   → estado.automation.prey.cartelas[i].pk
//   bicicleta.equipar {bicicletaId} (l. 74799)    → estado.bicicleta.equipada
//   xpshare.escolher {casaId, slot, pokemonId} (l. 41787) → estado.casa.lista[].postos[slot]
//   shop.autoColecao {regra} (l. 82001)           → estado.automation.autoColecao
//   team.active {pokemonId} (l. 6413)             → estado.activeId
//   pokemon.evoluir {pokemonId, alvoId} (infoEvolucao/pedirEvolucao) → estado.pokemons[id].speciesId === alvoId
// Compras (bolas, bike, boost) não saem daqui: viram pedido à Economia (ProgressionEconomy.request).
// Puro: sem Electron, testável em Node.
import type {
  BuildPartId, DecisionLog, ProgressionConfig, ProgressionEconomy, ProgressionObjective, ProgressionPurchaseRequest, ProgressionView,
} from '../../shared/types';
import type { Dict } from '../pokeidle/protocol';
import { goldForMobLevel, pickOutlandTier } from '../autopilot/routes-meta';
import { easierLevel } from '../autopilot/engine';
import type { HuntBrain } from '../autopilot/hunt-brain';
import { previewCapture, speciesRate } from './capture-preview';
import { parseCaptureRules, parseShop } from './shop';
import type { SpeciesInfo } from '../autopilot/species';
import {
  TRAIN_START_GAP, TRAIN_STOP_GAP, fainted, labelOf, planEvolution, plannedActive, podeUsarPokemon, reviewTeam, teamList, trainWorth,
} from './team-review';
import { chaveDoDiaSazonal, pacoteAutoSet } from './game-rules';
import { type SendResult, ERROR_ATTRIBUTION_MS, jitter } from './gate';
import {
  type BallInfo, type CaptureTarget, CorpseTracker, type HuntEntry, ballStock, captured, capturedSpecies, dexProgress, fallbackBall,
  huntRequirement, missingTargets, parseBalls, parseHuntCatalog, pokedexKnown, readPokedex, sameSpecies, vipActive,
} from './pokedex';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Hunt com nocaute recente fica fora da captura e do farm de gold por esse tempo (nocaute custa 10% do XP do nível). */
export const RISK_WINDOW_MS = 6 * HOUR;
/** Espécie que esgotou o tempo de captura volta para a fila depois disso. */
export const SKIP_MS = 6 * HOUR;
/** Primeira ação do build depois de ficar online. */
export const FIRST_DELAY_MS: [number, number] = [20_000, 40_000];
/** Espaço entre duas ações do build. */
export const GAP_MS: [number, number] = [8_000, 20_000];
export const CONFIRM_TIMEOUT_MS = 15_000;
export const RETRY_AFTER_MS = 15 * MIN;
/** Trocar o pokémon em campo: depois de uma recusa (sem motivo conhecido), tenta de novo nesse tempo. */
export const TEAM_RETRY_MS = 2 * MIN;
/**
 * Janela da troca do ativo. O jogo ignora team.active com o pokémon desmaiado (HP 0: ele mesmo já pôs o suplente) e
 * costuma ignorar no meio da luta; a troca sai no Centro, logo depois de um hunt.select ou numa brecha de combate
 * (trava centroLivreEm vencida). Sem brecha por esse tempo (hunt que repõe selvagem sem parar), manda assim mesmo;
 * depois de MAX_ATTEMPTS recusas só volta a tentar após fim de combate, cura ou mudança na equipe.
 */
export const TEAM_WINDOW_WAIT_MS = 2 * MIN;
/** Aviso "desmaiou, volta depois do Centro" no máximo uma vez nesse intervalo. */
export const TEAM_FAINT_NOTE_MS = 30 * MIN;
export const MAX_ATTEMPTS = 3;
/** Reenvio do auto.set de captura se o estado não mostrar a bola armada. */
export const ARM_RETRY_MS = 30_000;
/** Sem VIP: intervalo entre arremessos manuais e tentativas por corpo. */
export const THROW_GAP_MS = 3_000;
export const THROWS_PER_CORPSE = 3;
/** Pedido repetido à Economia (mesmo tipo e motivo) só depois disso. */
export const REQUEST_EVERY_MS = 30 * MIN;
/** Gold/h e XP/h medidos só contam depois desse tempo na hunt. */
export const MIN_SAMPLE_MS = 5 * MIN;
/** Evoluir: depois de MAX_ATTEMPTS recusas do jogo para o mesmo pokémon, espera isso antes de tentar de novo. */
export const EVOLVE_GIVE_UP_MS = 6 * HOUR;
/**
 * Treinar o time. O treinado só entra se render pelo menos TRAIN_MIN_RATIO do XP/h do treinador que o foco faria na
 * hunt (estimativa do cérebro, mesma escala para os dois) e volta o foco se o medido com ele cair abaixo disso.
 * Calibração (events.ndjson + accounts.json, 2026-12-11): Squirtle Nv 38 media 350–360 mil XP/h em Rhyhorn/Charmander
 * e Wartortle Nv 41 ~1 milhão (mult 1,5 → 2,25): o foco evoluído rende 2–3× um pokémon 10 níveis atrás, então 50% já é
 * "caiu demais"; abaixo disso o treino custa mais XP do treinador do que vale.
 */
export const TRAIN_MIN_RATIO = 0.5;
/** Sem conseguir pôr o treinado em campo por isso, desiste do treino (volta o foco). */
export const TRAIN_FIELD_TIMEOUT_MS = 5 * MIN;
/** Nocaute ou desmaio do treinado numa hunt: ele não treina nela por esse tempo (roadmap §1.4). */
export const TRAIN_BAN_MS = 12 * HOUR;

// ---------------------------------------------------------------- métricas por hunt (medidas de verdade)

interface HuntSample { ms: number; xp: number; gold: number }

/**
 * XP/h e gold/h por hunt, medidos enquanto a conta está nela. Gold só soma as subidas (compra não desconta do farm);
 * XP vem do total das métricas de batalha. Troca de hunt ou reconexão recomeça a base, sem somar o salto.
 */
export class HuntStats {
  private data = new Map<string, HuntSample>();
  private last: { slug: string; at: number; xp: number; gold: number | null } | null = null;

  sample(now: number, slug: string | null, xpTotal: number, gold: number | null): void {
    const l = this.last;
    if (slug && l && l.slug === slug && now > l.at && now - l.at < 5 * MIN && xpTotal >= l.xp) {
      const d = this.data.get(slug) ?? { ms: 0, xp: 0, gold: 0 };
      d.ms += now - l.at;
      d.xp += xpTotal - l.xp;
      if (gold !== null && l.gold !== null && gold > l.gold) d.gold += gold - l.gold;
      this.data.set(slug, d);
    }
    this.last = slug ? { slug, at: now, xp: xpTotal, gold } : null;
  }

  get(slug: string): { minutes: number; xpPerHour: number | null; goldPerHour: number | null } {
    const d = this.data.get(slug);
    if (!d || d.ms < MIN_SAMPLE_MS) return { minutes: Math.floor((d?.ms ?? 0) / MIN), xpPerHour: null, goldPerHour: null };
    return { minutes: Math.floor(d.ms / MIN), xpPerHour: Math.round((d.xp * HOUR) / d.ms), goldPerHour: Math.round((d.gold * HOUR) / d.ms) };
  }

  list(): { slug: string; minutes: number; xpPerHour: number | null; goldPerHour: number | null }[] {
    return [...this.data.keys()].map((slug) => ({ slug, ...this.get(slug) })).sort((a, b) => b.minutes - a.minutes);
  }
}

// ---------------------------------------------------------------- decisões puras

/**
 * Objetivo do próximo bloco. Alterna entre os objetivos viáveis para não ficar preso num só:
 * captura → gold (se faltar) → captura…; sem gold faltando, captura e XP se revezam. Um bloco dura `holdMinutes`.
 */
export function decideObjective(i: { canCapture: boolean; needGold: boolean; prev: ProgressionObjective | null }): ProgressionObjective {
  const viable: ProgressionObjective[] = [];
  if (i.canCapture) viable.push('capture');
  if (i.needGold) viable.push('gold');
  if (!i.needGold) viable.push('xp');
  return viable.find((o) => o !== i.prev) ?? viable[0];
}

/**
 * Hunt de farm de gold: entre as 3 liberadas de nível mais alto (ouro por abate sobe com o nível, REA goldForMobLevel),
 * fora das arriscadas, mede primeiro a que ainda não tem medida; depois fica com a de maior gold/h medido.
 */
export function pickGoldHunt(
  hunts: HuntEntry[], level: number, gph: (slug: string) => number | null, blocked: (slug: string) => boolean,
): string | null {
  const top = hunts.filter((h) => h.area !== 'outland' && h.level <= level && huntRequirement(h) <= level && !blocked(h.slug))
    .sort((a, b) => goldForMobLevel(b.level) - goldForMobLevel(a.level) || b.level - a.level).slice(0, 3);
  if (!top.length) return null;
  const unmeasured = top.find((h) => gph(h.slug) === null);
  if (unmeasured) return unmeasured.slug;
  return [...top].sort((a, b) => (gph(b.slug) ?? 0) - (gph(a.slug) ?? 0))[0].slug;
}

export interface PreyCard { index: number; dia: string; lista: number[]; pk: number | null; bonus: string | null }

/** Cartelas do Prey do dia (estado.automation.prey, shared/prey.mjs cartelaValida). */
export function preyCards(automation: unknown, dia: string): PreyCard[] {
  const a = isObj(automation) ? automation : {};
  const liberadas = Number(a.preyCartela2) > 0 ? 2 : 1;
  const p = isObj(a.prey) ? a.prey : null;
  if (!p || p.dia !== dia || !Array.isArray(p.cartelas)) return [];
  const out: PreyCard[] = [];
  for (let i = 0; i < liberadas; i++) {
    const c = p.cartelas[i];
    if (!isObj(c)) continue;
    const lista = Array.isArray(c.lista) ? c.lista.map((x) => fin(x)).filter((x): x is number => x !== null && x > 0) : [];
    const pk = fin(c.pk);
    out.push({ index: i, dia, lista, pk: pk !== null && lista.includes(pk) ? pk : null, bonus: typeof c.bonus === 'string' && c.bonus ? c.bonus : null });
  }
  return out;
}

/**
 * Prey Picker: o bônus (dano, defesa, captura, spawn) vale só na hunt da espécie escolhida.
 * Captura → espécie que falta na Pokédex; senão a espécie da hunt do plano/atual; senão a liberada de nível mais alto.
 */
export function pickPreySpecies(card: PreyCard, ctx: {
  huntOf: (pokeId: number) => HuntEntry | null; level: number; planned: string | null; current: string | null; missing: Set<number>;
}): number | null {
  if (!card.lista.length || card.pk !== null || !card.bonus) return null;
  if (card.bonus === 'captura') {
    const m = card.lista.find((id) => ctx.missing.has(id));
    if (m !== undefined) return m;
  }
  for (const slug of [ctx.planned, ctx.current]) {
    if (!slug) continue;
    const here = card.lista.find((id) => ctx.huntOf(id)?.slug === slug);
    if (here !== undefined) return here;
  }
  const unlocked = card.lista.map((id) => ({ id, h: ctx.huntOf(id) })).filter((x) => x.h && x.h.level <= ctx.level && huntRequirement(x.h) <= ctx.level)
    .sort((a, b) => b.h!.level - a.h!.level);
  return unlocked[0]?.id ?? card.lista[0];
}

/** Raridades de casa/bike, da pior para a melhor (shared/casas.mjs RARIDADES_CASA). */
export const RARITIES = ['comum', 'incomum', 'rara', 'mitica', 'lendaria'] as const;
const rarIdx = (r: unknown): number => RARITIES.indexOf(String(r) as (typeof RARITIES)[number]);

export type BikePlan =
  | { action: 'equip'; id: number; rar: string }
  | { action: 'wait'; until: number; id: number; rar: string }
  | { action: 'done'; rar: string }
  | { action: 'none' }
  | { action: 'unknown' };

/** Garagem: a melhor bike livre (não anunciada) equipada. Troca tem espera (trocaLiberaEm, 5 min). */
export function planBike(bicicleta: unknown, serverNow: number): BikePlan {
  if (!isObj(bicicleta)) return { action: 'unknown' };
  const lista = (Array.isArray(bicicleta.lista) ? bicicleta.lista : []).filter((b): b is Dict => isObj(b) && fin(b.id) !== null && !b.anunciada && rarIdx(b.rar) >= 0);
  if (!lista.length) return { action: 'none' };
  const best = [...lista].sort((a, b) => rarIdx(b.rar) - rarIdx(a.rar) || Number(a.id) - Number(b.id))[0];
  const equipped = fin(bicicleta.equipada);
  const eq = lista.find((b) => Number(b.id) === equipped);
  const eqRar = eq ? rarIdx(eq.rar) : rarIdx(bicicleta.equipadaRar);
  if (equipped !== null && eqRar >= rarIdx(best.rar)) return { action: 'done', rar: String(eq?.rar ?? bicicleta.equipadaRar) };
  const until = fin(bicicleta.trocaLiberaEm) ?? 0;
  if (until > serverNow) return { action: 'wait', until, id: Number(best.id), rar: String(best.rar) };
  return { action: 'equip', id: Number(best.id), rar: String(best.rar) };
}

export const XP_SHARE_HELD_ID = 70050;

const pokemonList = (estado: Dict): Dict[] => {
  const p = estado.pokemons;
  return (Array.isArray(p) ? p : isObj(p) ? Object.values(p) : []).filter(isObj);
};
const inTeam = (p: Dict): boolean => p.slot !== null && p.slot !== undefined && fin(p.slot) !== null;

/**
 * XP Share: preenche o primeiro posto vazio de uma casa em uso com o pokémon da equipe que não luta,
 * de menor nível (é quem mais ganha com a fatia extra). Nunca o ativo, nunca quem já está num posto
 * nem quem segura o XP Share de item (o jogo esconde esses na escolha).
 */
export function planXpShare(estado: Dict): { casaId: number; slot: number; pokemonId: number } | null {
  const casa = isObj(estado.casa) ? estado.casa : null;
  const casas = (Array.isArray(casa?.lista) ? casa!.lista : []).filter((c): c is Dict => isObj(c) && fin(c.id) !== null && !c.anunciada && c.emUso !== false && Array.isArray(c.postos));
  if (!casas.length) return null;
  const busy = new Set<number>();
  for (const c of casas) for (const id of c.postos as unknown[]) { const n = fin(id); if (n !== null) busy.add(n); }
  const active = fin(estado.activeId);
  const free = pokemonList(estado)
    .filter((p) => inTeam(p) && fin(p.id) !== null && Number(p.id) !== active && !busy.has(Number(p.id)) && Number(p.heldItemId) !== XP_SHARE_HELD_ID)
    .sort((a, b) => (fin(a.level) ?? 0) - (fin(b.level) ?? 0) || Number(a.id) - Number(b.id));
  if (!free.length) return null;
  for (const c of casas) {
    const slot = (c.postos as unknown[]).findIndex((x) => x === null || x === undefined);
    if (slot >= 0) return { casaId: Number(c.id), slot, pokemonId: Number(free[0].id) };
  }
  return null;
}

/** Linhas da Auto Coleção (shared/auto-colecao.mjs). Proteção mínima: lendário, shiny e potência 4+ (P4 e P5). */
export function autoColecaoFix(automation: unknown): Dict | null {
  if (!isObj(automation) || !isObj(automation.autoColecao)) return null; // sem regra salva, vale o padrão do jogo (já protege)
  const c = automation.autoColecao;
  const on = (l: unknown) => isObj(l) && l.on === true;
  const potMin = isObj(c.pot) ? fin(c.pot.min) : null;
  const potOk = on(c.pot) && potMin !== null && potMin <= 4;
  if (on(c.lendario) && on(c.shiny) && potOk) return null;
  return {
    ...c,
    lendario: { ...(isObj(c.lendario) ? c.lendario : {}), on: true },
    shiny: { ...(isObj(c.shiny) ? c.shiny : {}), on: true },
    pot: { on: true, min: potMin !== null && potMin <= 4 && potMin >= 2 ? potMin : 4 },
  };
}

/** Diferença mínima de nível para trocar um ativo que já luta (evita ficar trocando por 1 nível). */
export const ACTIVE_SWAP_MIN_LEVELS = 3;

/**
 * Quem deve estar em campo: o pokémon usável de maior nível da equipe. Sem ativo válido, ele entra
 * (o cliente faz o mesmo ao entrar, app.js l. 6413). Com ativo fraco, troca: ao vivo, uma captura nova
 * (Metapod Nv 10, que só tem Harden) ficou em campo com o Charmander Nv 21 parado e a conta fez 0 XP/h.
 */
/** hp 0 = desmaiado. Sem o campo hp, conta como vivo. */
export const isFainted = (p: Dict): boolean => fin(p.hp) === 0;

export function pickActive(estado: Dict): number | null {
  const team = pokemonList(estado).filter((p) => inTeam(p) && fin(p.id) !== null).sort((a, b) => Number(a.slot) - Number(b.slot));
  if (!team.length) return null;
  // Só quem o jogo deixa lutar (podeUsarPokemon) e está de pé: desmaiado o jogo recusa e já pôs o suplente.
  const lv = fin(estado.level) ?? 0;
  const usable = team.filter((p) => podeUsarPokemon(lv, p) && !fainted(p));
  if (!usable.length) return null;
  const level = (p: Dict) => fin(p.level) ?? 0;
  const best = usable.reduce((a, b) => (level(b) > level(a) ? b : a));
  const activeId = fin(estado.activeId);
  const active = activeId === null ? undefined : usable.find((p) => Number(p.id) === activeId);
  if (!active) return Number(best.id);
  if (Number(best.id) === activeId || level(best) < level(active) + ACTIVE_SWAP_MIN_LEVELS) return null;
  return Number(best.id);
}

/** Recursos que destravam por nível (wiki + REA). */
export const LEVEL_FEATURES: { level: number; what: string }[] = [
  { level: 10, what: 'o Passe de Batalha' },
  { level: 100, what: 'o Showdown' },
  { level: 150, what: 'Outland, Boss e Ginásio' },
  { level: 200, what: 'Johto' },
  { level: 500, what: 'Hoenn' },
  { level: 1000, what: 'Sinnoh' },
  { level: 5000, what: 'Unova' },
  { level: 10000, what: 'Kalos' },
  { level: 25000, what: 'Alola' },
  { level: 40000, what: 'Galar' },
  { level: 75000, what: 'Paldea' },
];

/** "Subir ao nível N para liberar X": o marco mais próximo entre hunts novas e recursos. */
export function nextGoal(level: number, hunts: HuntEntry[]): { level: number; text: string } | null {
  const nextHunt = hunts.filter((h) => h.area !== 'outland' && huntRequirement(h) > level).reduce<number | null>((m, h) => (m === null || huntRequirement(h) < m ? huntRequirement(h) : m), null);
  const feat = LEVEL_FEATURES.find((f) => f.level > level) ?? null;
  const target = [nextHunt, feat?.level ?? null].filter((x): x is number => x !== null).sort((a, b) => a - b)[0];
  if (target === undefined) return null;
  const parts: string[] = [];
  if (feat && feat.level === target) parts.push(feat.what);
  if (nextHunt === target) {
    const n = hunts.filter((h) => h.area !== 'outland' && huntRequirement(h) === target).length;
    parts.push(n === 1 ? '1 hunt nova' : `${n} hunts novas`);
  }
  return { level: target, text: `Subir ao nível ${target} para liberar ${parts.join(' e ')}` };
}

// ---------------------------------------------------------------- runner

export interface ProgressionDeps {
  now(): number;
  serverNow(): number;
  estado(): Dict;
  catalogs(): { captura?: unknown; hunts?: unknown; catalogoBolas?: unknown; outlandTiers?: unknown; pedrasEvolucao?: unknown };
  level(): number;
  huntSlug(): string | null;
  /** XP total das métricas de batalha (zera ao reconectar). */
  xpTotal(): number;
  /** Modo Autopilot completo e conta online em Modo Leve. */
  active(): boolean;
  config(): ProgressionConfig;
  /** API da Economia; null = recuo local (bola do estoque, pedido só registrado). */
  economy(): ProgressionEconomy | null;
  /** Hunt em quarentena anti-wipe do Autopilot. */
  quarantined(slug: string): boolean;
  /** Time caindo no Centro com frequência: o farm de gold usa hunts mais fáceis. */
  struggling?(): boolean;
  /** Cérebro de hunt da conta (XP/h e risco por hunt para o ativo); ausente = regras antigas por nível. */
  brain?(): HuntBrain | null;
  /** Catálogo de espécies (tipos, stats, evolução). */
  species?(pokeId: number, name?: string): SpeciesInfo | null;
  /** Degrau de captura da espécie (20/40/100); null = desconhecido. */
  captureCap?(pokeId: number): number | null;
  /** Trava de combate da hunt em ms (centroLivreEm − agora, regra do cliente); 0 = brecha. Ausente = sempre brecha. */
  combatLockMs?(): number;
  send(msg: Dict): SendResult;
  blockReason(): string | null;
  noteSuccess(): void;
  milestones(): { at: number; text: string }[];
  addMilestone(text: string): void;
  log(kind: DecisionLog['kind'], message: string): void;
  random?(): number;
}

interface Action {
  part: BuildPartId; msg: Dict; what: string; confirmed(): boolean; reply?(m: Dict): boolean; onConfirmed?(): void;
  /** Falha com motivo que não é recusa de regra (ex.: o pokémon desmaiou antes de entrar): não conta tentativa. */
  excuse?(): string | null;
  /** Chamado quando as tentativas acabam (MAX_ATTEMPTS recusas). */
  onGiveUp?(): void;
  /** Contexto do envio para o log de falha. */
  note?: string;
}
type PartEval = { state: 'done' | 'waiting' | 'blocked' | 'off' | 'manual' | 'pending'; message: string; period: string; act?: Action };

const BUILD_LABEL: Record<BuildPartId, string> = {
  team: 'Equipe ativa', autoColecao: 'Auto Coleção (P4, P5, shiny)', prey: 'Prey Picker', bike: 'Garagem (bike)', xpShare: 'XP Share',
  evolve: 'Evoluir com pedra', endgame: 'Outland, Boss e Ginásio',
};
const AUTO_PARTS: BuildPartId[] = ['team', 'autoColecao', 'prey', 'bike', 'xpShare'];
/** Partes que o build percorre (evolve só age com "Evoluir sozinho" ligado). */
const ACT_PARTS: BuildPartId[] = [...AUTO_PARTS, 'evolve'];

interface Training {
  id: number; name: string; slug: string; startedAt: number; until: number;
  /** XP/h de referência: o medido com o foco na hunt (numa hunt nova durante o treino, a estimativa do cérebro para ele). */
  baseline: number;
  /** Medição com o treinado em campo. */
  fieldSince: number | null; fieldMs: number; xp: number; lastAt: number | null; lastXp: number | null;
  why: string;
}

export class ProgressionRunner {
  readonly stats = new HuntStats();
  readonly corpses = new CorpseTracker();
  private objective: ProgressionObjective = 'idle';
  private objectiveUntil = 0;
  private target: CaptureTarget | null = null;
  private arrivedAt: number | null = null;
  private arm: { original: number[]; ball: number; confirmed: boolean; leaving: boolean; restoreAt: number } | null = null;
  private manualBall = false;
  private lastArmAt = 0;
  private lastThrowAt = 0;
  private throwCooldownUntil = 0;
  private observedBodies = 0;
  private observedThrows = 0;
  private throws = new Map<number, number>();
  private skip = new Map<number, number>();
  private wipes = new Map<string, number>();
  private requested = new Map<string, number>();
  private pending: { act: Action; sentAt: number; period: string } | null = null;
  private nextAt = 0;
  private attempts = new Map<string, { period: string; n: number; retryAt: number; last: string }>();
  private lastLevel: number | null = null;
  private now_ = '';
  private blockers: string[] = [];

  private teamState: { roster: string; locked: boolean; hp: Map<number, number> } | null = null;
  /** Desde quando a troca do ativo espera uma brecha de combate (null = não está esperando). */
  private teamWaitSince: number | null = null;
  private teamFaintNoteAt = -Infinity;
  /** Pokémon cuja evolução o jogo recusou MAX_ATTEMPTS vezes → até quando esperar. */
  private evoSkip = new Map<number, number>();
  private training: Training | null = null;
  private trainRestUntil = 0;
  /** `${pokemonId}:${slug}` → até quando o treinado não treina nessa hunt (nocaute/desmaio). */
  private trainBan = new Map<string, number>();
  private trainNote = '';

  constructor(private deps: ProgressionDeps) {}

  private rnd(): number { return this.deps.random?.() ?? Math.random(); }

  /** Conexão nova: esquece o que estava pendente e a cena. */
  reset(): void {
    this.pending = null;
    this.nextAt = 0;
    this.arrivedAt = null;
    this.lastArmAt = 0;
    this.teamWaitSince = null;
    this.throws.clear();
    this.corpses.reset();
    if (this.training) { this.training.lastAt = null; this.training.lastXp = null; }
  }

  // ---------------------------------------------------------------- leituras
  private huntCache: { raw: unknown; list: HuntEntry[] } | null = null;
  private ballCache: { raw: unknown; list: BallInfo[] } | null = null;
  /** Catálogo do welcome (~1000 hunts): reprocessa só quando chega um welcome novo. */
  private hunts(): HuntEntry[] {
    const raw = this.deps.catalogs().hunts;
    if (!this.huntCache || this.huntCache.raw !== raw) this.huntCache = { raw, list: parseHuntCatalog(raw) };
    return this.huntCache.list;
  }
  private balls(): BallInfo[] {
    const raw = this.deps.catalogs().catalogoBolas;
    if (!this.ballCache || this.ballCache.raw !== raw) this.ballCache = { raw, list: parseBalls(raw) };
    return this.ballCache.list;
  }
  private gold(): number | null { return fin(this.deps.estado().gold); }

  private risky(now: number): Set<string> {
    const out = new Set<string>();
    for (const [slug, at] of this.wipes) if (now - at < RISK_WINDOW_MS) out.add(slug);
    return out;
  }

  private skipped(now: number): Set<number> {
    const out = new Set<number>();
    for (const [id, until] of this.skip) if (until > now) out.add(id);
    return out;
  }

  /** Espécies do Prey com bônus de captura hoje: entram primeiro na fila. */
  private preyCapture(): Set<number> {
    const e = this.deps.estado();
    const dia = chaveDoDiaSazonal(this.deps.serverNow());
    return new Set(preyCards(e.automation, dia).filter((c) => c.bonus === 'captura' && c.pk !== null).map((c) => c.pk!));
  }

  targets(now = this.deps.now(), explain = false): CaptureTarget[] {
    const e = this.deps.estado();
    if (!pokedexKnown(e)) return [];
    const risky = this.risky(now);
    for (const h of this.hunts()) if (this.deps.quarantined(h.slug)) risky.add(h.slug);
    const prefer = this.preyCapture();
    const list = missingTargets(readPokedex(e), this.hunts(), this.deps.level(), { skip: this.skipped(now), risky, prefer });
    const ceiling = this.deps.brain?.()?.ceiling ?? Infinity;
    const deferred = list.find(t => t.huntLevel > ceiling);
    if (explain && deferred) this.blockers.push(`Captura de ${deferred.name} adiada: ${deferred.huntName} (Nv ${deferred.huntLevel}) supera o teto de segurança Nv ${ceiling}.`);
    return this.rankTargets(list.filter(t => t.huntLevel <= ceiling), prefer);
  }

  private skippedInviable = '';
  /**
   * Com o cérebro: tira os alvos em hunt onde o ativo não mata (sem corpo, sem captura; era o que prendia a conta
   * numa hunt de tipo errado) e ordena pela chance de sair na janela × XP/h da hunt; o Prey de captura continua na frente.
   */
  private rankTargets(list: CaptureTarget[], prefer: Set<number>): CaptureTarget[] {
    const brain = this.deps.brain?.() ?? null;
    if (!brain || !brain.ready() || !list.length) return list;
    const ranked = brain.rank();
    const hunts = new Map(this.hunts().map(h => [h.slug, h]));
    const estimates = new Map(ranked.map(r => [r.slug, r]));
    const catalogs = this.deps.catalogs();
    const shop = parseShop(catalogs);
    const rules = parseCaptureRules(catalogs.captura);
    const windowMinutes = this.deps.config().captureMinutes;
    const by = new Map(list.map(t => {
      const r = estimates.get(t.slug);
      const corpsesPerHour = speciesRate(hunts.get(t.slug)?.species ?? [], t.pokeId, r?.killsPerHour ?? 0);
      const ball = previewCapture(shop, this.deps.estado(), {
        value: 'high', inHunt: true, tetoCaptura: this.deps.captureCap?.(t.pokeId), windowMinutes, corpsesPerHour,
      }, rules);
      this.speciesCorpses.set(t.pokeId, corpsesPerHour);
      const score = r && ball?.windowChance != null ? ball.windowChance * Math.max(1, r.value) : null;
      return [t.pokeId, { viable: r?.viable, score }];
    }));
    const out = list.filter((t) => by.get(t.pokeId)?.viable !== false);
    const dropped = list.filter((t) => by.get(t.pokeId)?.viable === false);
    const key = dropped.map((t) => t.pokeId).join(',');
    if (key && key !== this.skippedInviable) {
      this.deps.log('info', `Captura: fora da fila por ora ${dropped.slice(0, 4).map((t) => `${t.name} (${t.huntName}, Nv ${t.huntLevel})`).join(', ')}${dropped.length > 4 ? ` e mais ${dropped.length - 4}` : ''}: ${brain.activeLabel() ?? 'o ativo'} não aguenta ou não causa dano lá.`);
    }
    this.skippedInviable = key;
    return out.sort((a, b) => Number(prefer.has(b.pokeId)) - Number(prefer.has(a.pokeId))
      || (by.get(b.pokeId)?.score ?? 0) - (by.get(a.pokeId)?.score ?? 0) || b.huntLevel - a.huntLevel);
  }

  /** Corpos/h estimados da espécie na hunt do alvo (fatia da espécie nos abates da rota); null = desconhecido. */
  private speciesCorpses = new Map<number, number | null>();

  private ballFor(t: CaptureTarget): number | null {
    const eco = this.deps.economy();
    if (eco) {
      const target: Parameters<ProgressionEconomy['ballFor']>[0] & { corpsesPerHour?: number | null } = {
        pokeId: t.pokeId, name: t.name, huntLevel: t.huntLevel, minutes: this.deps.config().captureMinutes, value: 'high',
        corpsesPerHour: this.speciesCorpses.get(t.pokeId) ?? null,
      };
      return eco.ballFor(target);
    }
    return fallbackBall(this.deps.estado(), this.balls(), t, this.deps.level());
  }

  /**
   * Bola com estoque para o alvo. A Economia pode indicar uma bola que ainda vai comprar: sem estoque, vira pedido
   * e a captura espera (armar o Lançar até Capturar com bola zerada só faria ele desligar sozinho).
   */
  private usableBall(t: CaptureTarget, now: number): { ball: number | null; why: string | null } {
    const ball = this.ballFor(t);
    if (ball === null) {
      this.request({ kind: 'balls', reason: `pokébolas para capturar ${t.name}` }, now);
      return { ball: null, why: `Sem pokébola para capturar ${t.name}: pedi à Economia.` };
    }
    if (ballStock(this.deps.estado(), ball) > 0) return { ball, why: null };
    const name = this.balls().find((b) => b.id === ball)?.name ?? `bola ${ball}`;
    this.request({ kind: 'balls', ballId: ball, reason: `${name} para capturar ${t.name}` }, now);
    return { ball: null, why: `Sem ${name} no estoque: aguardando a Economia comprar.` };
  }

  private request(req: ProgressionPurchaseRequest, now: number): void {
    const key = `${req.kind}:${req.ballId ?? ''}:${req.reason}`;
    if (now - (this.requested.get(key) ?? -Infinity) < REQUEST_EVERY_MS) return;
    this.requested.set(key, now);
    const eco = this.deps.economy();
    if (eco) eco.request(req);
    this.deps.log('info', `Pedido à Economia: ${req.reason}${eco ? '' : ' (Economia ainda não conectada: fica registrado)'}`);
  }

  /** Objetivo e alvo agora (para o cérebro de resgate de bônus das lives). */
  objectiveNow(): { objective: ProgressionObjective; target: string | null } {
    return this.deps.active() ? { objective: this.objective, target: this.target?.name ?? null } : { objective: 'idle', target: null };
  }

  /** Hunt que a rota deve seguir agora (captura ou gold). null = o Autopilot decide pelo XP/h (benchmark / Outland). */
  route(): { slug: string; reason: string } | null {
    if (!this.deps.active() || !this.deps.config().routes) return null;
    if (this.objective === 'capture' && this.target && this.target.huntLevel <= (this.deps.brain?.()?.ceiling ?? Infinity)) return { slug: this.target.slug, reason: `capturar ${this.target.name}` };
    if (this.objective === 'gold') {
      const now = this.deps.now();
      const risky = this.risky(now);
      const easy = this.deps.struggling?.() === true;
      // Com o cérebro: até o teto de nível dele (desce quando o time cai) e só onde o ativo rende; sem ele, 60% do nível.
      const brain = this.deps.brain?.() ?? null;
      const smart = !!brain && brain.ready();
      const viable = smart ? new Set(brain!.rank().filter((r) => r.viable && r.risk !== 'high').map((r) => r.slug)) : null;
      const level = smart ? Math.min(this.deps.level(), brain!.ceiling ?? Infinity) : easy ? easierLevel(this.deps.level()) : this.deps.level();
      const slug = pickGoldHunt(this.hunts(), level, (s) => this.stats.get(s).goldPerHour, (s) => risky.has(s) || this.deps.quarantined(s) || (viable !== null && !viable.has(s)));
      return slug ? { slug, reason: easy ? 'farm de gold numa hunt mais fácil (time caindo no Centro)' : 'farm de gold' } : null;
    }
    return null;
  }

  // ---------------------------------------------------------------- ciclo
  tick(purchaseGoal = false, strategicRoute = false): void {
    const now = this.deps.now();
    const e = this.deps.estado();
    this.stats.sample(now, this.deps.huntSlug(), this.deps.xpTotal(), this.gold());
    this.trackLevel(e);
    this.observeTeam(e);
    const active = this.deps.active();
    if (!active) {
      this.disarm('Autopilot completo desligado');
      this.manualBall = false;
      this.objective = 'idle';
      this.target = null;
      this.now_ = '';
      this.blockers = [];
      this.training = null;
      return;
    }
    if (this.arm?.leaving) this.disarm('fim da captura');
    else this.observeArm();
    this.blockers = [];
    if (this.pending) {
      if (this.pending.act.confirmed()) this.finish(true, 'confirmado pelo estado do jogo');
      else if (now - this.pending.sentAt > CONFIRM_TIMEOUT_MS) this.finish(false, 'o jogo não confirmou');
    }
    if (purchaseGoal) {
      this.leaveObjective();
      this.objective = 'gold';
      this.objectiveUntil = 0;
      this.now_ = 'Juntando Gold para a meta de compra.';
      return;
    }
    if (strategicRoute) {
      this.leaveObjective();
      this.objective = 'idle';
      this.objectiveUntil = 0;
      this.now_ = 'Rota definida pelo plano de RMT.';
      this.training = null;
      this.build(now);
      return;
    }
    this.plan(now);
    this.capture(now);
    this.train(now);
    this.build(now);
  }

  private trackLevel(e: Dict): void {
    const lv = this.deps.level();
    if (!lv || Object.keys(e).length <= 2) return;
    if (this.lastLevel !== null && lv > this.lastLevel) {
      this.deps.addMilestone(`Subiu para o nível ${lv}`);
      for (const f of LEVEL_FEATURES) if (f.level > this.lastLevel && f.level <= lv) this.deps.addMilestone(`Liberou ${f.what} (nível ${f.level})`);
      const n = this.hunts().filter((h) => h.area !== 'outland' && huntRequirement(h) > this.lastLevel! && huntRequirement(h) <= lv).length;
      if (n) this.deps.addMilestone(`${n === 1 ? 'Liberou 1 hunt nova' : `Liberou ${n} hunts novas`} no nível ${lv}`);
    }
    this.lastLevel = lv;
  }

  private plan(now: number): void {
    const cfg = this.deps.config();
    const e = this.deps.estado();
    if (Object.keys(e).length <= 2) { this.now_ = 'Aguardando o estado do jogo.'; return; }
    const targets = cfg.capture ? this.targets(now, true) : [];
    // Alvo atual ainda vale? (capturado, pulado ou hunt ficou arriscada → sai já).
    if (this.target && !targets.some((t) => t.pokeId === this.target!.pokeId && t.slug === this.target!.slug)) {
      if (captured(readPokedex(e), this.target.pokeId)) this.markCaught(this.target, 'Pokédex do estado');
      else this.dropTarget();
    }
    const gold = this.gold();
    const needGold = gold !== null && gold < cfg.goldTarget;
    const first = targets[0] ? this.usableBall(this.target ?? targets[0], now) : null;
    if (first?.why) this.blockers.push(first.why);
    const canCapture = targets.length > 0 && first?.ball != null;
    const expired = now >= this.objectiveUntil;
    const captureDone = this.objective === 'capture' && !canCapture;
    if (expired || captureDone || this.objective === 'idle') {
      const next = decideObjective({ canCapture, needGold, prev: this.objective === 'idle' ? null : this.objective });
      if (next !== this.objective) {
        this.leaveObjective();
        this.objective = next;
        this.deps.log('info', `Plano: ${OBJ_LABEL[next]} pelos próximos ${cfg.holdMinutes} min`);
      }
      this.objectiveUntil = now + cfg.holdMinutes * MIN;
    }
    if (this.objective === 'capture' && !this.target && canCapture) {
      this.target = targets[0];
      this.observedBodies = this.observedThrows = 0;
    }
  }

  private leaveObjective(): void {
    if (this.objective === 'capture') this.dropTarget();
  }

  private dropTarget(): void {
    this.target = null;
    this.arrivedAt = null;
    this.throws.clear();
    this.disarm('fim do alvo de captura');
  }

  private observeArm(): void {
    const arm = this.arm;
    const a = this.deps.estado().automation;
    if (!arm || !isObj(a) || !Array.isArray(a.ballIds)) return;
    const same = a.ballIds.length === 1 && Number(a.ballIds[0]) === arm.ball;
    if (arm.leaving && a.autoBallAteCapturar === false && JSON.stringify(a.ballIds) === JSON.stringify(arm.original)) {
      this.arm = null;
      return;
    }
    if (a.autoBallSemParar === true || (!same && (arm.confirmed || a.autoBallAteCapturar === true))) {
      // A manual change to the selected balls also changes who controls the mode.
      this.arm = null;
      this.manualBall = true;
    } else if (same && a.autoBallAteCapturar === true) arm.confirmed = true;
  }

  private disarm(why: string): void {
    this.observeArm();
    const arm = this.arm;
    if (!arm) return;
    arm.leaving = true;
    const a = this.deps.estado().automation;
    const now = this.deps.now();
    if (!arm.confirmed) {
      if (now - this.lastArmAt > CONFIRM_TIMEOUT_MS) this.arm = null;
      return;
    }
    if (!isObj(a) || !Array.isArray(a.ballIds)) return;
    if (a.autoBallAteCapturar === false && JSON.stringify(a.ballIds) === JSON.stringify(arm.original)) {
      this.arm = null;
      return;
    }
    if (now < arm.restoreAt || this.deps.blockReason()) return;
    const patch = { autoBallAteCapturar: false, ballIds: arm.original };
    if (this.deps.send(pacoteAutoSet(a, patch)).ok) {
      arm.restoreAt = now + ARM_RETRY_MS;
      this.deps.log('auto', `auto.set: restaurando bolas (${why})`);
    }
  }

  private markCaught(t: CaptureTarget, how: string): void {
    const e = this.deps.estado();
    const prog = dexProgress(readPokedex(e), this.hunts());
    this.deps.addMilestone(`Capturou ${t.name} na hunt ${t.huntName} (Pokédex ${Math.max(prog.caught, 1)}/${prog.total})`);
    const inferred = how.includes('Pokédex') && vipActive(e, this.deps.serverNow()) ? ', sucesso VIP inferido' : '';
    this.deps.log('auto', `Captura confirmada: ${t.name} (${how}${inferred}). Observados: ${this.observedBodies} corpos, ${this.observedThrows} arremessos identificados.`);
    this.skip.set(t.pokeId, this.deps.now() + 10 * MIN); // até a Pokédex chegar no estado
    this.disarm('captura confirmada');
    this.target = null;
    this.arrivedAt = null;
    this.throws.clear();
  }

  private capture(now: number): void {
    const t = this.target;
    if (this.objective !== 'capture' || !t) return;
    const cfg = this.deps.config();
    const e = this.deps.estado();
    if (captured(readPokedex(e), t.pokeId)) { this.markCaught(t, 'Pokédex do estado'); return; }
    if (this.deps.huntSlug() !== t.slug) {
      this.arrivedAt = null;
      this.now_ = cfg.routes ? `Indo para ${t.huntName} capturar ${t.name}.` : `Rotas desligadas: vá para ${t.huntName} para capturar ${t.name}.`;
      return;
    }
    this.arrivedAt ??= now;
    if (now - this.arrivedAt > cfg.captureMinutes * MIN) {
      this.skip.set(t.pokeId, now + SKIP_MS);
      this.deps.log('warn', `Captura de ${t.name}: ${cfg.captureMinutes} min sem capturar; pulo para a próxima e volto em ${SKIP_MS / HOUR} h`);
      this.dropTarget();
      return;
    }
    const { ball, why } = this.usableBall(t, now);
    if (ball === null) {
      if (why && !this.blockers.includes(why)) this.blockers.push(why);
      this.now_ = `Em ${t.huntName}, sem bola para capturar ${t.name}.`;
      return;
    }
    const vip = vipActive(e, this.deps.serverNow());
    if (vip === null) { this.now_ = 'Aguardando o estado da loja (VIP).'; return; }
    if (vip) {
      const a = isObj(e.automation) ? e.automation : null;
      if (!a) { this.now_ = 'Aguardando as automações da conta.'; return; }
      const ids = Array.isArray(a.ballIds) ? a.ballIds.map(Number) : [];
      const armed = a.autoBallAteCapturar === true && ids.includes(ball);
      if (armed) {
        this.now_ = `Capturando ${t.name} com Lançar até Capturar (${this.balls().find((b) => b.id === ball)?.name ?? `bola ${ball}`}, ${ballStock(e, ball)} no estoque).`;
        return;
      }
      if (this.arm?.leaving || this.manualBall || a.autoBallAteCapturar === true || a.autoBallSemParar === true || this.arm?.confirmed) {
        this.now_ = 'Mantendo a configuração de bolas do jogo.';
        return;
      }
      if (now - this.lastArmAt < ARM_RETRY_MS) return;
      if (this.deps.blockReason()) { this.now_ = `${this.deps.blockReason()}.`; return; }
      this.lastArmAt = now;
      if (this.deps.send(pacoteAutoSet(a, { autoBallAteCapturar: true, autoBallSemParar: false, ballIds: [ball] })).ok) {
        this.arm = { original: ids, ball, confirmed: false, leaving: false, restoreAt: 0 };
        this.deps.log('auto', `auto.set: Lançar até Capturar ligado para ${t.name} (bola ${ball})`);
        this.now_ = `Ligando Lançar até Capturar para ${t.name}.`;
      }
      return;
    }
    // Sem VIP (VIP vencido): arremesso manual nos corpos da espécie, um por vez.
    this.now_ = `VIP vencido: arremessando bola à mão nos corpos de ${t.name}.`;
    if (now < this.throwCooldownUntil || now - this.lastThrowAt < THROW_GAP_MS || this.deps.blockReason()) return;
    const corpse = this.corpses.corpses(this.deps.serverNow()).find((c) => sameSpecies(c.name, t.name) && (this.throws.get(c.slot) ?? 0) < THROWS_PER_CORPSE);
    if (!corpse) return;
    if (this.deps.send({ t: 'ball.throw', ballId: ball, slot: corpse.slot }).ok) {
      this.lastThrowAt = now;
      this.throws.set(corpse.slot, (this.throws.get(corpse.slot) ?? 0) + 1);
    }
  }

  // ---------------------------------------------------------------- build
  private evalPart(part: BuildPartId, now: number, acting = false): PartEval {
    const cfg = this.deps.config();
    const e = this.deps.estado();
    const st = this.deps.serverNow();
    const day = chaveDoDiaSazonal(st);
    const period = `${part}:${day}`;
    const loaded = Object.keys(e).length > 2;
    if (part === 'evolve') return this.evalEvolve(e, cfg, period, now);
    if (part === 'endgame') {
      const lv = this.deps.level();
      if (lv < 150) return { state: 'blocked', period, message: `Libera no nível 150 (faltam ${150 - lv}).` };
      const tier = pickOutlandTier(lv, this.deps.catalogs().outlandTiers, null);
      return { state: 'manual', period, message: `${tier ? `Outland tier ${tier} liberada: o objetivo drops usa a maior tier liberada; XP e ouro seguem nas hunts comuns e a Outland não gera shiny. ` : ''}Boss gasta Boss Token e Ginásio pede montar o time: ficam com você.` };
    }
    const toggle: Record<string, keyof ProgressionConfig> = { team: 'team', autoColecao: 'autoColecao', prey: 'prey', bike: 'bike', xpShare: 'xpShare' };
    if (!cfg[toggle[part]]) return { state: 'off', period, message: 'Desligado.' };
    if (!loaded) return { state: 'waiting', period, message: 'Aguardando o estado do jogo.' };
    switch (part) {
      case 'team':
        return this.evalTeam(e, cfg, period, now, acting);
      case 'autoColecao': {
        const regra = autoColecaoFix(e.automation);
        if (!regra) return { state: 'done', period, message: isObj(e.automation) ? 'Protege lendário, shiny e potência 4+ antes do Depot.' : 'Aguardando as automações da conta.' };
        return {
          state: 'pending', period, message: 'A regra deixa P4/P5, shiny ou lendário irem ao Depot: corrigir.',
          act: {
            part, msg: { t: 'shop.autoColecao', regra }, what: 'proteger P4, P5, shiny e lendário na Auto Coleção',
            confirmed: () => autoColecaoFix(this.deps.estado().automation) === null,
            onConfirmed: () => this.deps.addMilestone('Auto Coleção protegendo P4, P5, shiny e lendário'),
          },
        };
      }
      case 'prey': {
        const cards = preyCards(e.automation, day);
        if (!cards.length) return { state: 'waiting', period, message: 'Cartela do dia ainda não roletada (a rotina do Prey roleta a grátis).' };
        const open = cards.filter((c) => c.pk === null && c.bonus && c.lista.length);
        if (!open.length) return { state: cards.some((c) => c.pk !== null) ? 'done' : 'waiting', period: `prey:${day}`, message: cards.some((c) => c.pk !== null) ? 'Pokémon do Prey escolhido.' : 'Cartela sem resultado ainda.' };
        const hunts = this.hunts();
        const byPoke = new Map<number, HuntEntry>();
        for (const h of hunts) for (const s of h.species) { const cur = byPoke.get(s.pokeId); if (!cur || h.level < cur.level) byPoke.set(s.pokeId, h); }
        const missing = new Set(this.targets(now).map((t) => t.pokeId));
        const card = open[0];
        const pk = pickPreySpecies(card, { huntOf: (id) => byPoke.get(id) ?? null, level: this.deps.level(), planned: this.route()?.slug ?? null, current: this.deps.huntSlug(), missing });
        if (pk === null) return { state: 'waiting', period, message: 'Nada para escolher.' };
        const h = byPoke.get(pk);
        const name = h?.species.find((s) => s.pokeId === pk)?.name ?? `#${pk}`;
        return {
          state: 'pending', period: `prey:${day}:${card.index}`, message: `Escolher ${name} na cartela ${card.index + 1} (bônus de ${card.bonus}).`,
          act: {
            part, msg: { t: 'prey.escolher', cartela: card.index, dia: card.dia, pk }, what: `escolher ${name} no Prey (cartela ${card.index + 1}, bônus de ${card.bonus})`,
            confirmed: () => preyCards(this.deps.estado().automation, card.dia).find((c) => c.index === card.index)?.pk === pk,
            reply: (m) => m.t === 'batalha' && Array.isArray(m.ev) && (m.ev as unknown[]).some((x) => isObj(x) && x.k === 'preyEscolheu' && Number(x.cartela) === card.index),
          },
        };
      }
      case 'bike': {
        const p = planBike(e.bicicleta, st);
        if (p.action === 'unknown') return { state: 'waiting', period, message: 'O jogo ainda não mandou a garagem.' };
        if (p.action === 'none') {
          // Bike sai da Garagem (fabricada com fragmentos), não da loja: a Economia não tem como atender o pedido.
          return { state: 'blocked', period, message: 'Sem bicicleta: fabrique uma na Garagem (com fragmentos). O app equipa a melhor sozinho depois.' };
        }
        if (p.action === 'done') return { state: 'done', period, message: `Bike ${p.rar} equipada (a melhor que você tem).` };
        if (p.action === 'wait') return { state: 'waiting', period, message: `Troca para a bike ${p.rar} libera em ${Math.ceil((p.until - st) / 1000)} s.` };
        const id = p.id;
        return {
          state: 'pending', period, message: `Equipar a bike ${p.rar}.`,
          act: {
            part, msg: { t: 'bicicleta.equipar', bicicletaId: id }, what: `equipar a bike ${p.rar}`,
            confirmed: () => { const b = this.deps.estado().bicicleta; return isObj(b) && fin(b.equipada) === id; },
            onConfirmed: () => this.deps.addMilestone(`Equipou a bike ${p.rar}`),
          },
        };
      }
      case 'xpShare': {
        const casa = isObj(e.casa) ? e.casa : null;
        if (!casa || !Array.isArray(casa.lista) || !casa.lista.length) return { state: 'blocked', period, message: 'Sem casa: os postos de XP Share vêm da Casa.' };
        const p = planXpShare(e);
        if (!p) return { state: 'done', period, message: 'Postos de XP Share cheios (ou sem pokémon livre na equipe).' };
        const pk = pokemonList(e).find((x) => Number(x.id) === p.pokemonId);
        const name = typeof pk?.nome === 'string' ? pk.nome : `#${p.pokemonId}`;
        return {
          state: 'pending', period, message: `Registrar ${name} no posto ${p.slot + 1}.`,
          act: {
            part, msg: { t: 'xpshare.escolher', casaId: p.casaId, slot: p.slot, pokemonId: p.pokemonId }, what: `registrar ${name} no XP Share (posto ${p.slot + 1})`,
            confirmed: () => {
              const c = isObj(this.deps.estado().casa) ? (this.deps.estado().casa as Dict) : null;
              const it = (Array.isArray(c?.lista) ? c!.lista : []).find((x) => isObj(x) && Number(x.id) === p.casaId) as Dict | undefined;
              return !!it && Array.isArray(it.postos) && Number(it.postos[p.slot]) === p.pokemonId;
            },
            onConfirmed: () => this.deps.addMilestone(`XP Share: ${name} no posto ${p.slot + 1}`),
          },
        };
      }
      default:
        return { state: 'manual', period, message: '' };
    }
  }

  private observeTeam(e: Dict): void {
    const team = pokemonList(e).filter(inTeam);
    if (!team.length) return;
    const roster = JSON.stringify([e.activeId, team.map(pk => [pk.id, pk.slot]).sort()]);
    const locked = e.noCentro !== true && (this.deps.combatLockMs?.() ?? 0) > 0;
    const hp = new Map(team.map(pk => [Number(pk.id), Number(pk.hp)]));
    const prev = this.teamState;
    this.teamState = { roster, locked, hp };
    if (!prev) return;
    for (const [key, attempt] of this.attempts) {
      if (!key.startsWith('team:') || attempt.n < MAX_ATTEMPTS) continue;
      const id = Number(key.slice(5));
      if (prev.roster !== roster || (prev.locked && !locked) || (hp.get(id) ?? 0) > (prev.hp.get(id) ?? Infinity)) {
        this.attempts.delete(key);
      }
    }
  }

  private evalTeam(e: Dict, cfg: ProgressionConfig, period: string, now: number, acting: boolean): PartEval {
    const activeId = fin(e.activeId);
    const focus = cfg.starterFirst ? plannedActive(e, true) : null;
    const starter = focus?.starter === true ? focus : null;
    const tr = this.training;
    const id = tr ? (tr.id === activeId ? null : tr.id)
      : starter ? (Number(starter.id) === activeId ? null : Number(starter.id)) : pickActive(e);
    if (id === null) {
      const msg = tr ? `Treino do time: ${tr.name} em campo até ${hhmm(tr.until)} (${tr.why}); depois volta o foco.`
        : starter ? 'O inicial está em campo (inicial primeiro: ele sobe antes do resto).' : 'O mais forte da equipe está em campo.';
      return { state: 'done', period, message: activeId !== null ? msg : 'Sem pokémon na equipe.' };
    }
    const pk = pokemonList(e).find((p) => Number(p.id) === id)!;
    const who = labelOf(pk);
    const lv = this.deps.level();
    const teamPeriod = `team:${id}`;
    if (!podeUsarPokemon(lv, pk)) {
      return { state: 'blocked', period: teamPeriod, message: `${who} passa do nível do treinador + 5: o jogo só deixa ele lutar com o treinador no Nv ${(fin(pk.level) ?? 0) - 5}.` };
    }
    if (fainted(pk)) {
      if (acting) {
        if (now - this.teamFaintNoteAt >= TEAM_FAINT_NOTE_MS) {
          this.teamFaintNoteAt = now;
          this.deps.log('info', `${who} desmaiou e o jogo pôs outro em campo: ele volta quando a equipe curar no Centro.`);
        }
      }
      return { state: 'waiting', period: teamPeriod, message: `${who} desmaiou (o jogo pôs outro em campo): volta a campo depois de curar no Centro.` };
    }
    const centro = e.noCentro === true;
    const lock = centro ? 0 : Math.max(0, this.deps.combatLockMs?.() ?? 0);
    let note: string | undefined;
    if (lock > 0) {
      const since = acting ? (this.teamWaitSince ??= now) : this.teamWaitSince;
      if (since === null || now - since < TEAM_WINDOW_WAIT_MS) {
        return { state: 'waiting', period: teamPeriod, message: `Pôr ${who} em campo na próxima brecha de combate (o jogo ignora a troca no meio da luta).` };
      }
      note = `mandei no meio do combate, depois de ${TEAM_WINDOW_WAIT_MS / MIN} min sem brecha`;
    } else if (acting) this.teamWaitSince = null;
    const swap = activeId !== null;
    const message = tr ? `Treino do time: pôr ${who} em campo (${tr.why}).`
      : swap ? `Pôr ${who} em campo no lugar de um mais fraco.` : `Sem pokémon ativo: pôr ${who} em campo.`;
    return {
      state: 'pending', period: teamPeriod, message,
      act: {
        part: 'team', msg: { t: 'team.active', pokemonId: id }, what: `pôr ${who} em campo`, note,
        confirmed: () => fin(this.deps.estado().activeId) === id,
        excuse: () => {
          const now_ = pokemonList(this.deps.estado()).find((p) => Number(p.id) === id);
          if (!now_ || !inTeam(now_)) return `${who} saiu da equipe`;
          if (fainted(now_)) return `${who} desmaiou antes de o jogo trocar; volta depois do Centro`;
          return null;
        },
      },
    };
  }

  /**
   * Evoluir: com "Evoluir sozinho" desligado (padrão), só diz o que falta. Ligado, manda pokemon.evoluir para quem já
   * tem o nível e a pedra na bolsa (planEvolution: foco primeiro, nada de shiny, destino com escolha ou pedido do
   * jogador). Nunca compra pedra. Confirma pela espécie nova no estado.
   */
  private evalEvolve(e: Dict, cfg: ProgressionConfig, period: string, now: number): PartEval {
    const review = this.review();
    const ready = review?.members.filter((m) => m.evolveReady) ?? [];
    const next = review?.members.find((m) => m.role === 'foco' && m.evolve) ?? review?.members.find((m) => m.evolve);
    if (!cfg.autoEvolve) {
      const what = ready.length ? `${ready.map((m) => `${m.name} ${m.evolve}`).join('; ')}. ` : next ? `${next.name} ${next.evolve}. ` : '';
      return { state: 'manual', period, message: `${what}Evoluir gasta a pedra e não volta: fica com você ("Evoluir sozinho" desligado).` };
    }
    const species = this.deps.species;
    if (Object.keys(e).length <= 2) return { state: 'waiting', period, message: 'Aguardando o estado do jogo.' };
    if (!species) return { state: 'waiting', period, message: 'Aguardando o catálogo de espécies.' };
    const skip = new Set<number>();
    for (const [id, until] of this.evoSkip) if (until > now) skip.add(id);
    const plan = planEvolution({
      estado: e, starterFirst: cfg.starterFirst, species, stones: this.deps.catalogs().pedrasEvolucao, noEvolve: new Set(cfg.noEvolve), skip,
    });
    if (!plan) {
      const soon = review?.members.filter((m) => m.evolve && !m.noEvolve).sort((a, b) => (a.evolveInLevels ?? 99) - (b.evolveInLevels ?? 99))[0];
      const msg = soon ? `${soon.name} Nv ${soon.level} ${soon.evolve}${soon.evolveHold ? `: ${soon.evolveHold}` : ''}.` : 'Ninguém da equipe evolui agora.';
      return { state: 'waiting', period, message: `${msg} Evoluo sozinho quando o nível chegar e a pedra estiver na bolsa (não compro pedra).` };
    }
    const pid = plan.pokemonId;
    const speciesNow = () => {
      const pk = pokemonList(this.deps.estado()).find((p) => Number(p.id) === pid);
      return pk ? fin(pk.speciesId) : null;
    };
    return {
      state: 'pending', period: `evolve:${pid}:${plan.alvoId}`, message: `Evoluir ${plan.from} para ${plan.to} com 1 ${plan.stone}.`,
      act: {
        part: 'evolve', msg: { t: 'pokemon.evoluir', pokemonId: pid, alvoId: plan.alvoId }, what: `evoluir ${plan.from} para ${plan.to} (1 ${plan.stone})`,
        confirmed: () => speciesNow() === plan.alvoId,
        onConfirmed: () => this.deps.addMilestone(`Evoluiu ${plan.from} para ${plan.to} (gastou 1 ${plan.stone})`),
        excuse: () => (speciesNow() === null ? `${plan.from} saiu da equipe` : null),
        onGiveUp: () => { this.evoSkip.set(pid, this.deps.now() + EVOLVE_GIVE_UP_MS); },
      },
    };
  }

  // ---------------------------------------------------------------- treino do time
  /**
   * Treinar o time ("Treinar o time", desligado por padrão). Com o foco em campo, bem acima do resto
   * (TRAIN_START_GAP) e a hunt atual segura para um mais fraco (cérebro: viável, risco baixo, XP/h do treinador ≥
   * TRAIN_MIN_RATIO do foco), ele luta por um bloco do plano (holdMinutes); o foco segue ganhando pelo XP Share. Volta o
   * foco no fim do bloco (e fica um bloco inteiro antes do próximo treino), se o XP/h medido cair abaixo da razão, se
   * o treinado desmaiar ou houver nocaute (aí ele não treina nessa hunt por TRAIN_BAN_MS), se a hunt mudar para uma que
   * não é segura para ele, se ele alcançar o foco ou se o plano virar captura.
   */
  private train(now: number): void {
    const cfg = this.deps.config();
    const tr = this.training;
    if (!cfg.trainTeam || !cfg.team) {
      if (tr) this.endTraining(`"Treinar o time" desligado`, now, 0);
      this.trainNote = '';
      return;
    }
    const e = this.deps.estado();
    if (Object.keys(e).length <= 2) return;
    if (tr) { this.keepTraining(tr, e, cfg, now); return; }
    if (now < this.trainRestUntil) { this.trainNote = `Próximo treino depois das ${hhmm(this.trainRestUntil)} (o foco luta um bloco entre treinos).`; return; }
    const c = this.trainCandidate(e, cfg, now);
    if ('why' in c) { this.trainNote = c.why; return; }
    const hold = cfg.holdMinutes * MIN;
    const why = `${c.gap} níveis atrás do foco, ~${fmtK(c.xph)} XP/h estimado em ${c.huntName} (risco baixo)`;
    this.training = {
      id: c.id, name: c.name, slug: c.slug, startedAt: now, until: now + hold, baseline: c.baseline,
      fieldSince: null, fieldMs: 0, xp: 0, lastAt: null, lastXp: null, why,
    };
    this.trainNote = '';
    this.deps.log('auto', `Treino do time: ${c.name} luta no lugar de ${c.focus} por ${cfg.holdMinutes} min (${why}). Volta ${c.focus} se o XP/h cair abaixo de ${Math.round(TRAIN_MIN_RATIO * 100)}% (${fmtK(c.baseline * TRAIN_MIN_RATIO)}), se ele desmaiar ou houver nocaute.`);
  }

  private trainCandidate(e: Dict, cfg: ProgressionConfig, now: number):
    { id: number; name: string; focus: string; slug: string; huntName: string; gap: number; xph: number; baseline: number } | { why: string } {
    if (this.objective !== 'xp' && this.objective !== 'gold') return { why: 'Treino só nos blocos de XP e gold (a captura precisa do foco).' };
    const slug = this.deps.huntSlug();
    if (!slug) return { why: 'Treino espera a conta estar numa hunt.' };
    if (this.deps.quarantined(slug) || this.risky(now).has(slug)) return { why: 'Hunt atual teve nocaute recente: sem treino nela.' };
    if (this.deps.struggling?.() === true) return { why: 'Time caindo no Centro: sem treino até ele aguentar.' };
    const brain = this.deps.brain?.() ?? null;
    if (!brain || !brain.ready()) return { why: 'Treino espera o cérebro de hunt (catálogo de espécies e ativo).' };
    const focus = plannedActive(e, cfg.starterFirst);
    if (!focus) return { why: 'Sem foco na equipe.' };
    if (fin(e.activeId) !== Number(focus.id)) return { why: 'Treino começa com o foco em campo.' };
    const focusEst = brain.estimate(slug);
    if (!focusEst || !focusEst.viable || focusEst.trainerXpPerHour <= 0) return { why: 'O foco não rende nesta hunt: sem base para comparar o treino.' };
    const review = this.review();
    const lv = this.deps.level();
    const focusLv = fin(focus.level) ?? 0;
    const huntName = this.hunts().find((h) => h.slug === slug)?.name ?? slug;
    let best: { pk: Dict; xph: number; pxph: number } | null = null;
    let reason = `Ninguém ${TRAIN_START_GAP}+ níveis atrás do foco (fora peso morto).`;
    for (const pk of teamList(e)) {
      const id = Number(pk.id);
      if (id === Number(focus.id)) continue;
      const m = review?.members.find((x) => x.id === id);
      if (!m || !podeUsarPokemon(lv, pk) || !trainWorth(m, focusLv, lv, fainted(pk))) continue;
      if ((this.trainBan.get(`${id}:${slug}`) ?? 0) > now) { reason = `${labelOf(pk)} teve nocaute ou desmaiou em ${huntName}: não treina nela por ora.`; continue; }
      const est = brain.estimateFor(pk, slug);
      if (!est || !est.viable) { reason = `${labelOf(pk)} não mata em ${huntName}.`; continue; }
      if (est.risk !== 'low') { reason = `${labelOf(pk)} corre risco em ${huntName}.`; continue; }
      if (est.trainerXpPerHour < TRAIN_MIN_RATIO * focusEst.trainerXpPerHour) {
        reason = `${labelOf(pk)} renderia ${Math.round((est.trainerXpPerHour / focusEst.trainerXpPerHour) * 100)}% do XP/h do foco em ${huntName} (mínimo ${Math.round(TRAIN_MIN_RATIO * 100)}%).`;
        continue;
      }
      if (!best || est.pokemonXpPerHour > best.pxph) best = { pk, xph: est.trainerXpPerHour, pxph: est.pokemonXpPerHour };
    }
    if (!best) return { why: `Sem treino agora: ${reason}` };
    // A volta pelo "XP/h caiu demais" compara com o medido do foco nesta hunt: sem a medida, mede primeiro.
    const measured = this.stats.get(slug).xpPerHour;
    if (measured === null || measured <= 0) return { why: `Medindo o XP/h do foco em ${huntName} antes de treinar (${MIN_SAMPLE_MS / MIN} min).` };
    return {
      id: Number(best.pk.id), name: labelOf(best.pk), focus: labelOf(focus), slug, huntName, gap: focusLv - (fin(best.pk.level) ?? 0), xph: best.xph, baseline: measured,
    };
  }

  private keepTraining(tr: Training, e: Dict, cfg: ProgressionConfig, now: number): void {
    const hold = cfg.holdMinutes * MIN;
    const pk = teamList(e).find((p) => Number(p.id) === tr.id);
    if (!pk) { this.endTraining(`${tr.name} saiu da equipe`, now, hold); return; }
    tr.name = labelOf(pk);
    if (fainted(pk)) { this.endTraining(`${tr.name} desmaiou`, now, hold, true); return; }
    if (this.objective !== 'xp' && this.objective !== 'gold') { this.endTraining('o plano virou captura (precisa do foco)', now, 0); return; }
    const focus = plannedActive(e, cfg.starterFirst);
    const focusLv = fin(focus?.level) ?? 0;
    if (focus && focusLv - (fin(pk.level) ?? 0) < TRAIN_STOP_GAP) {
      this.deps.addMilestone(`Treino: ${tr.name} chegou perto do foco (${labelOf(focus)})`);
      this.endTraining(`${tr.name} alcançou o foco`, now, hold);
      return;
    }
    const slug = this.deps.huntSlug();
    if (slug && slug !== tr.slug) {
      const brain = this.deps.brain?.() ?? null;
      const est = brain?.estimateFor(pk, slug) ?? null;
      const fEst = brain?.estimate(slug) ?? null;
      const safe = !!est && est.viable && est.risk === 'low' && (this.trainBan.get(`${tr.id}:${slug}`) ?? 0) <= now
        && !!fEst && fEst.trainerXpPerHour > 0 && est.trainerXpPerHour >= TRAIN_MIN_RATIO * fEst.trainerXpPerHour;
      if (!safe) { this.endTraining(`a hunt mudou para ${slug}, que não é segura ou não rende para ele`, now, 0); return; }
      // Hunt nova: a referência passa a ser a estimativa do foco nela (escala calibrada), ou o medido se já houver.
      const measured = this.stats.get(slug).xpPerHour;
      Object.assign(tr, { slug, baseline: measured ?? (fEst!.value > 0 ? fEst!.value : fEst!.trainerXpPerHour), fieldSince: null, fieldMs: 0, xp: 0, lastAt: null, lastXp: null });
    }
    if (now >= tr.until) { this.endTraining('fim do bloco de treino', now, hold); return; }
    // Medição só com ele em campo (o XP do treinador é o que cai quando um mais fraco luta).
    const inField = fin(e.activeId) === tr.id;
    const xpNow = this.deps.xpTotal();
    if (inField) {
      tr.fieldSince ??= now;
      if (tr.lastAt !== null && tr.lastXp !== null && xpNow >= tr.lastXp && now - tr.lastAt < 5 * MIN) {
        tr.fieldMs += now - tr.lastAt;
        tr.xp += xpNow - tr.lastXp;
      }
      tr.lastAt = now;
      tr.lastXp = xpNow;
      if (tr.fieldMs >= MIN_SAMPLE_MS) {
        const rate = (tr.xp * HOUR) / tr.fieldMs;
        if (rate < TRAIN_MIN_RATIO * tr.baseline) {
          this.endTraining(`XP/h caiu demais com ele (${fmtK(rate)} contra ${fmtK(tr.baseline)} do foco)`, now, 2 * hold);
          return;
        }
      }
    } else {
      tr.lastAt = null;
      tr.lastXp = null;
      if (tr.fieldSince === null && now - tr.startedAt > TRAIN_FIELD_TIMEOUT_MS) {
        this.endTraining(`o jogo não pôs ${tr.name} em campo em ${TRAIN_FIELD_TIMEOUT_MS / MIN} min`, now, hold);
      } else if (tr.fieldSince !== null) {
        // Saiu de campo sem desmaiar (o jogo trocou, ou alguém trocou à mão): respeita e volta o foco.
        this.endTraining(`${tr.name} saiu de campo`, now, hold);
      }
    }
  }

  private endTraining(why: string, now: number, restMs: number, ban = false): void {
    const tr = this.training;
    if (!tr) return;
    this.training = null;
    this.trainRestUntil = now + restMs;
    if (ban) this.trainBan.set(`${tr.id}:${tr.slug}`, now + TRAIN_BAN_MS);
    const mins = Math.round((now - tr.startedAt) / MIN);
    const rate = tr.fieldMs >= MIN_SAMPLE_MS ? ` (${fmtK((tr.xp * HOUR) / tr.fieldMs)} XP/h medido com ele)` : '';
    this.deps.log(ban ? 'warn' : 'info', `Treino do time: volta o foco depois de ${mins} min com ${tr.name}: ${why}${rate}.${ban ? ` Ele não treina em ${tr.slug} por ${TRAIN_BAN_MS / HOUR} h.` : ''}`);
  }

  private build(now: number): void {
    if (this.pending) return;
    if (!this.nextAt) { this.nextAt = now + jitter(FIRST_DELAY_MS[0], FIRST_DELAY_MS[1], () => this.rnd()); return; }
    if (this.deps.blockReason()) return;
    // O Centro dura segundos (cura e sai): a troca do ativo não espera o intervalo entre ações para aproveitá-lo.
    const early = now < this.nextAt;
    if (early && this.deps.estado().noCentro !== true) return;
    for (const part of early ? (['team'] as BuildPartId[]) : ACT_PARTS) {
      const ev = this.evalPart(part, now, true);
      if (ev.state !== 'pending' || !ev.act) continue;
      const at = this.attempts.get(part === 'team' ? ev.period : part);
      if (at && at.period === ev.period && (at.n >= MAX_ATTEMPTS || now < at.retryAt)) continue;
      const r = this.deps.send(ev.act.msg);
      if (!r.ok) return;
      if (part === 'team') this.teamWaitSince = null;
      this.pending = { act: ev.act, sentAt: now, period: ev.period };
      this.nextAt = now + jitter(GAP_MS[0], GAP_MS[1], () => this.rnd());
      this.deps.log('auto', `Build: ${ev.act.what}`);
      return;
    }
  }

  private finish(ok: boolean, why: string): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const now = this.deps.now();
    const key = p.act.part === 'team' ? p.period : p.act.part;
    if (ok) {
      this.deps.noteSuccess();
      this.attempts.delete(key);
      p.act.onConfirmed?.();
      this.deps.log('auto', `Feito: ${p.act.what} (${why})`);
      return;
    }
    const prev = this.attempts.get(key);
    const excuse = p.act.excuse?.() ?? null;
    if (excuse) {
      // Não é recusa de regra: não conta tentativa; a próxima avaliação já espera o motivo passar.
      this.deps.log('info', `Não deu: ${p.act.what}: ${excuse}.`);
      return;
    }
    const team = p.act.part === 'team';
    const n = (prev && prev.period === p.period ? prev.n : 0) + 1;
    const giveUp = n >= MAX_ATTEMPTS;
    const wait = team ? TEAM_RETRY_MS : RETRY_AFTER_MS;
    const ctx = p.act.note ? `; ${p.act.note}` : '';
    this.attempts.set(key, { period: p.period, n, retryAt: now + wait, last: `${why}${ctx}` });
    if (giveUp) p.act.onGiveUp?.();
    if (team && giveUp) {
      this.deps.log('warn', `Parei de tentar ${p.act.what}: o jogo não aceitou ${n} vezes seguidas com ele de pé e dentro do nível (${why}${ctx}). Aguardo fim do combate, cura ou mudança na equipe.`);
      return;
    }
    this.deps.log('warn', `Não deu: ${p.act.what}: ${why}${ctx}${giveUp ? ' (desisti por hoje)' : ` (tentativa ${n} de ${MAX_ATTEMPTS}; tento de novo em ${wait / MIN} min)`}`);
  }

  // ---------------------------------------------------------------- eventos
  /** Toda mensagem do servidor: cena (corpos), capturas e respostas do build. */
  onMessage(m: Dict): void {
    const target = this.target;
    if (target && this.deps.huntSlug() === target.slug && (m.t === 'campo' || m.t === 'campo.init')) {
      const now = this.deps.serverNow();
      const before = new Set(this.corpses.corpses(now).map(c => `${c.slot}:${c.expiresAt}`));
      this.corpses.ingest(m);
      for (const c of this.corpses.corpses(now)) {
        if (sameSpecies(c.name, target.name) && !before.has(`${c.slot}:${c.expiresAt}`)) this.observedBodies++;
      }
    } else this.corpses.ingest(m);
    if (m.t === 'batalha' && Array.isArray(m.ev)) {
      for (const ev of m.ev as unknown[]) {
        if (target && this.deps.huntSlug() === target.slug && isObj(ev) && ev.k === 'bola' &&
            (fin(ev.pokeId ?? ev.speciesId) === target.pokeId || (typeof ev.nome === 'string' && sameSpecies(ev.nome, target.name)))) this.observedThrows++;
        const c = capturedSpecies(ev);
        const t = this.target;
        if (c && t && (c.pokeId === t.pokeId || sameSpecies(c.name, t.name))) this.markCaught(t, 'evento de captura');
      }
    }
    const p = this.pending;
    if (p?.act.reply?.(m)) this.finish(true, 'confirmado pela resposta do jogo');
  }

  /** Recusa {t:'erro'}: devolve true se foi de uma ação nossa. */
  onError(err: { chave: string; msg: string }): boolean {
    const now = this.deps.now();
    if (this.pending && now - this.pending.sentAt <= ERROR_ATTRIBUTION_MS) {
      this.finish(false, err.msg || `o jogo recusou (${err.chave})`);
      return true;
    }
    if (this.lastThrowAt && now - this.lastThrowAt <= ERROR_ATTRIBUTION_MS) {
      this.throwCooldownUntil = now + 60_000;
      this.deps.log('warn', `Arremesso recusado: ${err.msg || err.chave}; espero 1 min`);
      return true;
    }
    if (this.lastArmAt && now - this.lastArmAt <= ERROR_ATTRIBUTION_MS) {
      this.deps.log('warn', `auto.set de captura recusado: ${err.msg || err.chave}`);
      return true;
    }
    return false;
  }

  /** Nocaute (time inteiro caiu) na hunt: ela fica arriscada; se era a hunt da captura, pula a espécie. */
  onWipe(slug: string | null): void {
    if (!slug) return;
    const now = this.deps.now();
    this.wipes.set(slug, now);
    if (this.training) this.endTraining(`nocaute em ${slug}`, now, this.deps.config().holdMinutes * MIN, true);
    if (this.target?.slug === slug) {
      this.skip.set(this.target.pokeId, now + SKIP_MS);
      this.deps.log('warn', `Nocaute em ${this.target.huntName}: paro de caçar ${this.target.name} lá por ${RISK_WINDOW_MS / HOUR} h (nocaute custa 10% do XP do nível)`);
      this.dropTarget();
    } else if (this.deps.active()) {
      this.deps.log('warn', `Nocaute em ${slug}: hunt fora da rota de captura e gold por ${RISK_WINDOW_MS / HOUR} h`);
    }
  }

  // ---------------------------------------------------------------- status
  view(): ProgressionView {
    const now = this.deps.now();
    const active = this.deps.active();
    const e = this.deps.estado();
    const hunts = this.hunts();
    const dex = readPokedex(e);
    const prog = dexProgress(dex, hunts);
    const lv = this.deps.level();
    const goal = lv ? nextGoal(lv, hunts) : null;
    const targets = active ? this.targets(now) : [];
    const t = this.target;
    const cfg = this.deps.config();
    const vip = vipActive(e, this.deps.serverNow());
    const build = ([...AUTO_PARTS, 'evolve', 'endgame'] as BuildPartId[]).map((id) => {
      const ev = this.evalPart(id, now);
      let state = ev.state;
      let message = ev.message;
      if (this.pending?.act.part === id) { state = 'waiting'; message = `Enviado: ${this.pending.act.what}. Aguardando o jogo confirmar.`; }
      const at = this.attempts.get(id === 'team' ? ev.period : id);
      if (state === 'pending' && at && at.period === ev.period) {
        if (at.n >= MAX_ATTEMPTS && id === 'team') {
          state = 'blocked';
          message = `Parei depois de ${at.n} recusas seguidas: ${at.last}. Aguardo fim do combate, cura ou mudança na equipe.`;
        } else if (at.n >= MAX_ATTEMPTS) { state = 'blocked'; message = `Parei depois de ${at.n} tentativas: ${at.last}`; }
        else if (now < at.retryAt) { state = 'waiting'; message = `${at.last}. Tento de novo em ${Math.ceil((at.retryAt - now) / MIN)} min.`; }
      }
      if (!active && (state === 'pending')) state = 'off';
      return { id, label: BUILD_LABEL[id], state, message };
    });
    const nextTarget = targets.find((x) => x.pokeId !== t?.pokeId);
    const next = !active ? 'Ligue o modo Autopilot completo.'
      : this.objective === 'capture' && nextTarget ? `Depois: capturar ${nextTarget.name} (${nextTarget.huntName}, nível ${nextTarget.huntLevel}).`
        : `Reavalio o plano às ${hhmm(this.objectiveUntil)}.`;
    const blockers = [...this.blockers];
    if (active && vip === false) blockers.push('VIP vencido: a captura usa o arremesso manual nos corpos (mais lento).');
    return {
      active,
      objective: active ? this.objective : 'idle',
      goal: goal?.text ?? (lv ? 'Todas as hunts do catálogo já estão liberadas.' : 'Aguardando o nível da conta.'),
      now: !active ? 'Desligado.' : this.objective === 'capture' ? (this.now_ || 'Escolhendo a próxima espécie.')
        : this.objective === 'gold' ? `Farm de gold${this.route() ? ` em ${this.route()!.slug}` : ''}: gold abaixo de ${cfg.goldTarget.toLocaleString('pt-BR')}.`
          : this.objective === 'xp' ? 'Subindo de nível na hunt de maior XP/h medido.' : this.now_ || 'Montando o plano.',
      next,
      blockers,
      capture: {
        target: t ? { pokeId: t.pokeId, name: t.name, slug: t.slug, huntLevel: t.huntLevel } : null,
        method: t ? (vip === false ? 'manual' : 'vip') : null,
        startedAt: this.arrivedAt,
        deadline: this.arrivedAt !== null ? this.arrivedAt + cfg.captureMinutes * MIN : null,
        missing: targets.length,
        caught: prog.caught,
        total: prog.total,
      },
      build,
      milestones: this.deps.milestones().slice(-20).reverse(),
      hunts: this.stats.list().slice(0, 8),
      team: this.review(),
    };
  }

  /** Revisor de time (sem catálogo de espécies: null). */
  review(): ReturnType<typeof reviewTeam> {
    const species = this.deps.species;
    const e = this.deps.estado();
    if (!species || Object.keys(e).length <= 2) return null;
    const brain = this.deps.brain?.() ?? null;
    const slug = this.deps.huntSlug();
    const cfg = this.deps.config();
    const tr = this.training;
    const r = reviewTeam({
      estado: e, trainerLevel: this.deps.level(), starterFirst: cfg.starterFirst, species, stones: this.deps.catalogs().pedrasEvolucao,
      autoEvolve: cfg.autoEvolve, noEvolve: cfg.noEvolve, trainTeam: cfg.trainTeam,
      training: tr ? { id: tr.id, name: tr.name, until: tr.until, slug: tr.slug, why: tr.why } : null,
      huntSlug: slug, huntName: slug ? this.hunts().find((h) => h.slug === slug)?.name ?? slug : null,
      estimate: brain ? (pk, s) => brain.estimateFor(pk, s) : undefined,
    });
    if (r && cfg.trainTeam && !tr && this.trainNote) r.trainNote = this.trainNote;
    return r;
  }
}

const fmtK = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000).toLocaleString('pt-BR')} mil` : String(Math.round(n)));

const OBJ_LABEL: Record<ProgressionObjective, string> = { capture: 'capturar espécies que faltam na Pokédex', gold: 'farm de gold', xp: 'subir de nível (XP/h)', idle: 'parado' };

const hhmm = (t: number): string => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
