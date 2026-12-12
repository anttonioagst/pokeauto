// Farm F3: política única de objetivo, modo e Outland, tier com evidência e custo de uso por abate.
// Puro: sem Electron. Implementa as assinaturas de shared/farm.ts (NormalizeFarmObjective, ResolveTier,
// PriceBattleUse) e os auxiliares que o engine, o ranking e a Progressão usam para decidir do mesmo jeito.
import type {
  BattleUseCost, BattleUseInput, FamilyCost, FarmObjective, GapCode, NormalizedFarmObjective, NormalizeFarmObjective,
  PrecedenceReason, PriceBattleUse, ResolveTier, TierEvidence, TierInput,
} from '../../shared/farm';
import { FARM_OBJECTIVES } from '../../shared/farm';
import type { AutopilotMode, Starter } from '../../shared/types';
import type { HuntEntry } from '../automation/pokedex';
import { huntRequirement } from '../automation/pokedex';
import { OUTLAND_TABLE, normalizeOutland } from './routes-meta';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------- objetivo

/** Outland libera no nível 150 do treinador (requisito do pedido, pesquisa de 11/12). */
export const OUTLAND_MIN_LEVEL = 150;
/**
 * Nível base do mob na Outland: referência datada (pesquisa 11/12/2026), nunca bônus inferido por área.
 * Só rotula estimativas; quem manda é o catálogo do welcome quando traz o nível.
 */
export const OUTLAND_MOB_BASE = { level: 150, asOf: '2026-12-11', source: 'pokeidle.blog.br/outland-pokeidle' } as const;

/** Objetivo válido; qualquer outra coisa (config antiga, IPC malformado) vira XP. */
export function normalizeObjectiveValue(v: unknown): FarmObjective {
  return (FARM_OBJECTIVES as readonly unknown[]).includes(v) ? (v as FarmObjective) : 'xp';
}

/** Espécie-alvo do shiny: inteiro positivo; qualquer outra coisa vira null (sem alvo). */
export function normalizeShinyTargetId(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1_000_000 ? v : null;
}

export const normalizeFarmObjective: NormalizeFarmObjective = (cfg): NormalizedFarmObjective => {
  const objective = normalizeObjectiveValue(cfg?.objective);
  // O alvo só vale com objetivo shiny; guardar um alvo em outro objetivo não liga nada.
  return { objective, shinyTargetId: objective === 'shiny' ? normalizeShinyTargetId(cfg?.shinyTargetId) : null };
};

// ---------------------------------------------------------------- modo × objetivo (precedência)

/** Área onde a seleção pode atuar: hunts comuns, Outland, ou nenhuma (conflito: pede ajuste do modo). */
export type FarmArena = 'regular' | 'outland' | 'none';

export interface FarmPlan {
  requested: FarmObjective;
  /** Objetivo que ordena as rotas agora (drops sem Outland liberada espera em hunt normal pelo XP). */
  effective: FarmObjective;
  arena: FarmArena;
  precedence: PrecedenceReason;
  /** Só recomenda (Manual) ou só mostra (conflito): nenhum envio sai dessa decisão. */
  acts: boolean;
  /** Bloqueio explicado ao usuário, PT-BR. */
  block: { code: GapCode; reason: string } | null;
  /** Bloco da Progressão (Autopilot completo) pode seguir a rota do plano. */
  followPlan: boolean;
}

export interface FarmPlanInput {
  mode: AutopilotMode;
  objective: FarmObjective;
  trainerLevel: number | null;
  /** Maior tier de Outland liberado pelo estado/catálogo; null = nenhum. */
  outlandTier: number | null;
  /** Autopilot completo com rota da Progressão autorizada neste instante. */
  planRoute?: boolean;
}

const OBJ_PT: Record<FarmObjective, string> = { xp: 'XP', gold: 'ouro', shiny: 'shiny', drops: 'drops' };
export const objectivePt = (o: FarmObjective): string => OBJ_PT[o];

/**
 * A mesma regra para engine, ranking, plano e explicação:
 * - Manual só recomenda.
 * - Meta Rush aplica a meta permitida (drops vai à Outland liberada; sem liberação espera em hunt normal).
 * - Completo mantém os blocos autorizados da Progressão e informa a precedência; XP e ouro não são empurrados à Outland.
 * - Outland (legado) fica na Outland, com o fallback seguro de hunt normal até liberar.
 * - Shiny nunca na Outland. Modo Outland + shiny é conflito: suspende a seleção e pede ajuste do modo, sem mudar permissão.
 */
export function planFarm(i: FarmPlanInput): FarmPlan {
  const lv = i.trainerLevel ?? 0;
  const released = i.outlandTier !== null && lv >= OUTLAND_MIN_LEVEL;
  const base = { requested: i.objective, effective: i.objective, block: null, followPlan: false } as const;
  if (i.mode === 'outland-farm' && i.objective === 'shiny') {
    return {
      ...base, arena: 'none', precedence: 'objective-conflict', acts: false,
      block: { code: 'conflict', reason: 'Objetivo shiny não combina com o modo Outland (Outland não gera shiny). Ajuste o modo ou o objetivo.' },
    };
  }
  const dropsBlock = (): FarmPlan['block'] => lv < OUTLAND_MIN_LEVEL
    ? { code: 'below-requirement', reason: `Drops da Outland liberam no nível ${OUTLAND_MIN_LEVEL} (faltam ${OUTLAND_MIN_LEVEL - lv}). Enquanto isso, hunt normal pelo XP.` }
    : { code: 'below-requirement', reason: 'Nenhum tier de Outland liberado pelo estado. Enquanto isso, hunt normal pelo XP.' };
  if (i.mode === 'manual') {
    if (i.objective === 'drops' && !released) {
      return { ...base, effective: 'xp', arena: 'regular', precedence: lv < OUTLAND_MIN_LEVEL ? 'below-150' : 'no-release', acts: false, block: dropsBlock() };
    }
    return { ...base, arena: i.objective === 'drops' ? 'outland' : 'regular', precedence: 'manual-recommends', acts: false };
  }
  if (i.mode === 'outland-farm') {
    if (!released) return { ...base, effective: i.objective === 'drops' ? 'xp' : i.objective, arena: 'regular', precedence: 'outland-farm-legacy', acts: true,
      block: { code: 'below-requirement', reason: `Outland ainda não liberada no nível ${lv || '?'}: caçando em hunt normal até liberar.` } };
    return { ...base, arena: 'outland', precedence: 'outland-farm-legacy', acts: true };
  }
  const followPlan = i.mode === 'full' && i.planRoute === true;
  const precedence: PrecedenceReason = i.mode === 'full' ? 'full-progression' : 'meta-rush';
  if (i.objective === 'drops') {
    if (!released) return { ...base, effective: 'xp', arena: 'regular', precedence: lv < OUTLAND_MIN_LEVEL ? 'below-150' : 'no-release', acts: true, block: dropsBlock(), followPlan };
    return { ...base, arena: 'outland', precedence, acts: true, followPlan };
  }
  return { ...base, arena: 'regular', precedence, acts: true, followPlan };
}

/** Rota do plano compatível com o objetivo: shiny nunca segue rota em Outland. */
export function planRouteAllowed(objective: FarmObjective, area: string | null | undefined): boolean {
  return !(objective === 'shiny' && area === 'outland');
}

// ---------------------------------------------------------------- tier

/**
 * Tier com evidência: `current` só com eco do servidor (o enviado fica em `requested`), máximo pelo estado/catálogo,
 * próximo nível e multiplicador só quando o catálogo o comprova. Sem base de chance, o multiplicador não vira
 * probabilidade (`baseKnown` false).
 */
export const resolveTier: ResolveTier = (input: TierInput): TierEvidence => {
  const lv = input.trainerLevel;
  const allowedMax = input.catalogMax ?? null;
  const out: TierEvidence = {
    current: input.echoed ?? null,
    requested: input.requested ?? null,
    allowedMax,
    nextLevel: null,
    multiplier: input.multiplier !== null && Number.isFinite(input.multiplier) && input.multiplier > 0 ? input.multiplier : null,
    source: input.echoed != null ? 'state' : allowedMax !== null ? 'catalog' : 'none',
    baseKnown: false,
  };
  if (lv !== null && lv < OUTLAND_MIN_LEVEL) out.nextLevel = OUTLAND_MIN_LEVEL;
  return out;
};

export interface TierCatalogInput {
  slug: string;
  requested: number | null;
  echoed: number | null;
  trainerLevel: number | null;
  /** welcome.outlandTiers cru; sem ele a tabela de fallback vira estimativa rotulada. */
  rawTiers: unknown;
  /** Limite do estado (estado.outlandMax / outlandLiberado). */
  stateMax: number | null;
}

/** Adaptador: calcula o máximo pelo catálogo (ou estimativa) e o próximo nível, depois aplica resolveTier. */
export function resolveTierFromCatalog(i: TierCatalogInput): TierEvidence & { estimated: boolean } {
  const parsed = normalizeOutland(i.rawTiers);
  const estimated = parsed.length === 0;
  const table = estimated ? OUTLAND_TABLE : parsed;
  const lv = i.trainerLevel ?? 0;
  let best: { tier: number; minLevel: number; multiplier?: number } | null = null;
  for (const t of table) if (t.minLevel <= lv && (i.stateMax == null || t.tier <= i.stateMax)) best = t;
  const shown = i.echoed ?? best?.tier ?? null;
  const shownRow = shown !== null ? parsed.find((t) => t.tier === shown) : undefined;
  const ev = resolveTier({
    slug: i.slug, requested: i.requested, echoed: i.echoed, trainerLevel: i.trainerLevel, catalogMax: best?.tier ?? null,
    // Multiplicador só do catálogo do servidor; a tabela interpolada não comprova nada.
    multiplier: shownRow?.multiplier ?? null,
  });
  const above = best ? table.find((t) => t.tier > best!.tier && (i.stateMax == null || t.tier <= i.stateMax)) : table[0];
  if (above && (ev.nextLevel === null || above.minLevel > lv)) ev.nextLevel = above.minLevel;
  if (estimated && ev.source === 'catalog') ev.source = 'derived';
  return { ...ev, estimated };
}

// ---------------------------------------------------------------- custo de uso por abate

const family = (list: { itemId: number; qty: number }[], prices: Record<number, number | null>): FamilyCost => {
  let units = 0;
  let cost = 0;
  let unknown = false;
  for (const { itemId, qty } of list) {
    if (!(qty > 0) || !Number.isFinite(qty)) continue;
    units += qty;
    const p = prices[itemId];
    if (typeof p === 'number' && Number.isFinite(p) && p > 0) cost += p * qty;
    else unknown = true;
  }
  return { units: { value: units, by: 'event' }, cost: unknown ? null : cost, unknownCost: unknown };
};

/**
 * Custo dos usos (bola, cura, revive) a preço de loja, função pura: a mesma usada pelo engine e pelo FarmRecorder (F2).
 * Cobra só o uso, nunca a reposição do estoque; item sem preço deixa a família e o total desconhecidos, não zero.
 */
export const priceBattleUse: PriceBattleUse = (input: BattleUseInput): BattleUseCost => {
  const ball = family(input.balls, input.prices);
  const heal = family(input.potions, input.prices);
  const revive = family(input.revives, input.prices);
  const unknownCost = ball.unknownCost || heal.unknownCost || revive.unknownCost;
  return { ball, heal, revive, unknownCost, total: unknownCost ? null : (ball.cost ?? 0) + (heal.cost ?? 0) + (revive.cost ?? 0) };
};

export interface BattleUse { balls: { itemId: number; qty: number }[]; potions: { itemId: number; qty: number }[]; revives: { itemId: number; qty: number }[] }

/** Usos de uma mensagem de batalha ({ev:[{k:'bola', ballId} | {k:'cura'|'revive', itemId}]}), sem preço. */
export function battleUseOf(msg: unknown): BattleUse {
  const out: BattleUse = { balls: [], potions: [], revives: [] };
  const ev = isObj(msg) && Array.isArray(msg.ev) ? msg.ev : [];
  for (const e of ev) {
    if (!isObj(e)) continue;
    const id = Number(e.k === 'bola' ? e.ballId : e.itemId);
    if (e.k === 'bola') out.balls.push({ itemId: id, qty: 1 });
    else if (e.k === 'cura') out.potions.push({ itemId: id, qty: 1 });
    else if (e.k === 'revive') out.revives.push({ itemId: id, qty: 1 });
  }
  return out;
}

/**
 * Bola e item têm espaços de ID distintos na loja: o contrato traz um mapa só de preços, então cada família é cobrada
 * com o próprio mapa e o resultado é juntado (proposta de contrato: `prices` por família).
 */
export function priceBattleUseByKind(use: BattleUse, ballPrices: Record<number, number | null>, itemPrices: Record<number, number | null>): BattleUseCost {
  const b = priceBattleUse({ balls: use.balls, potions: [], revives: [], prices: ballPrices });
  const i = priceBattleUse({ balls: [], potions: use.potions, revives: use.revives, prices: itemPrices });
  const unknownCost = b.unknownCost || i.unknownCost;
  return { ball: b.ball, heal: i.heal, revive: i.revive, unknownCost, total: unknownCost ? null : (b.total ?? 0) + (i.total ?? 0) };
}

/** Uso por família em unidades (para medir sem preço). */
export const useCount = (u: BattleUse): number => u.balls.length + u.potions.length + u.revives.length;

// ---------------------------------------------------------------- candidatas por starter (catálogo e espécies)

/**
 * Espécies de mob boas para cada starter (vantagem de tipo da comunidade). Resolve no catálogo pelas espécies de cada
 * hunt; nada de slug inventado. `test` entra só na faixa de nível indicada (de 80 até antes da Outland).
 */
export const STARTER_SPECIES: Record<Exclude<Starter, null>, { prefer: string[]; test: { species: string; minLevel: number; maxLevel: number } | null }> = {
  bulbasaur: { prefer: ['geodude', 'diglett', 'rhyhorn', 'onix', 'rhydon'], test: null },
  squirtle: { prefer: ['geodude', 'diglett', 'rhyhorn', 'onix'], test: { species: 'charizard', minLevel: 80, maxLevel: 149 } },
  charmander: { prefer: ['paras', 'bulbasaur', 'ivysaur', 'parasect'], test: { species: 'magneton', minLevel: 80, maxLevel: 149 } },
};

const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export interface StarterCandidate { slug: string; species: string; test: boolean }

/**
 * Hunts do catálogo com uma das espécies do starter, liberadas pelo requisito de nível do treinador (não pelo nível
 * do mob) e fora da Outland. Ordem: a lista do starter, depois o teste da faixa. Vazio quando nada bate.
 */
export function starterCandidates(hunts: HuntEntry[], starter: Starter, trainerLevel: number): StarterCandidate[] {
  if (!starter) return [];
  const conf = STARTER_SPECIES[starter];
  if (!conf) return [];
  const out: StarterCandidate[] = [];
  const seen = new Set<string>();
  const add = (species: string, test: boolean) => {
    const matches = hunts.filter((h) => h.area !== 'outland' && huntRequirement(h) <= trainerLevel
      && h.species.some((s) => norm(s.name) === species))
      .sort((a, b) => b.level - a.level);
    for (const h of matches) if (!seen.has(h.slug)) { seen.add(h.slug); out.push({ slug: h.slug, species, test }); }
  };
  for (const s of conf.prefer) add(s, false);
  if (conf.test && trainerLevel >= conf.test.minLevel && trainerLevel <= conf.test.maxLevel) add(conf.test.species, true);
  return out;
}

// ---------------------------------------------------------------- drops (Outland)

/** Mobs de drop raro citados pela comunidade: só destacados quando presentes no catálogo. */
export const RARE_DROP_MOBS = ['ancient pupitar', 'furious magmar', 'furious scizor'] as const;

/** Hunts de Outland do catálogo com algum dos mobs raros (nome da espécie ou da hunt). */
export function rareDropHunts(hunts: HuntEntry[]): { slug: string; mob: string }[] {
  const out: { slug: string; mob: string }[] = [];
  for (const h of hunts) {
    const names = [h.name, ...h.species.map((s) => s.name)].map(norm);
    const mob = RARE_DROP_MOBS.find((m) => names.some((n) => n.includes(m)));
    if (mob) out.push({ slug: h.slug, mob });
  }
  return out;
}
