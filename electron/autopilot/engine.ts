// Motor de Autopilot por conta. Opera só com intenções oficiais do cliente (hunt.select,
// outland.tier, auto.set, shop.buy); não contorna VIP, limites ou rate limits do servidor.
import type { FarmReadingsForEngine, Reading, RouteDecision, RouteRow, TierEvidence } from '../../shared/farm';
import { FARM_LIMITS } from '../../shared/farm';
import type { AutopilotConfig, DecisionLog, EngineStatus, HuntMetric, HuntObjective } from '../../shared/types';
import { parseShop, stockOf, supplyKey } from '../automation/shop';
import { pacoteAutoSet } from '../automation/game-rules';
import { type HuntEntry, huntRequirement, parseHuntCatalog } from '../automation/pokedex';
import type { Catalogs, Dict, EstadoState, MetricsTracker } from '../pokeidle/protocol';
import {
  type FarmPlan, battleUseOf, normalizeObjectiveValue, normalizeShinyTargetId, objectivePt, planFarm, planRouteAllowed,
  priceBattleUseByKind, rareDropHunts, resolveTierFromCatalog, starterCandidates,
} from './farm-policy';
import type { HuntBrain, RankedHunt } from './hunt-brain';
import { computeRisk, objectiveValue, pickBestHuntSwitch, rankHunts, rankRoutesWith } from './ranking';
import { knownOutlandTier, LEVEL_MILESTONES, normalizeHunts, pickMetaCandidates, pickOutlandTier, playerLevel, seasonKey } from './routes-meta';

import {
  comparableXpFarm, outlandWinsXp, priorXpFarm, OUTLAND_ARRIVAL_MAX_MS, OUTLAND_TRIAL_MAX_MS, type ComparableXpFarm,
} from './outland-comparison';

export { normalizeFarmObjective, normalizeShinyTargetId } from './farm-policy';

export const DEFAULT_AUTOPILOT: AutopilotConfig = {
  mode: 'manual',
  starter: null,
  manageAuto: false,
  auto: { autoBallAteCapturar: true, autoBallSemParar: false, autoPotion: true, autoRevive: true, ballIds: [] },
  autoRestock: { enabled: false, minPotions: 20, minRevives: 5, qty: 50, maxGoldPerDay: 100000 },
  benchmarkSec: 90,
  lockMin: 10,
  cooldownSec: 10,
  quarantineMin: 30,
  wipesToQuarantine: 2,
  objective: 'xp',
};

export const HUNT_OBJECTIVES: readonly HuntObjective[] = ['xp', 'gold', 'shiny', 'drops'];
/** Objetivo válido; qualquer outra coisa (config antiga, IPC malformado) vira XP. */
export const normalizeObjective = (v: unknown): HuntObjective => normalizeObjectiveValue(v);
/** Dados mínimos (min) numa hunt para ela entrar na decisão do ranking. */
export const RANK_MIN_MINUTES = 2;
/** Reavaliação do ranking durante o lock. */
export const RANK_CHECK_MS = 60_000;

/** Quarentena anti-wipe: N wipes na mesma hunt dentro da janela → hunt bloqueada por `quarantineMs`. */
export class AntiWipe {
  private wipes = new Map<string, number[]>();
  private until = new Map<string, number>();
  constructor(
    private threshold = 2,
    private quarantineMs = 30 * 60_000,
    private windowMs = 30 * 60_000,
  ) {}

  configure(threshold: number, quarantineMs: number): void {
    this.threshold = threshold;
    this.quarantineMs = quarantineMs;
    this.windowMs = quarantineMs;
  }

  /** Registra wipe. Retorna true se a hunt entrou em quarentena agora. */
  record(slug: string, now: number): boolean {
    const list = (this.wipes.get(slug) ?? []).filter((t) => now - t <= this.windowMs);
    list.push(now);
    this.wipes.set(slug, list);
    if (list.length >= this.threshold) {
      this.until.set(slug, now + this.quarantineMs);
      this.wipes.set(slug, []);
      return true;
    }
    return false;
  }

  /** Tira a hunt do ranking até `until` (batalha parada). */
  block(slug: string, until: number): void {
    this.until.set(slug, Math.max(this.until.get(slug) ?? 0, until));
  }

  isQuarantined(slug: string, now: number): boolean {
    const u = this.until.get(slug);
    if (u === undefined) return false;
    if (now >= u) { this.until.delete(slug); return false; }
    return true;
  }

  list(now: number): { slug: string; until: number }[] {
    const out: { slug: string; until: number }[] = [];
    for (const [slug, until] of this.until) if (until > now) out.push({ slug, until });
    return out;
  }
}

export interface EngineDeps {
  send(msg: Dict): boolean;
  now(): number;
  getEstado(): EstadoState;
  getCatalogs(): Catalogs;
  metrics: MetricsTracker;
  log(d: DecisionLog): void;
  /** Trava de troca de hunt (mesma regra do cliente oficial); sem ela, troca direto. */
  huntLock?(): { ms: number; reason: 'combate' | 'troca' | null };
  /** Ouro ainda livre hoje para o reestoque (teto diário); sem ela, não há teto. */
  restockBudget?(): number;
  /** Registra ouro gasto no reestoque (confirmado pelo envio). */
  restockSpent?(gold: number): void;
  /** A Economia (electron/automation/economy.ts) está cuidando dos suprimentos: o reestoque daqui não compra. */
  economyOwnsRestock?(): boolean;
  /** Autopilot completo: hunt que o plano da Progressão manda seguir (captura ou gold); null = XP/h (benchmark / Outland). */
  route?(): { slug: string; reason: string } | null;
  /** Autopilot completo: duração mínima de um bloco do plano (min); o lock do benchmark não fica menor que isso. */
  planHoldMin?(): number;
  /** Time caindo no Centro com frequência (Economia, supply-brain): o porquê; null = o time aguenta. */
  struggling?(): string | null;
  /**
   * Cérebro de hunt (hunt-brain.ts): estima XP/h e risco de cada hunt para o ativo e guarda o que foi medido.
   * Pronto (catálogo de espécies e ativo conhecidos) → o benchmark mede só as candidatas dele e o teto de nível
   * sobe/desce com o time; ausente → o benchmark antigo (pickMetaCandidates).
   */
  brain?(): HuntBrain | null;
  /**
   * Leituras da visita compatíveis (F6): quando há leitura medida, sem amostra curta, para a hunt, ela manda sobre o
   * acumulado da sessão (a visita é a base; o acumulado global por slug é o legado). Ausente = comportamento antigo.
   */
  readings?(): FarmReadingsForEngine | null;
}

const RISK_ORDER = { low: 0, medium: 1, high: 2 } as const;
/** Pior de dois riscos (null = sem dados). */
const worstRisk = (a: HuntMetric['risk'], b: HuntMetric['risk']): HuntMetric['risk'] =>
  a === null ? b : b === null ? a : RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
/** Combate sem nocaute que libera subir o teto um degrau: o tempo de um lock inteiro (o dobro com o time caindo). */
export const STEP_UP_MIN_SHARE = 1;
export const STEP_UP_STRUGGLING_FACTOR = 2;
/** Um nocaute chega por vários caminhos (morte com wipe, evento wipe, chegada no Centro): conta uma vez nesta janela. */
export const WIPE_DEDUP_MS = 20_000;
/** Chegada no Centro só conta como nocaute se houve combate (XP ou abate) na hunt há no máximo isso. */
export const CENTRO_COMBAT_MS = 60_000;
/** Com o time caindo, o teto só desce mais um degrau com esta quantidade de nocautes no degrau dentro da janela. */
export const STEP_DOWN_WIPES = 2;
export const STEP_DOWN_WINDOW_MS = 30 * 60_000;

/** Com o time caindo, o benchmark só mede hunts até esta fração do nível do treinador. */
export const EASY_LEVEL_SHARE = 0.6;
/** Only explore within 20% of a recent, safe XP baseline. */
const XP_BENCHMARK_SHARE = 0.8;
export const easierLevel = (level: number): number => Math.max(1, Math.floor(level * EASY_LEVEL_SHARE));

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

const FIELD_WAIT_MS = [15_000, 30_000, 60_000];
export const CENTRO_RETRY_MS = 30_000;
export const CENTRO_LEAVE_AFTER_MS = 5_000;

/** Na praça do Centro Pokémon (onde o cliente mostra "Curar equipe"): noCentro e fora da casa/arena/torre/safári. */
export function naPracaDoCentro(estado: EstadoState): boolean {
  const e = estado as Dict;
  if (!e.noCentro) return false;
  const casa = isObj(e.casa) ? e.casa : null;
  const boss = isObj(e.boss) ? e.boss : null;
  const safari = isObj(e.safari) ? e.safari : null;
  return !casa?.dentro && !boss?.arena && !e.mistico && !safari?.dentro && !e.torre;
}

/** Lê estoque de poções/revives do estado (formato tolerante). `null` = desconhecido. */
export function readSupplies(estado: EstadoState): { potions: number | null; revives: number | null } {
  let potions: number | null = null;
  let revives: number | null = null;
  const scan = (o: Dict) => {
    for (const [k, v] of Object.entries(o)) {
      const qty = typeof v === 'number' ? v : isObj(v) && typeof v.qtd === 'number' ? v.qtd : null;
      if (qty === null) continue;
      if (/revive/i.test(k)) revives = (revives ?? 0) + qty;
      else if (/potion|po[cç][aã]o/i.test(k)) potions = (potions ?? 0) + qty;
    }
  };
  scan(estado);
  for (const key of ['inventario', 'itens', 'bag', 'mochila']) {
    const v = estado[key];
    if (isObj(v)) scan(v);
  }
  return { potions, revives };
}

type RouteMetric = HuntMetric & {
  grossGoldPerHour: number;
  consumablesPerHour: number | null;
  netGoldPerHour: number | null;
  netXpPerHour: number;
  costSource: 'battle' | 'inventory' | null;
  /** 'battle': soma do contador de abates; 'wallet': só ganhos da carteira (sem contador de batalha na sessão). */
  goldSource: 'battle' | 'wallet';
};

export class AutopilotEngine {
  private anti = new AntiWipe();
  private phase: EngineStatus['phase'] = 'idle';
  private huntSlug: string | null = null;
  private targetSlug: string | null = null;
  private lockUntil: number | null = null;
  private lastSwitch = -Infinity;
  private benchIdx = 0;
  private bench: Record<string, number> = {};
  private measureStart: number | null = null;
  private initialKills = 0;
  private initialXp = 0;
  private measurementKey: string | null | undefined;
  private tracker?: MetricsTracker;
  private attempts = new Map<string, { count: number; until: number }>();
  private season = '';
  private warning: string | null = null;
  private lastAutoSent = '';
  private lastOutlandSent: number | null = null;
  private lastRestock = 0;
  private lastWarnKey = '';
  /** Melhor rota do benchmark aguardando confirmação do campo. */
  private pendingLock: string | null = null;
  /** Outland pedida mas sem tier liberado: caça em hunt normal (mesma lógica do Meta Rush) até liberar. */
  private outlandFallback = false;
  private fallbackNote: string | null = null;
  /** Autopilot completo: hunt do plano sendo seguida (captura/gold). */
  private routeSlug: string | null = null;
  /** Último centro.curar / hunt.select de saída do Centro (ms). */
  private lastHeal = 0;
  private lastLeave = 0;
  private inCentro = false;
  /** Benchmark em hunts mais fáceis porque o time está caindo no Centro. */
  private easy = false;
  /** Acumulado por hunt desde que o app abriu: mortes (wipes) e o que rendeu em cada minuto nela. */
  private huntDeaths = new Map<string, number>();
  private battleCost: number | null = null;
  private unpriced = 0;
  private huntTotals = new Map<string, { xp: number; gold: number; cost: number; source: RouteMetric['costSource']; costGap: boolean; goldSource: RouteMetric['goldSource']; kills: number; shinies: number; ms: number }>();
  private lastSample: { at: number; xp: number; kills: number; shinies: number; gold: number; wallet: number | null; cost: number | null; unpriced: number; stock: Map<string, number> } | null = null;
  private lastRankCheck = 0;
  /** Início do bloco travado (para medir o bloco inteiro e guardar no cérebro). */
  private lockMark: { slug: string; kills: number; xp: number; ms: number; deaths: number } | null = null;
  private lastCandKey = '';
  /** Candidatas do cérebro congeladas durante a rodada de benchmark (a escala muda a cada medição). */
  private roundCands: string[] | null = null;
  /** Último nocaute contado (dedup) e o último combate real visto (XP ou abate). */
  private lastWipeAt = -Infinity;
  private lastCombatAt = -Infinity;
  /** Nocautes reais recentes com o nível da hunt (para descer o teto só com nocaute repetido). */
  private koLog: { at: number; level: number }[] = [];
  /** Tier da Outland confirmado pelo servidor (eco); o enviado fica em lastOutlandSent e nunca conta como aplicado. */
  private confirmedTier: number | null = null;
  /** Referência do catálogo de hunts visto por último (catálogo novo revalida o destino pendente). */
  private huntsRef: unknown = undefined;
  private huntCache: { raw: unknown; list: HuntEntry[] } | null = null;
  private lastPlan: FarmPlan | null = null;
  private purchaseGoal = false;
  private strategicObjective: HuntObjective | null = null;

  setStrategicObjective(objective: HuntObjective | null): void {
    if (objective === this.strategicObjective) return;
    this.strategicObjective = objective;
    this.outlandTrial = null;
    this.closeLock();
    this.resetPhase();
  }

  canTryOutland(): boolean {
    const { level, tier } = this.outlandNow(this.deps.getEstado());
    return tier !== null && !!this.outlandCandidate(level, this.deps.now());
  }
  private outlandTrial: {
    baseline: ComparableXpFarm; from: string; to: string; tier: number; season: string;
    nextUnlock: number | undefined; startedAt: number; arrivedAt: number | null; won: boolean;
  } | null = null;
  private testedOutland = new Set<number>();

  setPurchaseGoalActive(active: boolean): void {
    if (this.purchaseGoal === active) return;
    this.purchaseGoal = active;
    if (active) this.outlandTrial = null;
    this.revalidatePending(active ? 'meta de compra ativa' : 'objetivo da conta retomado');
  }

  constructor(private deps: EngineDeps, private cfg: AutopilotConfig) {
    this.applyAntiCfg();
  }

  setConfig(cfg: AutopilotConfig): void {
    const modeChanged = cfg.mode !== this.cfg.mode;
    const objChanged = normalizeObjectiveValue(cfg.objective) !== normalizeObjective(this.cfg.objective) || this.targetOf(cfg) !== this.shinyTarget;
    this.cfg = cfg;
    this.applyAntiCfg();
    if (modeChanged || objChanged) this.outlandTrial = null;
    if (modeChanged) this.resetPhase();
    else if (objChanged) this.revalidatePending(`objetivo agora ${objectivePt(this.objective)}${this.shinyTarget !== null ? ` (alvo #${this.shinyTarget})` : ''}`);
    this.lastAutoSent = '';
  }

  /**
   * Destino pendente (pedido de troca ainda sem campo.init, rodada de benchmark) foi escolhido por outro objetivo,
   * catálogo ou teto: reavalia. A trava válida (bloco em andamento numa hunt permitida e no catálogo) fica; a
   * reavaliação do lock decide com o objetivo novo e o ganho mínimo.
   */
  private revalidatePending(why: string): void {
    if (this.phase === 'locked' && this.targetSlug && this.allowed(this.targetSlug) && this.inCatalog(this.targetSlug)) {
      this.lastRankCheck = 0;
      this.log('info', `${why[0].toUpperCase()}${why.slice(1)}: trava em ${this.targetSlug} continua válida; reavalio com o novo critério.`);
      return;
    }
    if (this.phase === 'route' || this.phase === 'outland') return;
    const had = this.pendingLock ?? this.targetSlug;
    this.pendingLock = null;
    this.targetSlug = null;
    this.roundCands = null;
    this.benchIdx = 0;
    this.bench = {};
    this.measureStart = null;
    this.lockUntil = null;
    this.lastCandKey = '';
    if (this.phase === 'locked') { this.closeLock(); this.phase = 'benchmarking'; }
    if (had) this.log('info', `${why[0].toUpperCase()}${why.slice(1)}: destino pendente ${had} reavaliado.`);
  }

  private hunts(): HuntEntry[] {
    const raw = this.deps.getCatalogs().hunts;
    if (!this.huntCache || this.huntCache.raw !== raw) this.huntCache = { raw, list: parseHuntCatalog(raw) };
    return this.huntCache.list;
  }

  /** Slug existe no catálogo atual. Sem catálogo nenhum, não há como provar: só o que já foi confirmado em campo. */
  private inCatalog(slug: string): boolean {
    const list = normalizeHunts(this.deps.getCatalogs().hunts);
    return list.length ? list.some((h) => h.slug === slug) : slug === this.huntSlug;
  }

  private targetOf(cfg: AutopilotConfig): number | null {
    return normalizeObjectiveValue(cfg.objective) === 'shiny' ? normalizeShinyTargetId(cfg.shinyTargetId) : null;
  }

  /** Espécie-alvo do shiny (só com objetivo shiny). */
  private get shinyTarget(): number | null { return this.strategicObjective ? null : this.targetOf(this.cfg); }

  private applyAntiCfg(): void {
    this.anti.configure(this.cfg.wipesToQuarantine, this.cfg.quarantineMin * 60_000);
  }

  private resetPhase(): void {
    this.phase = this.cfg.mode === 'meta-rush' || this.cfg.mode === 'full' ? 'benchmarking' : this.cfg.mode === 'outland-farm' ? 'outland' : 'idle';
    this.routeSlug = null;
    this.benchIdx = 0;
    this.bench = {};
    this.measureStart = null;
    this.lockUntil = null;
    this.targetSlug = null;
    this.warning = null;
    this.lastOutlandSent = null;
    this.pendingLock = null;
    if (this.cfg.mode !== 'outland-farm') {
      this.outlandFallback = false;
      this.fallbackNote = null;
    } else if (this.outlandFallback) this.phase = 'benchmarking';
    this.closeLock();
    this.lastCandKey = '';
    this.roundCands = null;
  }

  /** Cérebro pronto para decidir (null = benchmark antigo). */
  private smartBrain(): HuntBrain | null {
    const b = this.deps.brain?.() ?? null;
    return b && b.ready() ? b : null;
  }

  /**
   * Fecha o bloco travado: guarda no cérebro o XP/h e os nocautes medidos nele (mínimo 1 min, ou qualquer
   * duração se houve nocaute). Retorna o que mediu.
   */
  private closeLock(): { slug: string; minutes: number; deaths: number } | null {
    const m = this.lockMark;
    this.lockMark = null;
    const brain = m ? this.smartBrain() : null;
    if (!m || !brain || brain.measurementKey() !== this.measurementKey) return null;
    const t = this.huntTotals.get(m.slug);
    const ms = t ? t.ms - m.ms : 0;
    const deaths = (this.huntDeaths.get(m.slug) ?? 0) - m.deaths;
    if (ms < 60_000 && deaths <= 0) return null;
    const minutes = Math.max(0.5, ms / 60_000);
    const xph = t && ms > 0 ? (t.xp - m.xp) / (ms / 3_600_000) : 0;
    const kills = (t?.kills ?? 0) - m.kills;
    brain.record(m.slug, xph, minutes, deaths, kills > 0 && ms > 0 ? kills * 3_600_000 / ms : undefined);
    return { slug: m.slug, minutes, deaths };
  }

  private markLock(slug: string | null): void {
    if (!slug) { this.lockMark = null; return; }
    const t = this.huntTotals.get(slug);
    this.lockMark = { slug, kills: t?.kills ?? 0, xp: t?.xp ?? 0, ms: t?.ms ?? 0, deaths: this.huntDeaths.get(slug) ?? 0 };
  }

  private enterLock(now: number, slug: string | null): void {
    this.closeLock();
    this.phase = 'locked';
    // Autopilot completo: o lock acompanha o bloco do plano (não troca a cada 10 min).
    const min = this.cfg.mode === 'full' ? Math.max(this.cfg.lockMin, this.deps.planHoldMin?.() ?? 0) : this.cfg.lockMin;
    this.lockUntil = now + min * 60_000;
    this.pendingLock = null;
    this.targetSlug = slug;
    this.measureStart = null;
    this.markLock(slug);
    this.log('lock', `Melhor rota: ${slug}. Lock de ${min} min até ${new Date(this.lockUntil).toISOString()}`);
  }

  private allowed(slug: string): boolean {
    if (this.isQuarantined(slug)) return false;
    const brain = this.deps.brain?.();
    if (brain?.ceiling == null) return true;
    return brain.rank().some(r => r.slug === slug);
  }

  private requestLock(slug: string, reason: string): void {
    if (this.huntSlug === slug) { this.enterLock(this.deps.now(), slug); return; }
    this.closeLock();
    this.phase = 'benchmarking';
    this.lockUntil = null;
    this.pendingLock = slug;
    this.switchHunt(slug, reason);
  }

  private log(kind: DecisionLog['kind'], message: string): void {
    this.deps.log({ ts: this.deps.now(), kind, message });
  }

  private warnOnce(key: string, message: string): void {
    this.warning = message;
    if (this.lastWarnKey !== key) { this.lastWarnKey = key; this.log('warn', message); }
  }

  private beginMeasurement(now: number): void {
    this.initialKills = this.deps.metrics.kills;
    this.initialXp = this.deps.metrics.xpTotal;
    this.measureStart = now;
  }

  /** O runtime pode sinalizar a queda de imediato. A troca de tracker também interrompe a janela. */
  onDisconnect(): void {
    this.outlandTrial = null;
    this.lockMark = null;
    this.huntSlug = null;
    this.lastSample = null;
    this.lastCombatAt = -Infinity;
    this.tracker = undefined;
    this.resetPhase();
  }

  private checkWindow(now: number, estado: EstadoState): void {
    const m = this.deps.metrics;
    const brain = this.deps.brain?.();
    const key = brain ? brain.measurementKey() : String(estado.activeId ?? '');
    if (this.tracker && this.tracker !== m) {
      // Um tracker novo no instante da chegada não contém tempo da sessão anterior.
      if (this.measureStart === m.startedAt && !this.lockMark) {
        this.initialKills = 0;
        this.initialXp = 0;
        this.lastSample = null;
      } else this.onDisconnect();
    } else if (this.lastSample && now - this.lastSample.at > 60_000) {
      this.lockMark = null;
      this.lastSample = null;
      this.resetPhase();
    }
    if (this.measurementKey !== undefined && this.measurementKey !== key) {
      this.lockMark = null;
      this.lastSample = null;
      this.huntTotals.clear();
      this.huntDeaths.clear();
      this.resetPhase();
    }
    this.measurementKey = key;
    this.tracker = m;
  }

  /** `campo.init` confirmou a hunt atual. */
  onHuntChanged(slug: string): void {
    const now = this.deps.now();
    this.checkWindow(now, this.deps.getEstado());
    if (this.huntSlug !== slug) {
      if (this.lastSample && !this.inCentro) this.sample(now, this.deps.getEstado());
      this.lastSample = null;
      this.measureStart = null;
      if (this.phase === 'locked') this.resetPhase();
    }
    this.huntSlug = slug;
    if (!this.lastSample) this.sample(now, this.deps.getEstado());
    this.attempts.delete(slug);
    if (this.targetSlug !== slug) return;
    if (this.pendingLock === slug) {
      if (this.allowed(slug)) this.enterLock(now, slug);
      else this.resetPhase();
      return;
    }
    if (this.phase === 'benchmarking' && this.measureStart === null) this.beginMeasurement(now);
  }

  /**
   * Wipe observado na hunt atual. O mesmo nocaute chega pelo evento de morte com wipe, pelo evento wipe e pela
   * chegada no Centro: conta uma vez só (antes contava em dobro, e dois "nocautes" punham a hunt em quarentena e
   * desciam o teto dois degraus).
   */
  onWipe(): void {
    const now = this.deps.now();
    if (now - this.lastWipeAt < WIPE_DEDUP_MS) return;
    this.checkWindow(now, this.deps.getEstado());
    this.lastWipeAt = now;
    this.measureStart = null;
    const slug = this.huntSlug;
    if (slug) this.huntDeaths.set(slug, (this.huntDeaths.get(slug) ?? 0) + 1);
    if (slug && this.outlandTrial?.to === slug) this.endOutlandTrial('Nocaute durante a comparação da Outland.');
    if (!slug || this.cfg.mode === 'manual') return;
    this.brainWipe(slug);
    if (this.anti.record(slug, now)) {
      this.log('quarantine', `Hunt ${slug} em quarentena por ${this.cfg.quarantineMin} min (${this.cfg.wipesToQuarantine} wipes)`);
    }
  }

  /**
   * Nocaute com o cérebro ligado: o bloco até aqui vai para a memória com o nocaute (a hunt fica arriscada para
   * esse pokémon) e, se o time já está caindo no Centro e é o segundo nocaute no degrau em 30 min, o teto desce
   * mais um degrau abaixo dessa hunt.
   */
  private brainWipe(slug: string): void {
    const brain = this.smartBrain();
    if (!brain) return;
    if (this.lockMark?.slug === slug) { this.closeLock(); this.markLock(slug); }
    else brain.record(slug, 0, 0.5, 1);
    const level = brain.estimate(slug)?.level ?? null;
    if (level === null) return;
    const now = this.deps.now();
    this.koLog = [...this.koLog.filter((k) => now - k.at <= STEP_DOWN_WINDOW_MS), { at: now, level }];
    const cap = brain.ceiling;
    if (!this.easy || (cap !== null && level < cap)) return;
    // Um nocaute só não prova que o degrau é forte demais (pode ser falta de revive ou troca de ativo): desce com
    // STEP_DOWN_WIPES nocautes no degrau (ou acima) dentro da janela.
    const n = this.koLog.filter((k) => k.level >= level).length;
    if (n < STEP_DOWN_WIPES) {
      this.log('info', `Nocaute em ${slug} (Nv ${level}) com o time caindo: ${n}/${STEP_DOWN_WIPES} em ${STEP_DOWN_WINDOW_MS / 60_000} min; o teto${cap !== null ? ` (Nv ${cap})` : ''} só desce no próximo.`);
      return;
    }
    const next = brain.stepDown(level, `${n} nocautes em hunt Nv ${level}+ em ${STEP_DOWN_WINDOW_MS / 60_000} min com o time caindo`);
    this.koLog = [];
    if (next === null || next === cap) return;
    this.resetPhase();
    this.log('info', `${n} nocautes em hunt Nv ${level}+ (último em ${slug}) com o time caindo: teto das hunts desce para Nv ${next}.`);
  }

  isQuarantined(slug: string): boolean { return this.anti.isQuarantined(slug, this.deps.now()); }

  /** Pode trocar de hunt sozinho (a recuperação de batalha parada usa): modo automático e fora da Outland. */
  get canSwitch(): boolean { return this.cfg.mode !== 'manual' && this.phase !== 'outland'; }

  /**
   * Batalha parada na hunt atual: ela sai do ranking por `ms` e o próximo tick escolhe outra (o plano também cai
   * para o XP/h, porque a rota não vale em hunt de quarentena).
   */
  onStall(slug: string, ms: number, idleMin: number): void {
    const now = this.deps.now();
    this.anti.block(slug, now + ms);
    this.attempts.delete(slug);
    this.log('quarantine', `Hunt ${slug} parada há ${idleMin} min sem XP: fora do ranking por ${Math.round(ms / 60_000)} min, trocando de hunt.`);
  }

  private get objective(): HuntObjective { return this.purchaseGoal ? 'gold' : this.strategicObjective ?? normalizeObjective(this.cfg.objective); }

  /** Objetivo que ordena as hunts agora: drops sem Outland liberada espera em hunt normal pelo XP. */
  private get rankObjective(): HuntObjective { return this.lastPlan?.effective ?? this.objective; }

  /** Nível do treinador e maior tier de Outland liberado (estado limita o catálogo). */
  private outlandNow(estado: EstadoState): { level: number; tier: number | null; stateMax: number | null } {
    const level = playerLevel(estado);
    const stateMax = typeof estado.outlandMax === 'number' ? estado.outlandMax : typeof estado.outlandLiberado === 'number' ? estado.outlandLiberado : null;
    return { level, tier: pickOutlandTier(level, this.deps.getCatalogs().outlandTiers, stateMax), stateMax };
  }

  /** A política (modo × objetivo × Outland) deste instante; a mesma que decision() e o ranking usam. */
  private plan(estado: EstadoState, planRoute = false): FarmPlan {
    const o = this.outlandNow(estado);
    this.lastPlan = planFarm({ mode: this.cfg.mode, objective: this.objective, trainerLevel: o.level || null, outlandTier: o.tier, planRoute });
    return this.lastPlan;
  }

  private planNoteKey = '';
  private planNote: string | null = null;
  /** Bloqueio do objetivo (drops abaixo de 150 / sem liberação): uma linha no log e o motivo no status. */
  private notePlan(plan: FarmPlan): void {
    const note = plan.block && plan.arena === 'regular' && this.cfg.mode !== 'outland-farm' ? plan.block.reason : null;
    this.planNote = note;
    const key = note ?? '';
    if (key !== this.planNoteKey) { this.planNoteKey = key; if (note) this.log('info', note); }
  }

  /**
   * Conflito de modo e objetivo (Outland + shiny): suspende a seleção, pede ajuste do modo e não mexe em permissão
   * nem em automação. Nenhum hunt.select/outland.tier sai enquanto durar.
   */
  private suspendConflict(plan: FarmPlan): void {
    if (this.phase !== 'idle' || this.targetSlug || this.pendingLock) {
      this.closeLock();
      this.phase = 'idle';
      this.targetSlug = null;
      this.pendingLock = null;
      this.lockUntil = null;
      this.measureStart = null;
      this.roundCands = null;
    }
    this.warnOnce('objective-conflict', plan.block?.reason ?? 'Objetivo incompatível com o modo: ajuste o modo.');
  }

  /** Rota do plano utilizável: no catálogo, fora de quarentena/teto e compatível com o objetivo (shiny fora da Outland). */
  private routeUsable(slug: string): boolean {
    if (!this.inCatalog(slug) || !this.allowed(slug)) return false;
    const area = this.hunts().find((h) => h.slug === slug)?.area ?? null;
    return planRouteAllowed(this.objective, area);
  }

  /** Catálogo de hunts novo: destino pendente que sumiu dele é reavaliado (a trava válida fica). */
  private checkCatalog(): void {
    const raw = this.deps.getCatalogs().hunts;
    if (this.huntsRef === undefined) { this.huntsRef = raw; return; }
    if (raw === this.huntsRef) return;
    this.huntsRef = raw;
    const gone = [this.pendingLock, this.targetSlug].filter((s): s is string => !!s && !this.inCatalog(s));
    if (gone.length) {
      if (this.phase === 'locked') this.resetPhase();
      this.revalidatePending(`catálogo de hunts mudou (${gone.join(', ')} saiu)`);
    }
  }

  /**
   * Adaptador para o runtime: só cobra uso, inclusive quando a compra repõe o estoque no mesmo tick. O preço vem de
   * priceBattleUse (farm-policy), a mesma função pura que o FarmRecorder usa: cada uso é cobrado uma vez, aqui.
   */
  onBattle(msg: Dict): void {
    if (!Array.isArray(msg.ev)) return;
    this.battleCost ??= 0;
    const use = battleUseOf(msg);
    if (!use.balls.length && !use.potions.length && !use.revives.length) return;
    const shop = parseShop(this.deps.getCatalogs());
    const prices = (kind: 'ball' | 'item') => Object.fromEntries(shop.filter((x) => x.kind === kind).map((x) => [x.id, x.price > 0 ? x.price : null]));
    const cost = priceBattleUseByKind(use, prices('ball'), prices('item'));
    for (const f of [cost.ball, cost.heal, cost.revive]) {
      if (f.unknownCost) this.unpriced += f.units.value ?? 1;
      else this.battleCost += f.cost ?? 0;
    }
  }

  /** Eco do servidor com o tier aplicado na Outland (F6 liga ao estado). null = saiu da Outland ou sem eco. */
  onOutlandTier(tier: number | null): void {
    this.confirmedTier = typeof tier === 'number' && Number.isInteger(tier) && tier > 0 ? tier : null;
  }

  /** O contador já soma ouro e loot. Sem eventos de uso, estima custo por baixas no estoque. */
  private sample(now: number, estado: EstadoState): void {
    const m = this.deps.metrics;
    const shop = this.battleCost === null ? parseShop(this.deps.getCatalogs()) : [];
    const stock = new Map(shop.filter(e => e.price > 0 && isObj(e.kind === 'ball' ? estado.balls : estado.items))
      .map(e => [supplyKey(e), stockOf(estado, e)]));
    const wallet = Number((estado as Dict).gold);
    const cur = { at: now, xp: m.xpTotal, kills: m.kills, shinies: m.shinies, gold: m.goldTotal,
      wallet: Number.isFinite(wallet) ? wallet : null, cost: this.battleCost, unpriced: this.unpriced, stock };
    const prev = this.lastSample;
    this.lastSample = cur;
    if (prev && (cur.xp > prev.xp || cur.kills > prev.kills)) this.lastCombatAt = now;
    const slug = this.huntSlug;
    const dt = prev ? now - prev.at : 0;
    if (!prev || !slug || dt <= 0 || dt > 60_000) return; // sem base, sem hunt ou buraco (offline/pausa)
    const source = cur.unpriced !== prev.unpriced ? null : cur.cost !== null ? 'battle' : stock.size && prev.stock.size ? 'inventory' : null;
    const t = this.huntTotals.get(slug) ?? { xp: 0, gold: 0, kills: 0, shinies: 0, ms: 0, cost: 0, source, costGap: false, goldSource: 'battle' };
    // Um intervalo sem preço conhecido deixa o custo da rota desconhecido; trocar de estoque para eventos não.
    if (source === null) t.costGap = true;
    else if (t.source !== 'battle') t.source = source;
    if (cur.cost !== null) t.cost += cur.cost - (prev.cost ?? 0);
    else for (const item of shop) {
      const key = supplyKey(item);
      const before = prev.stock.get(key);
      const after = stock.get(key);
      if (before !== undefined && after !== undefined) t.cost += Math.max(0, before - after) * item.price;
    }
    t.ms += dt;
    t.xp += Math.max(0, cur.xp - prev.xp);
    t.kills += Math.max(0, cur.kills - prev.kills);
    t.shinies += Math.max(0, cur.shinies - prev.shinies);
    // Contador de batalha (ouro + loot por abate): venda, compra e repasse da carteira não entram.
    // Sessão sem nenhum abate contado (protocolo sem eventos de morte) cai no ganho da carteira, marcado.
    if (m.kills > 0 || m.goldTotal > 0) t.gold += Math.max(0, cur.gold - prev.gold);
    else if (cur.wallet !== null && prev.wallet !== null) { t.gold += Math.max(0, cur.wallet - prev.wallet); t.goldSource = 'wallet'; }
    this.huntTotals.set(slug, t);
  }

  /** Métricas acumuladas de uma hunt (`xpOverride`: XP/h medido no benchmark). Sem dados → null. */
  private metricOf(slug: string, xpOverride?: number): RouteMetric | null {
    const t = this.huntTotals.get(slug);
    const deaths = this.huntDeaths.get(slug) ?? 0;
    const minutes = t ? t.ms / 60_000 : 0;
    const visit = this.visitReading(slug);
    if (!t && xpOverride === undefined && !visit) return null;
    const h = t && t.ms > 0 ? t.ms / 3_600_000 : 0;
    const per = (v: number) => (h > 0 ? Math.round(v / h) : 0);
    const deathsPerHour = h > 0 ? Math.round((deaths / h) * 10) / 10 : 0;
    const deathCost = this.deps.brain?.()?.deathCost() ?? 0;
    if (visit) {
      // Leitura da visita (F6): mesma conta para todos os objetivos; o XP já vem líquido de desmaios uma vez só.
      return {
        slug, xpPerHour: visit.xp, netXpPerHour: visit.netXp, goldPerHour: visit.gold ?? 0, grossGoldPerHour: visit.gold ?? 0,
        consumablesPerHour: visit.gold !== null && visit.netGold !== null ? visit.gold - visit.netGold : null,
        netGoldPerHour: visit.netGold, costSource: visit.netGold !== null ? 'battle' : null, goldSource: 'battle',
        killsPerHour: visit.kills, shinies: t?.shinies ?? 0, deaths, deathsPerHour,
        minutes: Math.max(Math.round(minutes * 10) / 10, RANK_MIN_MINUTES), risk: computeRisk(deathsPerHour, Math.max(minutes, RANK_MIN_MINUTES)),
      };
    }
    return {
      slug,
      xpPerHour: xpOverride ?? per(t?.xp ?? 0),
      // Benchmark: o XP/h medido na janela (sem nocaute nela) menos a penalidade dos desmaios já vistos na hunt.
      netXpPerHour: xpOverride !== undefined ? Math.round(xpOverride - deathsPerHour * deathCost) : per((t?.xp ?? 0) - deaths * deathCost),
      goldPerHour: per(t?.gold ?? 0),
      grossGoldPerHour: per(t?.gold ?? 0),
      consumablesPerHour: t?.source && !t.costGap ? per(t.cost) : null,
      netGoldPerHour: t?.source && !t.costGap ? per(t.gold - t.cost) : null,
      costSource: t?.source && !t.costGap ? t.source : null,
      goldSource: t?.goldSource ?? 'battle',
      killsPerHour: per(t?.kills ?? 0),
      shinies: t?.shinies ?? 0,
      deaths,
      deathsPerHour,
      minutes: Math.round(minutes * 10) / 10,
      risk: computeRisk(deathsPerHour, minutes),
    };
  }

  /** Leitura compatível da visita para a hunt (F6). Amostra curta ou leitura indisponível não entram. */
  private visitReading(slug: string): { xp: number; netXp: number; gold: number | null; netGold: number | null; kills: number } | null {
    const r = this.deps.readings?.()?.current(slug) ?? null;
    if (!r || r.shortSample) return null;
    const v = (x: Reading): number | null => (x.status !== 'unavailable' && x.value !== null && Number.isFinite(x.value) ? x.value : null);
    const xp = v(r.xpPerHour);
    const kills = v(r.killsPerHour);
    if (xp === null || kills === null) return null;
    return { xp, netXp: v(r.netXpPerHour) ?? xp, gold: v(r.goldPerHour), netGold: v(r.netGoldPerHour), kills };
  }

  /** Candidatas com dados suficientes para o objetivo. No XP, o benchmark vale (e basta). */
  private rankable(cands: string[], useBench: boolean): HuntMetric[] {
    const out: HuntMetric[] = [];
    for (const slug of cands) {
      const bench = useBench && this.rankObjective === 'xp' ? this.bench[slug] : undefined;
      const m = this.metricOf(slug, bench);
      if (m && (bench !== undefined || m.minutes >= RANK_MIN_MINUTES)) out.push(m);
    }
    return out;
  }

  /**
   * Melhor hunt pelo objetivo (mesma regra do pickSmart: valor conhecido, risco alto fora); se nenhuma tiver valor
   * conhecido e seguro, a de menor taxa de mortes entre as medidas. Só devolve candidatas do catálogo.
   */
  private pickBest(cands: string[]): string | null {
    const list = this.rankable(cands, true);
    if (!list.length) return this.bestKnown(cands);
    const best = pickBestHuntSwitch(list, this.rankObjective, null);
    if (best) return best;
    return [...list].sort((a, b) => a.deathsPerHour - b.deathsPerHour)[0].slug;
  }

  /** Durante o lock: sai da hunt atual só se estiver em risco alto ou se outra render ≥ 10% mais no objetivo. */
  private maybeRankSwitch(now: number, cands: string[]): void {
    if (now - this.lastRankCheck < RANK_CHECK_MS) return;
    this.lastRankCheck = now;
    const cur = this.huntSlug;
    if (!cur) return;
    const list = this.rankable(cands, false);
    if (!list.some((h) => h.slug === cur)) return;
    const slug = pickBestHuntSwitch(list, this.rankObjective, cur);
    if (!slug || slug === cur || !cands.includes(slug)) return;
    const from = list.find((h) => h.slug === cur);
    this.requestLock(slug, `ranking ${this.rankObjective}${from?.risk === 'high' ? ': risco alto na atual' : ': ganho ≥ 10%'}`);
  }

  private switchHunt(slug: string, reason: string): boolean {
    const now = this.deps.now();
    let prior = this.attempts.get(slug);
    // Pedido abandonado há mais de 2 min (outra rota venceu): o orçamento recomeça.
    if (prior && prior.count < FIELD_WAIT_MS.length && now - prior.until > 120_000) { this.attempts.delete(slug); prior = undefined; }
    if (this.anti.isQuarantined(slug, now) || (prior && (now < prior.until || prior.count >= FIELD_WAIT_MS.length))) return false;
    if (now - this.lastSwitch < this.cfg.cooldownSec * 1000) return false; // cooldown vale até para troca forçada
    const lock = this.deps.huntLock?.();
    if (lock && lock.ms > 0) {
      // O servidor recusaria (trava de combate/troca): espera e tenta no próximo tick depois da trava.
      this.warnOnce(`hunt-lock:${slug}`, `Troca para ${slug} aguardando ${lock.reason === 'troca' ? 'liberar a troca de hunt' : 'fim do combate'} (${Math.ceil(lock.ms / 1000)}s)`);
      return false;
    }
    if (!this.deps.send({ t: 'hunt.select', slug })) return false;
    this.lastSwitch = now;
    const count = (prior?.count ?? 0) + 1;
    this.attempts.set(slug, { count, until: now + FIELD_WAIT_MS[count - 1] });
    this.targetSlug = slug;
    this.measureStart = null;
    this.log('switch', `hunt.select → ${slug} (${reason})`);
    return true;
  }

  /** Chamar ~1×/s (ou a cada mudança relevante). */
  tick(): void {
    const now = this.deps.now();
    const estado = this.deps.getEstado();
    this.checkWindow(now, estado);
    if (!naPracaDoCentro(estado)) this.sample(now, estado);
    else this.lastSample = null;
    // No Autopilot completo a Progressão é dona dos campos de bola do auto.set (captura por alvo).
    if (this.cfg.mode !== 'full') this.maybeSendAuto(estado);
    const route = this.cfg.mode === 'full' && !this.purchaseGoal && !this.strategicObjective ? this.deps.route?.() ?? null : null;
    const plan = this.plan(estado, route !== null);
    // Manual só recomenda (decision()); escolher objetivo nunca liga automação.
    if (this.cfg.mode === 'manual') { this.phase = 'idle'; return; }
    if (plan.arena === 'none') { this.suspendConflict(plan); return; }
    if (this.lastWarnKey === 'objective-conflict') { this.lastWarnKey = ''; this.warning = null; }
    this.notePlan(plan);
    if (this.phase === 'idle') this.resetPhase();
    this.checkCatalog();
    for (const [pending, attempt] of this.attempts) {
      if (now < attempt.until || attempt.count < FIELD_WAIT_MS.length || (this.deps.huntLock?.().ms ?? 0) > 0) continue;
      this.attempts.delete(pending);
      this.anti.block(pending, now + Math.max(1, this.cfg.quarantineMin) * 60_000);
      this.log('quarantine', `Hunt ${pending} suspensa após ${attempt.count} envios sem campo.init. Reavaliando rotas.`);
      if (pending === this.targetSlug) this.resetPhase();
    }
    if (this.tickCentro(now, estado)) return;
    if (this.cfg.mode === 'meta-rush') {
      if (plan.arena === 'outland') this.tickOutland(now, estado);
      else if (!this.tickOutlandComparison(now, estado)) { this.leaveOutlandPhase(); this.tickMeta(now, estado); }
    } else if (this.cfg.mode === 'full') this.tickFull(now, estado, plan, route);
    else this.tickOutland(now, estado);
  }

  /** Objetivo saiu da Outland (ex.: drops → XP): volta ao benchmark das hunts comuns, sem tier pendente. */
  private leaveOutlandPhase(): void {
    if (this.phase !== 'outland') return;
    this.phase = 'benchmarking';
    this.lastOutlandSent = null;
    this.benchIdx = 0;
    this.bench = {};
    this.measureStart = null;
    this.targetSlug = null;
  }

  /**
   * Autopilot completo: segue o bloco autorizado da Progressão (captura/gold) quando houver, com precedência sobre o
   * objetivo; senão o objetivo da conta: drops vai à maior tier liberada da Outland, XP/ouro/shiny ficam no benchmark
   * das hunts comuns (a Outland não é imposta). Shiny nunca segue rota em Outland.
   */
  private tickFull(now: number, estado: EstadoState, plan: FarmPlan, route: { slug: string; reason: string } | null): void {
    if (route && !this.routeUsable(route.slug) && this.allowed(route.slug)) {
      this.warnOnce(`plan-refused:${route.slug}`, this.inCatalog(route.slug)
        ? `Plano pediu ${route.slug}, incompatível com o objetivo ${objectivePt(this.objective)} (shiny não vale na Outland): sigo o objetivo.`
        : `Plano pediu ${route.slug}, fora do catálogo de hunts: não envio destino desconhecido.`);
    }
    if (route && this.routeUsable(route.slug)) {
      if (this.routeSlug !== route.slug) {
        this.routeSlug = route.slug;
        this.phase = 'route';
        this.targetSlug = route.slug;
        this.lockUntil = null;
        this.pendingLock = null;
        this.closeLock();
        this.log('info', `Plano: ${route.reason} em ${route.slug} (bloco da Progressão tem precedência sobre o objetivo ${objectivePt(this.objective)})`);
      }
      this.warning = null;
      if (this.huntSlug === route.slug) return;
      this.switchHunt(route.slug, route.reason);
      return;
    }
    if (this.routeSlug !== null) {
      // Saiu de um bloco de captura/gold: volta para o XP/h do zero (mede de novo, sem reenviar a hunt antiga).
      this.routeSlug = null;
      this.phase = 'benchmarking';
      this.benchIdx = 0;
      this.bench = {};
      this.measureStart = null;
      this.targetSlug = null;
      this.lockUntil = null;
    }
    if (plan.arena === 'outland') this.tickOutland(now, estado);
    else {
      if (this.phase === 'route') this.phase = 'benchmarking';
      this.leaveOutlandPhase();
      this.tickMeta(now, estado);
    }
  }

  /**
   * Time parado no Centro Pokémon (depois de um wipe ou de ir curar): no jogo, curar é o botão "Curar equipe"
   * (centro.curar) e sair é escolher a hunt de novo (hunt.select). Sem isso a conta fica no Centro sem batalhar.
   * Retorna true enquanto está cuidando disso (o resto do tick espera; o benchmark não mede tempo no Centro).
   */
  private tickCentro(now: number, estado: EstadoState): boolean {
    if (!naPracaDoCentro(estado)) { this.inCentro = false; return false; }
    // Caiu no Centro vindo de uma hunt com combate há pouco = o time desmaiou: conta como wipe (uma vez, junto com o
    // evento do jogo). Ida ao Centro sem combate real (voltou de outra tela, troca de ativo, sessão reaberta) não conta.
    if (!this.inCentro && this.huntSlug && now - this.lastCombatAt <= CENTRO_COMBAT_MS) this.onWipe();
    this.inCentro = true;
    this.measureStart = null;
    if (now - this.lastHeal >= CENTRO_RETRY_MS) {
      if (this.deps.send({ t: 'centro.curar' })) {
        this.lastHeal = now;
        this.log('info', 'Time no Centro Pokémon: curando a equipe');
      }
      return true;
    }
    // Curou (ou tentou) há alguns segundos e ainda está no Centro: volta para a hunt.
    const slug = this.routeSlug ?? this.targetSlug ?? this.huntSlug ?? this.pendingLock;
    if (now - this.lastHeal >= CENTRO_LEAVE_AFTER_MS && now - this.lastLeave >= CENTRO_RETRY_MS) {
      this.lastLeave = now;
      if (slug && this.allowed(slug)) {
        this.switchHunt(slug, 'saindo do Centro Pokémon');
        return true;
      }
      return false; // sem hunt conhecida: deixa o benchmark escolher uma
    }
    return true;
  }

  private maybeSendAuto(estado: EstadoState): void {
    if (!this.cfg.manageAuto) return;
    const a = this.cfg.auto;
    const ours = { autoBallAteCapturar: a.autoBallAteCapturar, autoBallSemParar: a.autoBallSemParar, autoPotion: a.autoPotion, autoRevive: a.autoRevive, ballIds: a.ballIds };
    const key = JSON.stringify(ours);
    if (key === this.lastAutoSent || Object.keys(estado).length <= 2) return;
    // Igual ao pacoteAutoSet do cliente: reenvia os outros campos (Voltar à hunt, ids de poção/revive, limiar) como estão.
    const payload = pacoteAutoSet(estado.automation, ours);
    if (this.deps.send(payload)) {
      this.lastAutoSent = key;
      this.log('auto', 'auto.set enviado (o servidor decide se a conta tem VIP)');
    }
  }

  private tickMeta(now: number, estado: EstadoState): void {
    const hunts = normalizeHunts(this.deps.getCatalogs().hunts);
    if (!hunts.length) { if (this.targetSlug || this.pendingLock) this.resetPhase(); return; }
    const level = playerLevel(estado);
    const sk = seasonKey(now);
    if (this.season && sk !== this.season) {
      this.log('info', `Virada do dia sazonal (18h BRT): reavaliando rota`);
      this.resetPhase();
    }
    this.season = sk;

    const brain = this.smartBrain();
    // Time caindo no Centro: com o cérebro, o teto de nível desce um degrau abaixo da hunt atual; sem ele, o
    // benchmark mede só hunts até 60% do nível até o time aguentar de novo.
    const hard = this.deps.struggling?.() ?? null;
    if ((hard !== null) !== this.easy) {
      this.easy = hard !== null;
      if (brain) {
        const cur = this.huntSlug ? brain.estimate(this.huntSlug)?.level ?? null : null;
        const cap = brain.ceiling;
        // Desce abaixo da hunt onde está caindo; nunca sobe um teto que já está abaixo dela, e sem hunt conhecida
        // (app reaberto com a Economia ainda em alerta) não mexe.
        const next = this.easy && cur !== null && (cap === null || cap >= cur) ? brain.stepDown(cur, `${hard} (hunt Nv ${cur})`) : cap;
        this.log('info', this.easy
          ? next !== cap
            ? `${hard} Teto das hunts desce para Nv ${next ?? '?'} até o time aguentar.`
            : `${hard} Teto das hunts ${cap !== null ? `fica em Nv ${cap}` : 'não muda'} (${cur === null ? 'hunt atual desconhecida' : `hunt atual Nv ${cur} já abaixo dele`}).`
          : `Time aguentando de novo: o teto${next !== null ? ` (Nv ${next})` : ''} sobe um degrau a cada ${this.cfg.lockMin * STEP_UP_MIN_SHARE} min de combate sem nocaute.`);
      } else {
        this.log('info', this.easy
          ? `${hard} Benchmark só em hunts até o nível ${easierLevel(level)} enquanto isso.`
          : 'Time aguentando de novo: o benchmark volta a medir as hunts do nível da conta.');
      }
      this.closeLock();
      this.phase = 'benchmarking';
      this.benchIdx = 0;
      this.bench = {};
      this.measureStart = null;
      this.targetSlug = null;
      this.lockUntil = null;
      this.pendingLock = null;
      this.roundCands = null;
    }
    if (brain) this.tickCeiling(brain);
    const quarantined = (s: string) => this.anti.isQuarantined(s, now);
    const ranked = brain ? brain.rank({ exclude: quarantined }) : null;
    if (!brain || this.phase === 'locked') this.roundCands = null;
    const fresh = ranked && brain ? this.objectiveCandidates(brain, ranked, level) : null;
    const allowed = ranked && new Set(ranked.map(r => r.slug));
    if (allowed && (this.roundCands?.some(s => !allowed.has(s)) ||
        (this.targetSlug && !allowed.has(this.targetSlug)) || (this.pendingLock && !allowed.has(this.pendingLock)))) {
      this.resetPhase();
      this.phase = 'benchmarking';
    }
    if (fresh && this.phase !== 'locked' && !this.roundCands) this.roundCands = fresh;
    const cands = fresh
      ? (this.phase === 'locked' ? fresh : this.roundCands ?? fresh)
      // Outland só entra pelo tier (outland.tier), nunca como hunt do benchmark: shiny e XP/ouro não vão para lá por aqui.
      : this.withStarter(pickMetaCandidates(this.easy ? easierLevel(level) : level, hunts.filter((h) => h.area !== 'outland' && this.allowed(h.slug)), this.cfg.starter), null, level);
    if (!ranked && ((this.targetSlug && !cands.includes(this.targetSlug)) || (this.pendingLock && !cands.includes(this.pendingLock)))) {
      this.resetPhase();
      this.phase = 'benchmarking';
    }
    if (!cands.length) {
      if (this.targetSlug || this.pendingLock) this.resetPhase();
      this.warnOnce('nocand', 'Nenhuma hunt candidata disponível (todas em quarentena ou bloqueadas)'); return; }
    this.warning = null;
    if (brain && ranked) this.logCandidates(brain, ranked, cands);

    // Hunt atual em quarentena → sai já (respeitando cooldown).
    if (this.huntSlug && quarantined(this.huntSlug) && !this.pendingLock) {
      const best = (brain && ranked ? this.pickSmart(brain, ranked)?.slug : this.pickBest(cands)) ?? cands[0];
      this.requestLock(best, 'fuga de quarentena anti-wipe');
      return;
    }
    if (this.pendingLock && !cands.includes(this.pendingLock) && !(ranked?.some((r) => r.slug === this.pendingLock))) this.pendingLock = null;
    if (this.pendingLock) {
      this.requestLock(this.pendingLock, 'melhor XP/h do benchmark');
      return;
    }

    if (this.phase === 'locked') {
      if (this.lockUntil !== null && now < this.lockUntil) { this.maybeRankSwitch(now, cands); return; }
      this.closeLock();
      if (brain) this.tickCeiling(brain);
      this.log('info', `Lock até ${new Date(this.lockUntil ?? now).toISOString()} expirou: novo benchmark`);
      this.phase = 'benchmarking';
      this.roundCands = fresh;
      this.lockUntil = null;
      this.benchIdx = 0;
      this.bench = {};
      this.measureStart = null;
      this.targetSlug = null; // senão cand===huntSlug===targetSlug nunca reinicia a medição
      this.lastCandKey = '';
    }

    // benchmarking (o cérebro pula as hunts medidas há pouco com o mesmo pokémon)
    if (brain) while (this.benchIdx < cands.length && this.measureStart === null && brain.fresh(cands[this.benchIdx])) this.benchIdx++;
    else if (this.benchIdx >= cands.length) this.benchIdx = 0;
    if (this.benchIdx < cands.length) {
      const cand = cands[this.benchIdx];
      if (this.huntSlug !== cand || this.targetSlug !== cand) {
        if (this.huntSlug === cand && this.targetSlug !== cand) { this.targetSlug = cand; this.beginMeasurement(now); }
        else { this.switchHunt(cand, `benchmark ${this.benchIdx + 1}/${cands.length}`); return; }
      }
      if (this.measureStart === null) { if (this.huntSlug === cand) this.beginMeasurement(now); return; }
      if (now - this.measureStart < this.cfg.benchmarkSec * 1000) return;

      const xph = Math.max(0, this.deps.metrics.xpTotal - this.initialXp) * 3_600_000 / Math.max(1, now - this.measureStart);
      this.bench[cand] = Math.round(xph);
      const est = brain?.estimate(cand);
      this.log('benchmark', `${cand}: ${Math.round(xph).toLocaleString('pt-BR')} XP/h em ${(now - this.measureStart) / 1000}s`
        + (est ? ` (estimado ${Math.round(est.trainerXpPerHour).toLocaleString('pt-BR')})` : ''));
      const kills = this.deps.metrics.kills - this.initialKills;
      const elapsed = now - this.measureStart;
      brain?.record(cand, xph, elapsed / 60_000, 0, kills > 0 ? kills * 3_600_000 / elapsed : undefined);
      this.measureStart = null;
      this.benchIdx++;
      if (this.benchIdx < cands.length) return;
    }

    this.benchIdx = 0;
    this.roundCands = null;
    let best: string;
    // Depois de medir, a escala aprendida vale para todas: decide no ranking inteiro (não só nas medidas).
    const pick = brain ? this.pickSmart(brain, brain.rank({ exclude: quarantined })) : null;
    if (brain && pick) {
      best = pick.slug;
      brain.setWhy(pick.why);
      this.log('info', `Cérebro: ${pick.why}`);
    } else {
      if (brain) this.warnOnce('nosafe', `Cérebro: nenhuma hunt segura com ${objectivePt(this.rankObjective)} conhecido para o ativo; fico na de menos mortes medidas.`);
      best = this.pickBest(cands) ?? cands[0];
    }
    this.requestLock(best, 'melhor XP/h do benchmark');
  }

  /**
   * Candidatas do cérebro pelo objetivo (não só por XP): XP usa a escolha do cérebro (degraus perto do teto); ouro,
   * shiny e drops pegam as de maior valor no objetivo entre as viáveis sem risco alto. Shiny com alvo fica nas hunts
   * onde ele aparece; alvo ausente avisa e cai para o volume de abates. A preferência inicial só vale para XP nos níveis 1 a 9.
   */
  private objectiveCandidates(brain: HuntBrain, ranked: RankedHunt[], level: number): string[] {
    const obj = this.rankObjective;
    let base: string[] = [];
    if (obj !== 'xp') {
      const target = this.usableTarget(brain, ranked);
      base = ranked.filter((r) => r.viable && r.risk !== 'high')
        .map((r) => ({ slug: r.slug, v: objectiveValue(brain.metric(r, target), obj) }))
        .filter((x): x is { slug: string; v: number } => x.v !== null && (target === null || x.v > 0))
        .sort((a, b) => b.v - a.v).slice(0, 3).map((x) => x.slug);
    }
    if (!base.length) base = brain.candidates(ranked).map((r) => r.slug);
    if (obj === 'xp') {
      // Keep exploration near a proven safe route. Never use XP to filter a different objective.
      const proven = ranked.find(r => r.viable && r.risk !== 'high' && r.value > 0 && r.measured && brain.fresh(r.slug));
      if (proven) {
        const competitive = new Set(ranked.filter(r => r.viable && r.risk !== 'high' && r.value >= proven.value * XP_BENCHMARK_SHARE).map(r => r.slug));
        return [...new Set([...base.filter(slug => competitive.has(slug)), proven.slug])];
      }
    }
    return this.withStarter(base, ranked, level);
  }

  private targetNoteKey = '';
  /** Alvo shiny que aparece em alguma hunt liberada; ausente → null com um aviso (ranqueia pelo volume). */
  private usableTarget(brain: HuntBrain, ranked: RankedHunt[], quiet = false): number | null {
    const target = this.rankObjective === 'shiny' ? this.shinyTarget : null;
    if (target === null) return null;
    const present = ranked.some((r) => (brain.targetShare(r.slug, target) ?? 0) > 0);
    if (quiet) return present ? target : null;
    const key = `${target}:${present}`;
    if (!present && key !== this.targetNoteKey) this.log('info', `Alvo shiny #${target} não aparece em nenhuma hunt liberada: ranqueando pelo volume de abates.`);
    this.targetNoteKey = key;
    return present ? target : null;
  }

  /**
   * Hunts do starter resolvidas pelo catálogo e pelas espécies (nunca slug inventado), na frente das candidatas.
   * Ficam de fora as bloqueadas: quarentena, teto, imunidade (sem dano), risco alto e hunt fora do catálogo.
   */
  private withStarter(base: string[], ranked: RankedHunt[] | null, level: number): string[] {
    if (!this.cfg.starter || level >= 10 || this.rankObjective !== 'xp') return base;
    const byslug = ranked ? new Map(ranked.map((r) => [r.slug, r])) : null;
    const extra = starterCandidates(this.hunts(), this.cfg.starter, level).filter((c) => {
      if (!this.allowed(c.slug) || !this.inCatalog(c.slug)) return false;
      if (!byslug) return true;
      const r = byslug.get(c.slug);
      return !!r && r.viable && r.eff > 0 && r.risk !== 'high';
    }).map((c) => c.slug);
    if (!extra.length) return base;
    return [...new Set([...extra.slice(0, 2), ...base])].slice(0, Math.max(base.length, 4));
  }

  /** Minutos de combate sem nocaute exigidos para subir o teto um degrau. */
  private stepUpMinutes(): number {
    return this.cfg.lockMin * STEP_UP_MIN_SHARE * (this.easy ? STEP_UP_STRUGGLING_FACTOR : 1);
  }

  /**
   * Validade e recuperação do teto: teto velho vence (hunt-brain.expireCeiling); com um lock inteiro de combate sem
   * nocaute desde que o teto mudou (o bloco aberto conta), sobe um degrau. Vale com o time "caindo" também (a
   * Economia mede nocautes em 2 h e demora a sair do alerta), mas aí pede o dobro de tempo limpo.
   */
  private tickCeiling(brain: HuntBrain): void {
    const expired = brain.expireCeiling();
    if (expired) { this.log('info', expired); this.lastCandKey = ''; return; }
    const before = brain.ceiling;
    if (before === null) return;
    const clean = brain.cleanMinutes() + this.openBlockCleanMinutes();
    const need = this.stepUpMinutes();
    if (clean < need) return;
    const mins = Math.round(clean);
    const next = brain.stepUp(`${mins} min de combate sem nocaute com o teto em Nv ${before}`);
    this.markLock(this.lockMark?.slug ?? null); // o tempo limpo já usado não conta de novo para o próximo degrau
    this.lastCandKey = '';
    this.log('info', next === null
      ? `${mins} min de combate sem nocaute: teto removido (todas as hunts liberadas voltam a contar).`
      : `${mins} min de combate sem nocaute: teto sobe de Nv ${before} para Nv ${next}.`);
  }

  /** Minutos do bloco travado ainda aberto, se não houve nocaute nele. */
  private openBlockCleanMinutes(): number {
    const m = this.lockMark;
    if (!m) return 0;
    if ((this.huntDeaths.get(m.slug) ?? 0) > m.deaths) return 0;
    const t = this.huntTotals.get(m.slug);
    const ms = t ? t.ms - m.ms : 0;
    const xp = t ? t.xp - m.xp : 0;
    return xp > 0 ? ms / 60_000 : 0;
  }

  /** Teto atual com o motivo e quanto falta para subir, para o log das candidatas. */
  private ceilingNote(brain: HuntBrain): string {
    const c = brain.ceilingInfo();
    if (!c) return '';
    const left = Math.max(0, Math.ceil(this.stepUpMinutes() - brain.cleanMinutes() - this.openBlockCleanMinutes()));
    const age = c.at !== null ? `, há ${Math.round((this.deps.now() - c.at) / 60_000)} min` : '';
    return `, teto Nv ${c.level}${c.why ? `: ${c.why}${age}` : age}; sobe com mais ${left} min sem nocaute`;
  }

  /** Uma linha quando as candidatas do cérebro mudam: quem vai medir e por quê. */
  private logCandidates(brain: HuntBrain, ranked: RankedHunt[], cands: string[]): void {
    const key = `${brain.ceiling}|${cands.join(',')}`;
    if (key === this.lastCandKey || this.phase === 'locked') return;
    this.lastCandKey = key;
    const fmt = (r: RankedHunt) => `${r.name} Nv ${r.level} ~${Math.round(r.value / 1000)} mil${r.measured ? ' (medido)' : ''}`;
    const list = cands.map((c) => ranked.find((r) => r.slug === c)).filter((r): r is RankedHunt => !!r);
    this.log('info', `Cérebro (${brain.activeLabel() ?? 'ativo ?'}${this.ceilingNote(brain)}): candidatas ${list.map(fmt).join(' · ')}`);
  }

  /**
   * Escolha final do cérebro pelo ranking.ts: estimativa calibrada (com o medido por cima) e o risco medido na
   * sessão (o pior dos dois); risco alto fora. Se todas forem de risco alto, nenhuma.
   */
  private pickSmart(brain: HuntBrain, ranked: RankedHunt[]): { slug: string; why: string } | null {
    const obj = this.rankObjective;
    const target = obj === 'shiny' ? this.usableTarget(brain, ranked) : null;
    const list = ranked.filter((r) => r.viable && r.value > 0).map((r) => {
      const m = brain.metric(r, target);
      const s = this.metricOf(r.slug);
      if (!s) return m;
      const out: HuntMetric = { ...m, risk: worstRisk(m.risk, s.risk) };
      // O medido na hunt (mín. 2 min) manda sobre a estimativa no ouro líquido e no volume de abates.
      if (s.minutes >= RANK_MIN_MINUTES) {
        if (obj === 'gold') Object.assign(out, { goldPerHour: s.goldPerHour, netGoldPerHour: s.netGoldPerHour, goldSource: s.goldSource });
        if (obj === 'shiny' || obj === 'drops') out.killsPerHour = Math.round(s.killsPerHour * (target === null ? 1 : brain.targetShare(r.slug, target) ?? 0));
      }
      return out;
    });
    const slug = pickBestHuntSwitch(list, obj, null);
    const best = slug ? ranked.find((r) => r.slug === slug) : undefined;
    return best ? { slug: best.slug, why: brain.explain(best, ranked, obj, target) } : null;
  }

  /** Benchmark mede XP: só decide o objetivo XP. Nos outros, null (o chamador cai na candidata de maior nível). */
  private bestKnown(cands: string[]): string | null {
    if (this.rankObjective !== 'xp') return null;
    let best: string | null = null;
    let bv = -1;
    for (const c of cands) {
      const v = this.bench[c];
      if (v !== undefined && v > bv) { bv = v; best = c; }
    }
    return best;
  }

  isOutlandHunt(slug: string): boolean {
    return /^outland/i.test(slug) || this.hunts().some(h => h.slug === slug && h.area === 'outland');
  }

  private outlandCandidate(level: number, now: number): HuntEntry | null {
    const available = this.hunts().filter(h => h.area === 'outland' && huntRequirement(h) <= level
      && !this.anti.isQuarantined(h.slug, now));
    const brain = this.smartBrain();
    if (!brain) return available[0] ?? null;
    const ranks = brain.rank({ area: 'outland', ignoreCeiling: true });
    const best = ranks.find(r => r.viable && r.risk !== 'high' && available.some(h => h.slug === r.slug));
    return available.find(h => h.slug === best?.slug) ?? null;
  }

  private endOutlandTrial(reason: string, returnToBaseline = true): void {
    const trial = this.outlandTrial;
    if (!trial) return;
    this.outlandTrial = null;
    this.resetPhase();
    if (returnToBaseline && this.routeUsable(trial.from)) this.requestLock(trial.from, 'volta da comparação da Outland');
    this.log('info', reason);
  }

  /** One measured comparison per unlocked tier. The regular XP objective is kept throughout. */
  private tickOutlandComparison(now: number, estado: EstadoState): boolean {
    if (this.objective !== 'xp') return false;
    const readings = this.deps.readings?.();
    const visit = readings?.liveVisit?.();
    const { level, tier } = this.outlandNow(estado);
    const season = seasonKey(now);
    let trial = this.outlandTrial;
    if (!trial) {
      if (!this.huntSlug || tier === null || this.testedOutland.has(tier)
        || (this.lockUntil ?? 0) > now || this.deps.struggling?.()) return false;
      const current = this.huntSlug;
      const onOutland = this.isOutlandHunt(current);
      if (!visit || visit.slug !== current) {
        return onOutland && this.deps.metrics.startedAt + 60_000 > now;
      }
      const currentBaseline = !onOutland ? comparableXpFarm(visit) : null;
      const prior = onOutland ? priorXpFarm(readings?.previousVisits?.() ?? [], visit.context, now) : null;
      const baseline = currentBaseline ?? prior?.baseline;
      if (!baseline) return false;
      const to = onOutland ? current : this.outlandCandidate(level, now)?.slug;
      if (!to || (!onOutland && !this.switchHunt(to, 'comparar XP com a melhor candidata da Outland'))) return false;
      trial = {
        baseline, from: prior?.slug ?? current, to, tier, season,
        nextUnlock: LEVEL_MILESTONES.find(unlock => unlock > level), startedAt: now, arrivedAt: onOutland ? now : null, won: false,
      };
      this.testedOutland.add(tier);
      this.outlandTrial = trial;
      this.log('info', 'Comparando a Outland por 30 min de farm ativo com a última rota medida.');
      return true;
    }
    if (trial.nextUnlock !== undefined && level >= trial.nextUnlock) {
      this.endOutlandTrial('Nível de desbloqueio alcançado. Comparando as novas hunts de XP.', false);
      return false;
    }
    if (tier !== trial.tier || season !== trial.season
      || this.anti.isQuarantined(trial.to, now) || this.deps.struggling?.()) {
      this.endOutlandTrial('Condições ou desbloqueios mudaram. Reavaliando a rota de XP.');
      return true;
    }
    if (this.huntSlug !== trial.to) {
      if (trial.arrivedAt !== null || now - trial.startedAt >= OUTLAND_ARRIVAL_MAX_MS) {
        this.endOutlandTrial('A comparação da Outland ficou sem visita confirmada.');
      }
      return true;
    }
    trial.arrivedAt ??= now;
    this.phase = 'outland';
    this.targetSlug = trial.to;
    this.applyOutlandTier(now, tier);
    const comparable = visit?.slug === trial.to ? comparableXpFarm(visit) : null;
    if (comparable && outlandWinsXp(trial.baseline, comparable)) {
      if (!trial.won) {
        trial.won = true;
        const fmt = (value: number | null) => value === null ? 'indisponível' : Math.round(value).toLocaleString('pt-BR');
        this.log('outland', `Outland escolhida: XP líquido/h ${fmt(trial.baseline.xpPerHour)} → ${fmt(comparable.xpPerHour)}. Gold líquido/h ${fmt(comparable.goldPerHour)}, abates/h ${fmt(comparable.killsPerHour)}.`);
      }
    } else if (comparable || trial.won || now - trial.arrivedAt >= OUTLAND_TRIAL_MAX_MS) {
      this.endOutlandTrial('A Outland não comprovou ganho de 10% em XP líquido/h em condições comparáveis. Retomando a hunt de referência.');
    }
    return true;
  }

  private applyOutlandTier(now: number, tier: number): void {
    const reported = this.deps.getEstado().outlandTier;
    if (typeof reported === 'number' && knownOutlandTier(reported)) this.confirmedTier = reported;
    if (this.confirmedTier === tier || this.lastOutlandSent === tier
      || now - this.lastSwitch < this.cfg.cooldownSec * 1000 || (this.deps.huntLock?.().ms ?? 0) > 0) return;
    if (this.deps.send({ t: 'outland.tier', tier })) {
      this.lastOutlandSent = tier;
      this.lastSwitch = now;
      this.log('outland', `outland.tier → ${tier}`);
    }
  }

  private tickOutland(now: number, estado: EstadoState): void {
    const level = playerLevel(estado);
    const maxTier = typeof estado.outlandMax === 'number' ? estado.outlandMax : typeof estado.outlandLiberado === 'number' ? estado.outlandLiberado : null;
    const tier = pickOutlandTier(level, this.deps.getCatalogs().outlandTiers, maxTier);
    if (tier === null) {
      // Sem tier: cai para hunt normal com UM aviso (sem repetir a cada tick) e volta sozinho quando liberar.
      if (!this.outlandFallback) {
        this.outlandFallback = true;
        this.phase = 'benchmarking';
        this.benchIdx = 0;
        this.bench = {};
        this.measureStart = null;
        this.targetSlug = null;
        this.fallbackNote = `Outland ainda não liberada no nível ${level || '?'}: caçando em hunt normal até liberar.`;
        this.log('warn', this.fallbackNote);
      }
      this.tickMeta(now, estado);
      return;
    }
    if (this.outlandFallback) {
      this.outlandFallback = false;
      this.fallbackNote = null;
      this.lastOutlandSent = null;
      this.log('outland', `Outland liberada (tier ${tier}): saindo da hunt normal`);
    }
    if (this.phase !== 'outland' && this.objective === 'drops') {
      const rare = rareDropHunts(this.hunts().filter((h) => h.area === 'outland'));
      this.log('outland', `Objetivo drops: maior tier liberada (${tier}), abates/h estáveis decidem${rare.length ? `; mobs raros no catálogo: ${[...new Set(rare.map((r) => r.mob))].join(', ')}` : ''}.`);
    }
    this.phase = 'outland';
    this.warning = null;
    const onOutland = this.huntSlug !== null && this.isOutlandHunt(this.huntSlug);
    if (onOutland && this.huntSlug && !this.anti.isQuarantined(this.huntSlug, now)) {
      this.applyOutlandTier(now, tier);
    } else {
      const candidate = this.outlandCandidate(level, now);
      if (candidate) this.switchHunt(candidate.slug, 'entrando em uma hunt da Outland');
      else {
        this.leaveOutlandPhase();
        this.warnOnce('no-outland-hunt', 'Sem hunt segura da Outland no catálogo. Continuo nas hunts comuns.');
        this.tickMeta(now, estado);
      }
    }
    this.checkSupplies(now, estado);
  }

  private checkSupplies(now: number, estado: EstadoState): void {
    if (this.deps.economyOwnsRestock?.()) return; // a Economia compra o item certo pelo consumo medido; nada de compra em dobro
    const { potions, revives } = readSupplies(estado);
    const lowP = potions !== null && potions < this.cfg.autoRestock.minPotions;
    const lowR = revives !== null && revives < this.cfg.autoRestock.minRevives;
    if (!lowP && !lowR) return;
    if (!this.cfg.autoRestock.enabled) {
      this.warnOnce('supplies', `Estoque baixo (poções ${potions ?? '?'}, revives ${revives ?? '?'}). Reestoque automático desligado`);
      return;
    }
    if (now - this.lastRestock < 60_000) return;
    this.lastRestock = now;
    const produtos = this.deps.getCatalogs().lojaProdutos;
    const list = Array.isArray(produtos) ? produtos : isObj(produtos) ? Object.values(produtos) : [];
    const find = (re: RegExp) => list.find((p) => isObj(p) && re.test(String(p.nome ?? p.id ?? ''))) as Dict | undefined;
    for (const [low, re, label] of [[lowP, /potion|po[cç][aã]o/i, 'poções'], [lowR, /revive/i, 'revives']] as const) {
      if (!low) continue;
      const p = find(re);
      if (!p || p.id === undefined) { this.warnOnce(`noprod-${label}`, `Produto de ${label} não encontrado na loja`); continue; }
      const unit = Number(p.preco ?? p.price ?? p.valor ?? p.custo);
      const cost = Number.isFinite(unit) && unit > 0 ? unit * this.cfg.autoRestock.qty : null;
      if (this.deps.restockBudget) {
        // Com teto diário, só compra sabendo o custo e se couber no que resta do dia.
        if (cost === null) { this.warnOnce(`noprice-${label}`, `Reestoque de ${label}: preço da loja desconhecido; não compro sem saber o custo`); continue; }
        const left = this.deps.restockBudget();
        if (cost > left) { this.warnOnce(`cap-${label}`, `Reestoque de ${label} (${cost}) passa do teto diário (restam ${left})`); continue; }
      }
      if (this.deps.send({ t: 'shop.buy', id: p.id, kind: p.kind ?? 'item', qty: this.cfg.autoRestock.qty })) {
        if (cost !== null) this.deps.restockSpent?.(cost);
        this.log('restock', `shop.buy ${label} ×${this.cfg.autoRestock.qty}${cost !== null ? ` (${cost})` : ''}`);
      }
    }
  }

  /** Tier da Outland com evidência: confirmado (eco) separado do pedido, máximo pelo estado e próximo nível. */
  tierEvidence(): TierEvidence & { estimated: boolean } {
    const estado = this.deps.getEstado();
    const o = this.outlandNow(estado);
    return resolveTierFromCatalog({
      slug: 'outland', requested: this.lastOutlandSent, echoed: this.confirmedTier, trainerLevel: o.level || null,
      rawTiers: this.deps.getCatalogs().outlandTiers, stateMax: o.stateMax,
    });
  }

  /**
   * Decisão de rota com a mesma política do tick, para a interface (F6 → FarmView.decision). Só lê: nada é enviado.
   * Base por linha: visita (F6) > medido na sessão (≥ 2 min) > estimativa do cérebro, sempre rotulada.
   */
  decision(): RouteDecision {
    const now = this.deps.now();
    const estado = this.deps.getEstado();
    const route = this.cfg.mode === 'full' && !this.purchaseGoal && !this.strategicObjective ? this.deps.route?.() ?? null : null;
    const plan = this.plan(estado, route !== null && this.routeUsable(route.slug));
    const o = this.outlandNow(estado);
    const brain = this.smartBrain();
    const ranked = brain ? brain.rank() : [];
    const target = plan.effective === 'shiny' && brain ? this.usableTarget(brain, ranked, true) : null;
    const hunts = new Map(this.hunts().map((h) => [h.slug, h]));
    const rd = (value: number | null, unit: Reading['unit'], status: Reading['status'], source: Reading['source']): Reading =>
      value === null || !Number.isFinite(value) ? { value: null, unit, source: 'none', status: 'unavailable', gap: unit.startsWith('gold') ? 'unknown-cost' : 'not-observed' }
        : { value: Math.round(value), unit, source, status };
    const tier = o.tier !== null ? this.tierEvidence() : null;
    const rows: RouteRow[] = [];
    const seen = new Set<string>();
    const share = (slug: string) => (target === null || !brain ? 1 : brain.targetShare(slug, target) ?? 0);
    for (const slug of [...this.huntTotals.keys(), ...ranked.map((r) => r.slug)]) {
      if (seen.has(slug) || rows.length >= FARM_LIMITS.maxDecisionRows * 2) continue;
      seen.add(slug);
      const h = hunts.get(slug);
      const r = ranked.find((x) => x.slug === slug);
      const m = this.metricOf(slug);
      const visit = this.visitReading(slug) !== null;
      const area: RouteRow['area'] = h?.area === 'outland' ? 'outland' : 'hunt';
      if (m && m.minutes >= RANK_MIN_MINUTES) {
        const src: Reading['source'] = visit ? 'event' : 'counter';
        const gold = m.goldSource === 'wallet' ? null : m.goldPerHour;
        rows.push({
          slug, ...(h ? { name: h.name } : {}), area, primary: rd(null, 'xp/h', 'measured', src),
          xpPerHour: rd(m.xpPerHour, 'xp/h', 'measured', src), netXpPerHour: rd(m.netXpPerHour ?? m.xpPerHour, 'xp/h', 'measured', src),
          grossGoldPerHour: rd(gold, 'gold/h', 'measured', src), netGoldPerHour: rd(m.goldSource === 'wallet' ? null : m.netGoldPerHour ?? null, 'gold/h', 'measured', src),
          killsPerHour: rd(m.killsPerHour * share(slug), 'kills/h', 'measured', src),
          risk: r && !r.viable ? 'high' : m.risk ?? r?.risk ?? null, tier: area === 'outland' ? tier : null, basis: visit ? 'visit' : 'hunt-memory',
          ...(r && r.eff === 0 ? { blocked: 'immune' as const } : {}),
        });
      } else if (r && brain) {
        const est = brain.metric(r, target);
        rows.push({
          slug, name: r.name, area, primary: rd(null, 'xp/h', 'estimated', 'catalog'),
          xpPerHour: rd(r.trainerXpPerHour, 'xp/h', 'estimated', 'catalog'), netXpPerHour: rd(r.value, 'xp/h', r.measured ? 'measured' : 'estimated', r.measured ? 'derived' : 'catalog'),
          grossGoldPerHour: rd(r.goldPerHour, 'gold/h', 'estimated', 'catalog'), netGoldPerHour: rd(est.netGoldPerHour ?? null, 'gold/h', 'estimated', 'catalog'),
          killsPerHour: rd(est.killsPerHour, 'kills/h', 'estimated', 'catalog'),
          risk: r.viable ? r.risk : 'high', tier: null, basis: r.measured ? 'hunt-memory' : 'catalog-estimate',
          ...(r.eff === 0 && r.attackType === null ? { blocked: 'immune' as const } : {}),
        });
      }
    }
    if (o.tier !== null || o.level >= 150) {
      // A Outland entra só pelo tier (outland.tier): sem medida, a linha fica para comparação, sem valor inventado.
      rows.push({
        slug: 'outland', name: o.tier !== null ? `Outland tier ${o.tier}` : 'Outland', area: 'outland', primary: rd(null, 'kills/h', 'unavailable', 'none'),
        xpPerHour: rd(null, 'xp/h', 'unavailable', 'none'), netXpPerHour: rd(null, 'xp/h', 'unavailable', 'none'),
        grossGoldPerHour: rd(null, 'gold/h', 'unavailable', 'none'), netGoldPerHour: rd(null, 'gold/h', 'unavailable', 'none'),
        killsPerHour: rd(null, 'kills/h', 'unavailable', 'none'), risk: null, tier, basis: 'none',
      });
    }
    return rankRoutesWith({
      objective: this.objective, mode: this.cfg.mode, trainerLevel: o.level || null, shinyTargetId: this.shinyTarget,
      candidates: rows, locked: this.phase === 'locked' ? this.targetSlug : null,
      quarantined: this.anti.list(now).map((q) => q.slug), clock: { now: () => now },
    }, {
      outlandTier: o.tier, planRoute: plan.followPlan,
      targetPresent: target === null || !brain ? undefined : (slug) => brain.targetShare(slug, target) === null ? null : (brain.targetShare(slug, target) ?? 0) > 0,
    });
  }

  status(): EngineStatus {
    const now = this.deps.now();
    return {
      mode: this.cfg.mode,
      phase: this.cfg.mode === 'manual' ? 'idle' : this.phase,
      huntSlug: this.huntSlug,
      targetSlug: this.targetSlug,
      lockUntil: this.lockUntil,
      benchmarks: { ...this.bench },
      quarantined: this.anti.list(now),
      seasonKey: this.season || seasonKey(now),
      warning: this.warning,
      fallback: this.outlandTrial ? (this.outlandTrial.won ? 'Outland escolhida pelo XP líquido medido.' : 'Comparando a Outland com a hunt de referência por 30 min.') : this.outlandFallback ? this.fallbackNote : this.planNote ?? (this.easy ? 'Time caindo no Centro: caçando em hunts mais fáceis até ele aguentar.' : null),
      ...(this.inCentro ? { inCenter: true } : {}),
      brain: this.deps.brain?.()?.view() ?? null,
      huntRanking: rankHunts([...this.huntTotals.keys()].map((s) => this.metricOf(s)).filter((m): m is RouteMetric => m !== null && m.minutes > 0), this.rankObjective),
    };
  }
}
