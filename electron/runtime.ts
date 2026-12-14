import { rmtFieldEvidence } from './autopilot/rmt-field-evidence';
import { readStarterKills, StarterProgressTracker } from './automation/starter-progress';
import { upgradeGoals } from './autopilot/upgrade-goals';
import { randomUUID } from 'node:crypto';
import { parsePurchaseGoal, type PurchaseGoal, type PurchaseGoalResult, type PurchaseGoalView } from '../shared/purchase-goal';
import { EventEmitter } from 'node:events';
import type { WebContentsView } from 'electron';
import {
  type CatalogItem, type DropSaleDecision, type DropSaleInput, type MarketAverages, type RestockInput, type RestockPlan, askSamples, evaluateDropSale, listingBlock, parseMarketRules,
  parseItemCatalog, parseMarketItemReply, parseMarketMedias, pickMarketDrops, planSupplyRestock, supplyInputs,
} from './market/planner';
import { type GameError, HuntSwitcher, type HuntSwitchStatus, describeGameError, huntLock, huntShortcutUrl } from './pokeidle/hunt';
import {
  DEFAULT_EXTENSIONS, normalizeMarket, normalizeProgression, normalizeRoutines, normalizeSniper, type ProgressionConfig, type ProgressionEconomy,
  type AccountRecord, type AccountView, type AppConfig, type AlertKind, type AutomationView, type ConnStatus, type DecisionLog,
} from '../shared/types';
import { AutopilotEngine, WIPE_DEDUP_MS, naPracaDoCentro } from './autopilot/engine';
import { STALL_QUARANTINE_MS, StallGuard } from './autopilot/stall';
import { PendingCaptureGrades, enrichCaptureEvents } from './pokeidle/capture-full';
import { goldLotQuote } from './market/goal-quote';
import { boss300Penalty, type RmtAdvice, type RmtEvidence } from './autopilot/claude-rmt';
import { RmtPlanner } from './autopilot/rmt-planner';
import { chooseStrategicGoal } from './autopilot/strategic-goal';
import { MARKET_OVERLAY_JS } from './market/inject';
import { LiquidityRadar, backtestItemPrice, parseItemSales } from './market/liquidity';
import { ActionGate, isSecurityError, tfaRequestReason } from './automation/gate';
import { SpendLedger } from './automation/ledger';
import { RoutineRunner } from './automation/routines';
import { RotomSniper, parseQuote, planSnipe } from './automation/sniper';
import { EconomyManager, METER_MIN_MS, resolveEconomy, type Purchase } from './automation/economy';
import { ProgressionRunner } from './automation/progression';
import type { RedeemGoal } from './lives/redeem-brain';
import { normalizeHunts, playerLevel } from './autopilot/routes-meta';
import { type Catalogs, type Dict, type EstadoState, MetricsTracker, accountPlace, updatePvp, emptyEstado, extractIncomingDms } from './pokeidle/protocol';
import { PokeIdleClient } from './pokeidle/ws-client';
import { itemCatalog } from './pokeidle/item-base';
import { readTrainerCard, readTrainerLook, sameLook } from './pokeidle/trainer';
import { raidDaVez } from './automation/game-rules';
import { FieldCounter, readFieldLog } from './automation/field-kills';
import { readBag } from './automation/bag';
import { capturedSpecies, parseHuntCatalog, type HuntEntry } from './automation/pokedex';
import { currentTopCatch, recordTopCatch, topCatchMessage, topCatchView } from './automation/topcatch';
import { HuntBrain, emptyMemory, normalizeMemory } from './autopilot/hunt-brain';
import { XpMultMeter, buildBrainInput, huntCache } from './autopilot/brain-input';
import { speciesCatalog } from './autopilot/species';
import {
  PokemonPriceBook, captureFromEvent, captureView, capturesToPrice, dropView, dropsFromEvent, enrichCaptures, itemIndex,
  coverageNote, normalizeCaptures, normalizeDrops, pushCapture, pushDrops, readTrainerProfile, readWallet,
} from './pokeidle/central';
import { OUTLAND_POKE_MIN } from './automation/pokedex';
import { parseShop, type ShopEntry } from './automation/shop';
import type { Currency, FarmHistoryV1, PriceEvidence, PriceEvidenceFn, ResetMeasurementResult } from '../shared/farm';
import { normalizeFarmObjective } from './autopilot/farm-policy';
import { makePriceEvidenceFn } from './market/farm-price';
import { CurrencyRadars } from './market/farm-radar';
import { BRONZE_BOSS_TOKEN_ID } from './farm/projections';
import { AccountFarm, FARM_VIEW_MS, FarmMarketQueries, buildFarmExtras, mergeAutopilotPatch, runtimePriceBook, type FarmExtras, type FarmExtrasInput } from './farm/integration';

const raidIdNow = (serverNow: number): string => raidDaVez(serverNow).id;

import { VipUpdates } from './session/vip';
import { CommandBook } from './session/commands';
import { MarketHistoryProbe } from './session/market-history';
import { GAME_ORIGIN, protectView } from './session/visual';
export const GAME_URL = GAME_ORIGIN;

/** Ciclo do mercado inteligente: conservador para não martelar o servidor. */
export const MARKET_CYCLE_MS = 10 * 60_000;
/** Primeira rodada depois de ficar online (deixa o welcome e o estado assentarem). */
export const MARKET_FIRST_DELAY_MS = 90_000;
/** Drops consultados por rodada (um market.item cada). */
export const MARKET_DROPS_PER_CYCLE = 4;
const MARKET_REPLY_WAIT_MS = 20_000;
const MARKET_MEDIAS_TTL_MS = 5 * 60_000;
/** Vendas reais de um item (market.historicoGlobal) valem por 30 min antes de pedir de novo. */
const MARKET_HISTORY_TTL_MS = 30 * 60_000;
/** Mensagens por rodada do mercado: fica abaixo da rajada do porteiro (6 em 10 s). */
const MARKET_MSG_BUDGET = 5;
/** Central: grava capturas/drops/carteira no disco no máximo a cada 30 s. */
const CENTRAL_PERSIST_MS = 30_000;
/** Central: guarda a última carteira/ficha a cada minuto (para mostrar no modo visual). */
const CENTRAL_SNAPSHOT_MS = 60_000;
/** Central: pede market.medias (preço dos drops) no máximo a cada 15 min. */
const CENTRAL_MEDIAS_MS = 15 * 60_000;
/** Central: captures and drops that carry the per-currency PriceEvidence (the rest keep the summary only). */
const CENTRAL_DETAIL_LIMIT = 8;

interface MarketPending {
  name: string; qty: number; npcPrice: number; category: string; askedAt: number;
  /** Preços dos anúncios abertos (null = market.item ainda não respondeu). */
  asks: number[] | null;
  /** seq do market.historicoGlobal pendente (null = não pediu ou já chegou). */
  historySeq: number | null;
}

const findCaptureSpecies = (pk: Dict) => speciesCatalog.find(pk.speciesId, pk.nome);

export interface RuntimeHost {
  adviseRmt?(evidence: RmtEvidence, now: number): Promise<RmtAdvice | null> | null;
  /** Pede gravação do accounts.json (agrupada em ~1,5 s). */
  persist(): void;
  /** Grava na hora (token renovado). Sem ele, cai no persist(). */
  persistNow?(): void;
  createView(partition: string): WebContentsView;
  attachView(accountId: string, view: WebContentsView): void;
  destroyView(view: WebContentsView): void;
  alert(kind: AlertKind, rt: AccountRuntime, message: string): void;
  getStalledMinutes(): number;
  getMinGradeAlert?(): number | undefined;
  getPerformanceConfig(): AppConfig['performance'];
  /** Etiquetas de preço do Mercado no Modo Visual. */
  getMarketBadges?(): boolean;
  /** Relógio injetável (testes); padrão Date.now. */
  now?(): number;
  /** "Pausar tudo" (global). */
  globalPaused?(): boolean;
  changed(): void;
  log(type: string, data?: Record<string, unknown>): void;
  /** Degrau de captura da espécie (catálogo público do jogo); null = ainda não carregado. */
  captureCap?(pokeId: number): number | null;
  /** Guarda o catálogo do jogo (bosses, boosts, loja) para consulta antes de qualquer decisão. Só leitura. */
  saveGameCatalog?(accountId: string, data: Record<string, unknown>): void;
}

interface ExtractedSession { dispositivo: string | null; found: { sessionKey: string; nick: string; token: string } | null }

const EXTRACT_JS = `(() => {
  let disp = localStorage.getItem('id-dispositivo');
  try { const p = JSON.parse(disp); if (typeof p === 'string') disp = p; } catch {}
  let found = null;
  try {
    const v = JSON.parse(localStorage.getItem('sessao'));
    if (v && typeof v.nick === 'string' && v.nick && typeof v.token === 'string' && v.token) found = { sessionKey: 'sessao', nick: v.nick, token: v.token };
  } catch {}
  if (!found) for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    try {
      const v = JSON.parse(localStorage.getItem(k));
      if (v && typeof v.nick === 'string' && v.nick && typeof v.token === 'string' && v.token) { found = { sessionKey: k, nick: v.nick, token: v.token }; break; }
    } catch {}
  }
  return { dispositivo: disp, found };
})()`;

const injectJs = (key: string, token: string) => `(() => {
  const k = ${JSON.stringify(key)};
  try {
    const cur = JSON.parse(localStorage.getItem(k) || 'null');
    if (!cur || cur.token === ${JSON.stringify(token)}) return false;
    cur.token = ${JSON.stringify(token)};
    localStorage.setItem(k, JSON.stringify(cur));
    return true;
  } catch { return false; }
})()`;

/** Grava ou tira o "Modo ULTRA Economia" do jogo (localStorage `cfg-ultra`); true = mudou e precisa recarregar. */
export const ultraJs = (on: boolean) => `(() => {
  try {
    const cur = localStorage.getItem('cfg-ultra');
    if (${on ? "cur === '1'" : 'cur === null'}) return false;
    ${on ? "localStorage.setItem('cfg-ultra', '1')" : "localStorage.removeItem('cfg-ultra')"};
    return true;
  } catch { return false; }
})()`;

export class AccountRuntime extends EventEmitter {
  private runVisual?: ReturnType<typeof protectView>;
  view: WebContentsView | null = null;
  client: PokeIdleClient | null = null;
  metrics = new MetricsTracker();
  status: ConnStatus = 'idle';
  statusDetail?: string;
  huntSlug: string | null = null;
  decisions: DecisionLog[] = [];
  private fallbackEstado: EstadoState = emptyEstado();
  private catalogsCache: Catalogs = {};
  private downSince: number | null = null;
  private downAlerted = false;
  private pvp: AccountView['pvp'] = null;
  private stalledAlerted = false;
  /** Recuperação de batalha parada (troca de hunt, depois reconexão); não zera na reconexão que ela mesma pede. */
  private stall = new StallGuard();
  /** Multiplicador de XP medido nos abates (XP com bônus ÷ XP base). */
  private xpMeter = new XpMultMeter();
  /** Último nocaute passado à Progressão: o mesmo chega em 2–3 eventos (mesma janela do engine). */
  private lastProgressionWipeAt = -Infinity;
  /** Capturas sem IVs no evento: nota e alerta saem quando o pokémon completo chega no estado. */
  private pendingGrades = new PendingCaptureGrades();
  private onlineSince = 0;
  private seenDms = new Set<string>();
  readonly engine: AutopilotEngine;
  /** Fim da trava de troca de hunt (relógio do servidor), do evento de batalha {k:'hunt', trocaLivreEm}. */
  trocaHuntLivreEm = 0;
  /** Relógio local − servidor (de estado.servidorAgora). */
  private serverSkew = 0;
  readonly hunt: HuntSwitcher;
  private goalCatalog: {
    catalogs: Catalogs;
    shop: ShopEntry[];
    options: PurchaseGoalView['options'];
    marketOptions: PurchaseGoalView['marketOptions'];
    marketItems: Map<number, CatalogItem>;
    marketRules: ReturnType<typeof parseMarketRules>;
  } | null = null;
  private goalAsks = new Map<number, { seq?: number; retry?: boolean; id: string; generation: number; at: number }>();
  private goalQuotes = new Map<string, { generation: number; at: number; cost: number | null }>();
  private marketReads: { generation: number; expires: number; msg: Dict; sent(at: number): void }[] = [];
  private marketNextAt = 0;
  private marketPending = new Map<string, MarketPending>();
  /** Vendas confirmadas de item (Tabela de preços): mediana real, liquidez e backtest. */
  readonly liquidity = new LiquidityRadar();
  /** F4: one radar per currency; the gold one is the radar above (same memory, same behaviour). */
  private readonly radars = new CurrencyRadars(this.liquidity);
  /** itemId → quando as vendas reais chegaram por último. */
  private marketHistoryAt = new Map<string, number>();
  /** seq do market.historicoGlobal → itemId. */
  private marketHistorySeq = new Map<number, string>();
  private marketSeq = 700_000 + Math.floor(Math.random() * 90_000);
  /** O servidor aceita market.historicoGlobal de item? 'unknown' = manda um só por rodada até confirmar. */
  private marketHistory = new MarketHistoryProbe();
  private marketAverages: MarketAverages | null = null;
  /** Anúncios publicados por este app (itemId → quando): 1 por item, teto de abertos, 30 min para re-anunciar. */
  private marketListed = new Map<string, number>();
  /** market.criar enviados aguardando {k:'marketCriado'} (o evento não traz o itemId: confirma em ordem). */
  private listingPending: { itemId: string; label: string; at: number }[] = [];
  private marketLast: string | null = null;
  /** Central do PokeIdle: vendas de pokémon por espécie (preço das capturas). */
  readonly pokemonPrices = new PokemonPriceBook();
  private centralDirty = false;
  private readonly rmtPlanner = new RmtPlanner();
  private rmtDecision: ReturnType<RmtPlanner['decide']> | null = null;
  private nextRmtReview = 0;
  private nextClaudeRmtReview = 0;
  private rmtAdvice: { plan: RmtAdvice; expires: number } | null = null;
  private rmtEpoch = 0;
  private orbItemAsk: { at: number; seq: number } | null = null;
  private centralSavedAt = 0;
  private centralSnapAt = 0;
  private centralMediasAt = 0;
  /** Porteiro de envio: taxa, pausa, backoff e parada por 2FA/sessão. */
  private vip = new VipUpdates();
  private vipContext() {
    const { autopilot, routines, economy, progression } = this.record;
    return JSON.stringify([this.gate.generation, autopilot, routines, economy, progression, this.huntSlug, this.progression.objectiveNow()]);
  }
  private commands = new CommandBook();
  readonly gate: ActionGate;
  readonly ledger: SpendLedger;
  readonly routines: RoutineRunner;
  readonly sniper: RotomSniper;
  /** Suprimentos e gold (loja do NPC). */
  readonly economy: EconomyManager;
  /** Progressão do Autopilot completo: Pokédex, rota por objetivo e build sem custo. */
  readonly progression: ProgressionRunner;
  private progressionEco: ProgressionEconomy | null = null;
  /** Cérebro de hunt: XP/h e risco por hunt para o ativo planejado, com o medido guardado em record.huntMemory. */
  readonly brain: HuntBrain;
  /** F6: per-visit farm reading of this account (read-only tap on the socket, own persistence and view cadence). */
  readonly farm: AccountFarm;
  /** F6: read-only market replies correlated by account + generation + seq + type + item + currency. */
  private readonly farmQueries: FarmMarketQueries;
  private priceMemo = new Map<string, { at: number; v: PriceEvidence }>();

  private disposed = false;
  /** Quando a conta saiu da tela (null = visível ou ainda desconhecido). */
  private offScreenSince: number | null = null;
  ecoMode = false;
  /** Persistido em record.autoLight: sobrevive a reinício do app. */
  get autoLight(): boolean { return !!this.record.autoLight; }
  set autoLight(v: boolean) { if (v) this.record.autoLight = true; else delete this.record.autoLight; }
  private lastReloadAt = 0;
  private lightBackoffUntil = 0;
  /** Último valor de prefers-reduced-motion mandado à view (null = nada mandado nesta view). */
  private motionApplied: boolean | null = null;
  /** Último Modo ULTRA gravado no jogo por esta view (null = a página ainda não carregou). */
  private ultraApplied: boolean | null = null;
  /** Tentativa de Modo Leve automático em andamento (testes podem aguardar). */
  pending: Promise<unknown> | null = null;

  constructor(public record: AccountRecord & { connectionBlock?: "session_taken" | null }, private host: RuntimeHost) {
    super();
    if (record.connectionBlock === undefined && record.safety?.haltReason?.includes('sessao_tomada')) {
      record.connectionBlock = 'session_taken';
    }
    const rt = this;
    this.gate = new ActionGate({
      now: () => this.clock(),
      rawSend: (m, owner) => {
        const client = this.client;
        if (!client?.isOnline || (m.t === 'hunt.select' && owner !== 'manual' && this.hunt.pending)) return false;
        const send = (msg: Dict) => this.commands.dispatch(msg, owner, this.clock(), () => client.send(msg, true));
        if (m.t !== 'auto.set') return send(m);
        const state = this.estado.automation;
        if (!state || typeof state !== 'object') return false;
        return this.vip.submit(owner, m, state as Dict, this.clock(), this.vipContext(), send);
      },
      accountPaused: () => !!this.record.safety?.paused,
      globalPaused: () => !!this.host.globalPaused?.(),
      onHaltChange: (reason) => {
        this.record.safety = { paused: !!this.record.safety?.paused, haltReason: reason, haltedAt: reason ? this.clock() : null };
        this.host.persist();
      },
      log: (kind, message) => this.pushDecision({ ts: this.clock(), kind, message }),
    }, record.safety?.haltReason ?? null);
    this.ledger = new SpendLedger(() => this.record.spend, (d) => { this.record.spend = d; this.host.persist(); }, () => (this.host.persistNow ?? this.host.persist).call(this.host));
    const hunts = huntCache();
    if (record.huntMemory) record.huntMemory = normalizeMemory(record.huntMemory);
    if (record.recentCaptures) record.recentCaptures = normalizeCaptures(record.recentCaptures);
    if (record.fieldLog) record.fieldLog = readFieldLog(record.fieldLog, this.clock());
    if (record.recentShinySightings) {
      record.recentShinySightings = (Array.isArray(record.recentShinySightings) ? record.recentShinySightings : [])
        .filter(s => s && Number.isSafeInteger(s.ts) && s.ts > 0 && Number.isSafeInteger(s.count) && s.count > 0).slice(0, 50);
    }
    if (record.recentDrops) record.recentDrops = normalizeDrops(record.recentDrops);
    this.brain = new HuntBrain({
      input: () => buildBrainInput({
        estado: this.estado as unknown as Dict, catalogs: this.catalogs, species: speciesCatalog, serverNow: this.clock() - this.serverSkew,
        starterFirst: normalizeProgression(this.record.progression).starterFirst, shop: this.economy.shop(), hunts,
        measuredXpMult: this.xpMeter.current(Date.now()),
      }),
      memory: () => (this.record.huntMemory ??= emptyMemory()),
      save: (m) => { this.record.huntMemory = m; this.host.persist(); },
      now: () => this.clock(),
    });
    this.engine = new AutopilotEngine(
      {
        send: (m) => this.gate.send(m, 'engine').ok,
        now: () => this.clock(),
        getEstado: () => this.estado,
        getCatalogs: () => this.catalogs,
        get metrics() { return rt.metrics; }, // startClient() troca a instância
        log: (d) => {
          this.pushDecision(d);
          if (d.kind === 'lock' || d.kind === 'outland') this.routines.markExternal('route');
        },
        huntLock: () => this.currentHuntLock(),
        restockBudget: () => this.ledger.left('restockGold', this.record.autopilot.autoRestock.maxGoldPerDay ?? 100000, this.clock()),
        restockSpent: (gold) => this.ledger.add('restockGold', gold, this.clock()),
        economyOwnsRestock: () => this.economyConfig().enabled,
        route: () => this.progression.route(),
        planHoldMin: () => normalizeProgression(this.record.progression).holdMinutes,
        struggling: () => { const h = this.economy.teamHealth(); return h.level === 'struggling' ? h.text : null; },
        brain: () => this.brain,
        // F6: only a live, compatible visit reading of the same route (never a short sample or a suspended one).
        readings: () => this.farm?.readings() ?? null,
      },
      record.autopilot,
    );
    this.routines = new RoutineRunner({
      now: () => this.clock(),
      serverNow: () => this.clock() - this.serverSkew,
      estado: () => this.estado as unknown as Dict,
      level: () => playerLevel(this.estado),
      supplies: () => this.supplies(),
      minSupplies: () => {
        const e = this.economyConfig();
        return e.enabled ? { potions: e.minPotions, revives: e.minRevives } : { potions: this.record.autopilot.autoRestock.minPotions, revives: this.record.autopilot.autoRestock.minRevives };
      },
      send: (m) => this.gate.send(m, 'routines'),
      blockReason: () => this.gate.blockReason(),
      noteSuccess: () => { this.commands.confirm('routines'); this.gate.noteSuccess(); },
      config: () => normalizeRoutines(this.record.routines),
      ledger: this.ledger,
      marks: () => this.record.routineMarks ?? {},
      setMark: (id, mark) => { this.record.routineMarks = { ...this.record.routineMarks, [id]: mark }; this.host.persist(); this.host.changed(); },
      log: (kind, message) => this.pushDecision({ ts: this.clock(), kind, message }),
      returnToHunt: (slug) => { if (!this.hunt.pending) this.hunt.request(slug, this.huntSlug); },
      topCatch: () => this.topCatchLine(),
      external: () => {
        const m = normalizeMarket(this.record.market);
        return { marketEnabled: m.enabled, marketDryRun: m.dryRun, autopilotMode: this.record.autopilot.mode };
      },
    });
    this.sniper = new RotomSniper({
      now: () => this.clock(),
      config: () => normalizeSniper(this.record.sniper),
      send: (m) => this.gate.send(m, 'sniper'),
      goalLimit: id => this.lotLimit(id),
      reserveGoal: (id, amount) => {
        const { goal } = this.currentPurchase();
        if (!goal || goal.id !== id || amount <= 0 || amount > this.lotLimit(id)) return false;
        try {
          this.record.purchaseGoal = { ...goal, state: 'pending' };
          this.host.persist();
          this.ledger.add('sniperGold', amount, this.clock());
          this.ledger.add('marketGold', amount, this.clock());
          (this.host.persistNow ?? this.host.persist).call(this.host);
          return true;
        } catch {
          this.updateGoalState(id, 'review');
          return false;
        }
      },
      finishGoal: (id, complete) => this.updateGoalState(id, complete ? 'done' : 'review'),
      blockReason: () => this.gate.blockReason(),
      noteSuccess: () => { this.commands.confirm('sniper'); this.gate.noteSuccess(); },
      gold: () => { const g = Number((this.estado as Dict).gold); return Number.isFinite(g) ? g : null; },
      itemName: (id) => parseItemCatalog(this.catalogs.itensNossos).find((c) => c.id === id)?.name ?? `item ${id}`,
      tradable: () => parseMarketRules(this.catalogs.mercado).tradable,
      ledger: this.ledger,
      log: (kind, message) => this.pushDecision({ ts: this.clock(), kind, message }),
    });
    this.economy = new EconomyManager({
      now: () => this.clock(),
      estado: () => this.estado as unknown as Dict,
      catalogs: () => this.catalogs,
      config: () => this.economyConfig(),
      send: (m) => this.gate.send(m, 'economy'),
      blockReason: () => this.gate.blockReason(),
      noteSuccess: () => { this.commands.confirm('economy'); this.gate.noteSuccess(); },
      ledger: this.ledger,
      log: (kind, message) => this.pushDecision({ ts: this.clock(), kind, message }),
      captureCap: (pokeId) => this.host.captureCap?.(pokeId) ?? null,
      goalSaving: () => this.shouldFarmForGoal(),
      goalPurchase: (freeGold) => this.goalOrder(freeGold),
      goalState: (id, state) => this.updateGoalState(id, state),
    });
    this.progression = new ProgressionRunner({
      now: () => this.clock(),
      serverNow: () => this.clock() - this.serverSkew,
      estado: () => this.estado as unknown as Dict,
      catalogs: () => this.catalogs,
      level: () => playerLevel(this.estado),
      huntSlug: () => this.huntSlug,
      xpTotal: () => this.metrics.xpTotal,
      active: () => this.record.mode === 'light' && !!this.client?.isOnline && this.record.autopilot.mode === 'full',
      config: () => normalizeProgression(this.record.progression),
      economy: () => (this.progressionEco ??= this.economy.forProgression()),
      quarantined: (slug) => this.engine.isQuarantined(slug),
      struggling: () => this.economy.teamHealth().level === 'struggling',
      brain: () => this.brain,
      species: (id, name) => speciesCatalog.find(id, name),
      captureCap: (pokeId) => this.host.captureCap?.(pokeId) ?? null,
      combatLockMs: () => { const l = this.currentHuntLock(); return l.reason === 'combate' ? l.ms : 0; },
      send: (m) => this.gate.send(m, 'progression'),
      blockReason: () => this.gate.blockReason(),
      noteSuccess: () => { this.commands.confirm('progression'); this.gate.noteSuccess(); },
      milestones: () => this.record.milestones ?? [],
      addMilestone: (text) => {
        this.record.milestones = [...(this.record.milestones ?? []), { at: this.clock(), text }].slice(-40);
        this.host.persist();
        this.host.changed();
      },
      log: (kind, message) => this.pushDecision({ ts: this.clock(), kind, message }),
    });
    this.hunt = new HuntSwitcher({
      send: (slug) => this.gate.sendManual({ t: 'hunt.select', slug }).ok,
      now: () => this.clock(),
      lock: () => this.currentHuntLock(),
      log: (kind, message) => this.pushDecision({ ts: this.clock(), kind, message }),
    });
    this.farmQueries = new FarmMarketQueries(record.id, this.marketHistory);
    this.farm = new AccountFarm({
      accountId: record.id,
      clock: { now: () => this.clock() },
      shopPrices: () => this.shopPricesByFamily(),
      load: () => this.record.farmHistory,
      save: (h: FarmHistoryV1) => { this.record.farmHistory = h; this.host.persist(); },
      onTier: (tier) => this.engine.onOutlandTier(tier),
      isOutlandHunt: (slug) => this.engine.isOutlandHunt(slug),
      extras: (base) => this.farmExtras(base),
      hasLegacy: () => (this.record.huntMemory?.samples?.length ?? 0) > 0,
      pricesEnabled: () => this.farmPricesEnabled(),
      log: (type, data) => this.host.log(type, data),
    });
  }

  // ---------------------------------------------------------------- Farm (F6)

  /** Shop prices per family (ball ids and item ids are different spaces). Unknown price = null, never 0. */
  private shopPricesByFamily(): { ball: Record<number, number | null>; item: Record<number, number | null> } {
    const shop = parseShop(this.catalogs);
    const of = (kind: 'ball' | 'item') => Object.fromEntries(shop.filter((x) => x.kind === kind).map((x) => [x.id, x.price > 0 ? x.price : null]));
    return { ball: of('ball'), item: of('item') };
  }

  /** Prices capability: verified rules in a light session with the Market extension on. Visual never asks. */
  private farmPricesEnabled(): boolean {
    return this.record.mode === 'light' && !!this.client?.isOnline && normalizeMarket(this.record.market).enabled;
  }

  private farmPriceFn(): PriceEvidenceFn {
    const fn = makePriceEvidenceFn(runtimePriceBook({
      radars: this.radars, pokemon: this.pokemonPrices,
      answeredAt: (type, itemId, currency) => this.farmQueries.cache.answeredAt(type, itemId, currency),
    }));
    // Memo on the view cadence: the same asset is priced once per few seconds, not on every state push.
    return (input) => {
      const key = `${input.asset.kind}:${input.asset.id}:${input.currency}:${input.lotQty ?? ''}:${JSON.stringify(input.filters)}`;
      const hit = this.priceMemo.get(key);
      if (hit && input.now - hit.at < FARM_VIEW_MS && input.now >= hit.at) return hit.v;
      const v = fn(input);
      this.priceMemo.set(key, { at: input.now, v });
      if (this.priceMemo.size > 256) this.priceMemo.delete(this.priceMemo.keys().next().value!);
      return v;
    };
  }

  private farmExtras(base: Pick<FarmExtrasInput, 'current' | 'history' | 'now'>): FarmExtras {
    const live = this.record.mode === 'light' && !!this.client?.isOnline;
    const prices = this.farmPricesEnabled();
    const stock = live ? Number(((this.estado as Dict).items as Dict | undefined)?.[BRONZE_BOSS_TOKEN_ID]) : NaN;
    const { extras, faults } = buildFarmExtras({
      ...base,
      serverNow: base.now - this.serverSkew,
      decision: live ? () => this.engine.decision() : null,
      tier: live ? () => this.engine.tierEvidence() : null,
      shinyTargetId: normalizeFarmObjective(this.record.autopilot).shinyTargetId,
      rules: prices ? this.farmQueries.rules(this.catalogs.mercado) : null,
      priceFn: prices ? this.farmPriceFn() : null,
      priceCurrencies: this.farmQueries.currencies(),
      tokenStock: Number.isFinite(stock) && stock >= 0 ? Math.floor(stock) : null,
    });
    if (faults.length) this.host.log('farm_view_fault', { account: this.record.id, parts: faults.slice(0, 8) });
    return extras;
  }

  /** autopilot:set, validated (mode enum, objective, shiny species). A mode change pauses the visit reading. */
  setAutopilot(patch: unknown): void {
    const { next, modeChanged } = mergeAutopilotPatch(this.record.autopilot, patch);
    this.record.autopilot = next;
    this.engine.setConfig(next);
    this.nextRmtReview = 0;
    if (modeChanged) this.farm.modeChanged();
    if (typeof patch === 'object' && patch !== null && (patch as { mode?: unknown }).mode === 'full') this.enterFullAutopilot();
    this.host.persist();
  }

  /** Narrow reset: closes this account's reading only. No game command, no lock, memory, ledger or economy change. */
  resetMeasurement(expectedVisitId: string): ResetMeasurementResult {
    const r = this.farm.reset(expectedVisitId);
    if (r.ok) this.host.changed();
    return r;
  }

  /** App closing or account leaving: write the farm history now (grouped writer flushes right after). */
  flushFarm(): void { this.farm.flush(); }

  /** Economia efetiva: ligada no Autopilot completo, salvo liga/desliga explícito da conta. */
  economyConfig() { return resolveEconomy(this.record.economy, this.record.autopilot.mode); }

  /**
   * O que a conta faz agora, para o resgate automático inteligente de bônus das lives: objetivo da Progressão
   * (só no Autopilot completo), alvo da Pokédex e se o Lançar sem Parar está ligado. null = conta fora do Modo Leve.
   */
  redeemGoal(): RedeemGoal | null {
    if (this.record.mode !== 'light' || !this.client?.isOnline) return null;
    const o = this.progression.objectiveNow();
    const a = (this.estado as Dict).automation;
    return {
      account: this.record.label,
      objective: this.record.autopilot.mode === 'full' ? o.objective : null,
      captureTarget: o.target,
      shinyHunt: typeof a === 'object' && a !== null && (a as Dict).autoBallSemParar === true,
      level: playerLevel(this.estado) || null,
      throwsPerHour: this.economy.throwsPerHour(),
    };
  }

  /** O que a Progressão usa da Economia (bola por alvo, pedidos de compra). */
  progressionEconomy() { return this.economy.forProgression(); }

  /** Trava de troca de hunt agora, em ms (mesma regra do cliente oficial). */
  currentHuntLock(): { ms: number; reason: 'combate' | 'troca' | null } {
    return huntLock(this.estado, this.trocaHuntLivreEm, this.clock() - this.serverSkew);
  }

  /**
   * /hunt. Modo Leve: hunt.select com confirmação pelo estado e reagendamento na trava.
   * Visual: navega a view para o atalho oficial `/app?hunt=<slug>` (mesma origem, mesma sessão).
   */
  selectHunt(slug: string): { ok: boolean; error?: string; pending?: boolean; message?: string } {
    if (this.record.mode === 'light') {
      if (!this.client) return { ok: false, error: 'Conta desconectada' };
      const st = this.hunt.request(slug, this.huntSlug);
      this.host.changed();
      return st.state === 'failed' ? { ok: false, error: st.message } : { ok: true, pending: st.state !== 'confirmed', message: st.message };
    }
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'A janela do jogo desta conta não está aberta' };
    const url = huntShortcutUrl(GAME_URL, slug);
    this.lastReloadAt = this.clock();
    void wc.loadURL(url).catch(() => undefined);
    this.pushDecision({ ts: this.clock(), kind: 'switch', message: `modo visual: abrindo ${url} (o jogo manda hunt.select ao carregar)` });
    return { ok: true, pending: true, message: `Abrindo a hunt ${slug} na janela do jogo. Se houver combate, o jogo avisa na tela.` };
  }

  private onGameError(err: GameError): void {
    if (isSecurityError(err.chave)) {
      this.gate.halt(`o jogo respondeu ${err.chave}${err.msg ? ` (${err.msg})` : ''}`);
      return;
    }
    const command = this.commands.refuse(err, this.clock());
    if (command?.action === 'auto.set') this.vip.reject();
    // Sem dono identificado a recusa ainda conta para o backoff (por proximidade, como antes); só a manual fica de fora.
    const auto = command?.owner !== 'manual' && this.gate.noteError();
    let handled = false;
    switch (command?.owner) {
      case 'manual': handled = this.hunt.onError(err); break;
      case 'routines': handled = this.routines.onError(err); break;
      case 'sniper': handled = this.sniper.onError(err); break;
      case 'economy': handled = command.action === 'shop.buy' && this.economy.onError(err); break;
      case 'progression': handled = this.progression.onError(err); break;
      case 'market':
        if (command.action === 'market.criar') handled = this.onListingError(err);
        if (command.action === 'market.historicoGlobal') handled = this.onHistoryError();
        break;
    }
    if (!handled) this.pushDecision({ ts: this.clock(), kind: 'warn', message: `jogo recusou${auto ? ' (automação)' : ''}: ${describeGameError(err)}` });
    this.host.changed();
  }

  /** Recusa logo depois de um market.criar: o anúncio não saiu. */
  private onListingError(err: GameError): boolean {
    const p = this.listingPending[0];
    if (!p || this.clock() - p.at > 8_000) return false;
    this.listingPending.shift();
    this.marketListed.delete(p.itemId);
    this.marketLast = `Anúncio recusado: ${p.label}.`;
    this.pushDecision({ ts: this.clock(), kind: 'warn', message: `mercado: o jogo recusou o anúncio de ${p.label}: ${describeGameError(err)}` });
    return true;
  }

  /** Recusa logo depois de um market.historicoGlobal de item: o servidor não aceita esse pedido; para de pedir. */
  private onHistoryError(): boolean {
    const now = this.clock();
    const p = [...this.marketPending.entries()].find(([, x]) => x.historySeq !== null && now - x.askedAt <= 8_000);
    if (!p || !this.marketHistory.refused(now)) return false;
    for (const [id, x] of this.marketPending) {
      if (x.historySeq === null) continue;
      this.marketHistorySeq.delete(x.historySeq);
      x.historySeq = null;
      this.maybeEvaluateMarket(id);
    }
    this.pushDecision({ ts: now, kind: 'warn', message: 'mercado: o jogo recusou a consulta de vendas de item; sigo pela média vendida do jogo (market.medias)' });
    return true;
  }

  /** {k:'marketCriado'}: confirma o anúncio mais antigo pendente. */
  private onListingCreated(): void {
    const p = this.listingPending.shift();
    if (!p) return;
    this.gate.noteSuccess();
    this.marketLast = `Anunciou ${p.label}.`;
    this.routines.markExternal('market');
    this.pushDecision({ ts: this.clock(), kind: 'info', message: `mercado: anúncio de ${p.label} confirmado pelo jogo` });
  }

  /** Captura com bola: conta no Top Catch da semana (uma vez por espécie). */
  private onTopCatchCapture(pokeId: number | null): void {
    const next = recordTopCatch(this.record.topCatch, pokeId, this.clock() - this.serverSkew);
    if (!next) return;
    this.record.topCatch = next;
    this.host.persist();
  }

  private huntListCache: { raw: unknown; list: HuntEntry[] } | null = null;
  /** Linha do Top Catch para a rotina: capturadas na semana, fila das que faltam e projeção até a virada. */
  private topCatchLine(): string | null {
    const raw = this.catalogs.hunts;
    if (!raw) return null;
    if (!this.huntListCache || this.huntListCache.raw !== raw) this.huntListCache = { raw, list: parseHuntCatalog(raw) };
    const serverNow = this.clock() - this.serverSkew;
    const state = currentTopCatch(this.record.topCatch, serverNow);
    // Guarda desde quando conta (e a virada da semana), para a projeção não recomeçar a cada leitura.
    if (state !== this.record.topCatch) { this.record.topCatch = state; this.host.persist(); }
    const risky = new Set(this.huntListCache.list.filter((h) => this.engine.isQuarantined(h.slug)).map((h) => h.slug));
    return topCatchMessage(topCatchView(state, this.huntListCache.list, playerLevel(this.estado), serverNow, { risky }), serverNow);
  }

  /** Estoque de poções/revives pelas categorias do catálogo (heal / revive). */
  private supplies(): { potions: number | null; revives: number | null } {
    const catalog = parseItemCatalog(this.catalogs.itensNossos);
    if (!catalog.length) return { potions: null, revives: null };
    const items = ((this.estado as Dict).items ?? {}) as Dict;
    const sum = (cat: string) => {
      const ids = catalog.filter((c) => c.category === cat);
      return ids.length ? ids.reduce((s, c) => s + Math.max(0, Math.floor(Number(items[c.id]) || 0)), 0) : null;
    };
    return { potions: sum('heal'), revives: sum('revive') };
  }

  private saveQuote(goal: PurchaseGoal, cost: number | null, now: number) {
    this.goalAsks.delete(goal.itemId);
    this.goalQuotes.set(goal.id, { generation: this.gate.generation, at: now, cost });
    const name = this.purchaseGoalCatalog().marketItems.get(goal.itemId)?.name ?? goal.itemId;
    const price = cost === null ? 'ofertas insuficientes para o lote' : cost.toLocaleString('pt-BR') + ' Gold';
    this.pushDecision({ ts: now, kind: 'info', message: 'Meta de compra · ' + goal.quantity + ' × ' + name + ' · ' + price });
    this.host.changed();
  }

  private onMarketMessage(msg: Dict): void {
    const now = this.clock();
    // Read-only replies asked by this account on this socket only; an old generation or late reply is dropped.
    if (msg.aba === 'historicoGlobal') {
      const reply = this.farmQueries.take(Number(msg.seq), this.gate.generation, now);
      if (reply.kind === 'refused') return;
      if (reply.kind === 'accepted' && reply.key.type === 'item' && reply.key.currency === 'orb') {
        if (this.orbItemAsk?.seq === reply.key.seq) this.orbItemAsk = null;
        const id = reply.key.itemId;
        const item = id === null ? undefined : this.purchaseGoalCatalog().marketItems.get(id);
        if (id !== null && item) this.radars.ingest(parseItemSales(msg, id, item.name).filter(sale => sale.currency === 'orb'), now);
        return;
      }
    }
    if (this.pokemonPrices.ingest(msg, now)) { this.host.changed(); return; }
    const medias = parseMarketMedias(msg, now);
    if (medias) { this.marketAverages = medias; return; }
    if (msg.aba === 'historicoGlobal') {
      const itemId = this.marketHistorySeq.get(Number(msg.seq));
      if (itemId === undefined) return;
      this.marketHistorySeq.delete(Number(msg.seq));
      this.marketHistory.supported();
      this.marketHistoryAt.set(itemId, now);
      const p = this.marketPending.get(itemId);
      const name = p?.name ?? parseItemCatalog(this.catalogs.itensNossos).find((c) => c.id === itemId)?.name ?? '';
      this.liquidity.ingest(parseItemSales(msg, itemId, name));
      const moved = this.liquidity.alert(itemId, now);
      if (moved && moved.changePct !== null) {
        this.pushDecision({ ts: now, kind: 'info', message: `mercado: ${name} ${moved.changePct > 0 ? 'subiu' : 'caiu'} ${Math.abs(Math.round(moved.changePct))}% nas últimas 24 h (mediana ${Math.round(moved.median24h!)} contra ${Math.round(moved.median7d!)} em 7 dias)` });
      }
      if (p) { p.historySeq = null; this.maybeEvaluateMarket(itemId); }
      return;
    }
    const lot = parseQuote(msg);
    if (lot) {
      const pending = this.goalAsks.get(Number(lot.itemId));
      if (pending?.seq !== lot.seq || pending.generation !== this.gate.generation || !this.farmPricesEnabled()
        || now < pending.at || now - pending.at > MARKET_REPLY_WAIT_MS) return;
      const target = this.quoteGoals().find(g => g.id === pending.id);
      if (!target) return;
      const plan = planSnipe(lot.tiers, Number.MAX_SAFE_INTEGER, target.quantity, Number.MAX_SAFE_INTEGER);
      this.saveQuote(target, plan.qtd === target.quantity && plan.total > 0 ? plan.total : null, now);
      return;
    }
    const reply = parseMarketItemReply(msg);
    if (!reply || reply.currency !== 'gold') return;
    const ask = this.goalAsks.get(Number(reply.itemId));
    const goal = ask && this.quoteGoals().find(g => g.id === ask.id);
    if (goal?.source === 'market' && ask?.id === goal.id && String(goal.itemId) === reply.itemId
      && (msg.moeda === undefined || msg.moeda === 'gold')
      && ask.generation === this.gate.generation && now >= ask.at && now - ask.at <= MARKET_REPLY_WAIT_MS) {
      if (ask.seq !== undefined || !this.farmPricesEnabled()) return;
      const cost = goldLotQuote(reply, goal.quantity, this.record.nick);
      if (cost === null && ask.retry) ask.at = now - MARKET_REPLY_WAIT_MS;
      else this.saveQuote(goal, cost, now);
    }
    const p = this.marketPending.get(reply.itemId);
    if (!p) return;
    p.asks = askSamples(reply, this.record.nick);
    this.maybeEvaluateMarket(reply.itemId);
  }

  /** Avalia quando os anúncios chegaram e as vendas reais chegaram (ou não vêm). */
  private maybeEvaluateMarket(itemId: string, force = false): void {
    const p = this.marketPending.get(itemId);
    if (!p || p.asks === null || (p.historySeq !== null && !force)) return;
    this.marketPending.delete(itemId);
    if (p.historySeq !== null) this.marketHistorySeq.delete(p.historySeq);
    const now = this.clock();
    const avg = this.marketAverages && now - this.marketAverages.at < MARKET_MEDIAS_TTL_MS ? this.marketAverages.items[itemId]?.gold ?? null : null;
    const rep = this.liquidity.report(itemId, now);
    const week = this.liquidity.salesOf(itemId).filter((x) => x.ts > now - 7 * 86_400_000 && x.ts <= now);
    const bt = backtestItemPrice(week);
    const hasHistory = this.marketHistoryAt.has(itemId);
    // Sem a semana inteira coberta, a contagem é um piso: diz quanto já foi visto em vez de dar nota de liquidez.
    const liquidityNote = !hasHistory ? null
      : rep.liquidityState === 'warming' ? coverageNote(rep.sales7d, rep.coverageMs)
      : rep.sales7d ? `${rep.sales7d} venda(s) em 7 dias, liquidez ${{ high: 'alta', medium: 'média', low: 'baixa' }[rep.liquidityState]}`
      : 'nenhuma venda registrada em 7 dias';
    const cfg = normalizeMarket(this.record.market);
    const tradable = parseMarketRules(this.catalogs.mercado).tradable;
    if (!tradable) return;
    const stock = pickMarketDrops(this.estado as Dict, [{ id: itemId, name: p.name, npcPrice: p.npcPrice, category: p.category }],
      { limit: 1, tradable, reserves: cfg.saleReserves ?? {} })[0];
    if (!stock) return;
    this.evaluateMarketDrop({
      itemId, name: p.name, qty: Math.min(p.qty, stock.qty), npcPrice: p.npcPrice, currency: 'gold', category: p.category,
      marketPrices: p.asks, soldPrices: week.map((x) => x.totalPrice / x.qty),
      referencePrice: avg?.avg ?? null, referenceUnits: avg?.units ?? null,
      backtest: bt.evaluated ? bt : null, liquidityNote,
      minUnitPrice: parseMarketRules(this.catalogs.mercado).minGold,
    });
  }

  // Only read-only queries may wait. Mutations return false on throttle so
  // their owners can recompute against fresh state before trying again.
  private flushMarketReads(now: number): void {
    while (this.marketReads.length) {
      const read = this.marketReads[0];
      if (read.generation !== this.gate.generation || now >= read.expires || this.gate.blockReason(now)) {
        this.marketReads = [];
        return;
      }
      if (!this.gate.send(read.msg).ok) return;
      this.marketReads.shift();
      read.sent(this.clock());
    }
  }

  /** Mercado inteligente com preço real: só em Modo Leve, a cada MARKET_CYCLE_MS. */
  private marketCycle(now: number): void {
    const cfg = normalizeMarket(this.record.market);
    if (!cfg.enabled || !cfg.autoSellDrops) this.marketReads = [];
    if (!cfg.enabled || !this.client?.isOnline) return;
    this.flushMarketReads(now);
    for (const [itemId, ask] of this.goalAsks) {
      if (now - ask.at <= MARKET_REPLY_WAIT_MS) continue;
      this.goalAsks.delete(itemId);
      const target = this.quoteGoals().find(g => g.id === ask.id);
      if (!target || ask.generation !== this.gate.generation) continue;
      if (ask.retry && now - ask.at < 2 * MARKET_REPLY_WAIT_MS) {
        const seq = ++this.marketSeq;
        if (this.gate.send({ t: 'market.cotarLote', tipo: 'item', itemId, moeda: 'gold', qtd: target.quantity, seq }).ok) {
          this.goalAsks.set(itemId, { id: target.id, generation: ask.generation, at: now, seq });
          continue;
        }
      }
      this.pushDecision({ ts: now, kind: 'warn', message: 'Meta de compra · sem resposta para o item ' + itemId + '. Nova tentativa na próxima rodada.' });
    }
    for (const [id, p] of this.marketPending) {
      if (now - p.askedAt <= MARKET_REPLY_WAIT_MS) continue;
      if (p.asks === null) {
        this.marketPending.delete(id);
        if (p.historySeq !== null) this.marketHistorySeq.delete(p.historySeq);
        this.pushDecision({ ts: now, kind: 'warn', message: `mercado: sem resposta do market.item para ${p.name}; fica para a próxima rodada` });
      } else {
        // Vendas reais não vieram: na primeira vez, para de pedir nesta sessão; avalia com a média do jogo.
        if (this.marketHistory.timedOut(now)) {
          this.pushDecision({ ts: now, kind: 'warn', message: 'mercado: o jogo não respondeu à consulta de vendas de item; sigo pela média vendida do jogo (market.medias) e tento de novo mais tarde' });
        }
        this.maybeEvaluateMarket(id, true);
      }
    }
    if (!this.marketNextAt) this.marketNextAt = now + MARKET_FIRST_DELAY_MS;
    if (now < this.marketNextAt) return;
    this.marketNextAt = now + MARKET_CYCLE_MS;
    const catalog: CatalogItem[] = parseItemCatalog(this.catalogs.itensNossos);
    let budget = MARKET_MSG_BUDGET;
    const goals = this.quoteGoals();
    const rules = parseMarketRules(this.catalogs.mercado);
    for (const goal of goals) if (budget && goal.source === 'market' && goal.state === 'active' && rules.tradable?.has(String(goal.itemId))) {
      const query = { t: 'market.item', itemId: goal.itemId, moeda: 'gold' };
      if (this.gate.send(query).ok) {
        const retry = budget >= 2 && (goal.action === 'lot' || goal.id.startsWith('upgrade-'));
        this.goalAsks.set(goal.itemId, { id: goal.id, generation: this.gate.generation, at: now, retry });
        budget -= retry ? 2 : 1;
      }
    }
    if (budget > 0 && this.askRmtItemSales(now)) budget--;
    if (!catalog.length) { this.pushDecision({ ts: now, kind: 'warn', message: 'mercado: catálogo de itens ainda não chegou (welcome); sem rodada' }); return; }
    const estado = this.estado as unknown as Dict;
    if (cfg.autoSellDrops && !rules.tradable) {
      this.pushDecision({ ts: now, kind: 'warn', message: 'mercado: o welcome não trouxe o catálogo de itens negociáveis (mercado.catalogo); não avalio venda sem saber o que pode ser anunciado' });
    } else if (cfg.autoSellDrops) {
      const all = pickMarketDrops(estado, catalog, { limit: MARKET_DROPS_PER_CYCLE * 3, tradable: rules.tradable!, reserves: cfg.saleReserves ?? {} });
      const drops = all.filter((d) => {
        const why = listingBlock(this.marketListed, d.itemId, now, rules);
        if (why) this.pushDecision({ ts: now, kind: 'info', message: `mercado: ${d.name} fica de fora: ${why}` });
        return !why;
      }).slice(0, MARKET_DROPS_PER_CYCLE);
      if (!drops.length) this.pushDecision({ ts: now, kind: 'info', message: 'mercado: nenhum item negociável livre para avaliar nesta rodada' });
      else {
        const block = this.gate.blockReason(now);
        if (block) {
          this.marketLast = `Rodada adiada: ${block}.`;
          this.marketNextAt = now + 60_000;
          return;
        }
        if (budget > 0 && this.gate.send({ t: 'market.medias' }).ok) budget--;
        const asked: string[] = [];
        let probes = this.marketHistory.probes(now);
        for (const d of drops) {
          if (goals.some(g => String(g.itemId) === d.itemId)) continue;
          const stale = probes > 0 && now - (this.marketHistoryAt.get(d.itemId) ?? 0) > MARKET_HISTORY_TTL_MS;
          if (budget < 1) break;
          budget--;
          const historySeq = stale && budget >= 1 ? ++this.marketSeq : null;
          const lease = { generation: this.gate.generation, expires: now + 12_000 };
          this.marketReads.push({ ...lease, msg: { t: 'market.item', itemId: Number(d.itemId), moeda: 'gold' },
            sent: (askedAt) => this.marketPending.set(d.itemId, { name: d.name, qty: d.qty, npcPrice: d.npcPrice, category: d.category, askedAt, asks: null, historySeq }),
          });
          if (historySeq !== null) {
            this.marketReads.push({ ...lease,
              msg: { t: 'market.historicoGlobal', pagina: 0, seq: historySeq, tipo: 'item', moeda: 'gold', busca: d.name.slice(0, 40) },
              sent: (at) => {
                this.marketHistorySeq.set(historySeq, d.itemId);
                this.farmQueries.expect({ generation: this.gate.generation, seq: historySeq, type: 'item', itemId: Number(d.itemId), currency: 'gold' }, at);
                const pending = this.marketPending.get(d.itemId);
                if (pending) pending.askedAt = at;
              },
            });
            budget--;
            probes--;
          }
          asked.push(`${d.name} ×${d.qty}`);
        }
        this.flushMarketReads(now);
        this.marketLast = asked.length ? `Consultou ${asked.join(', ')}.` : 'Rodada sem consulta (limite de mensagens).';
        if (asked.length) this.pushDecision({ ts: now, kind: 'info', message: `mercado: consultando preços de ${asked.join(', ')}${cfg.dryRun ? ' [simulação]' : ''}` });
      }
    }
    if (cfg.autoRestockSupplies) {
      const ap = this.record.autopilot.autoRestock;
      if (this.economyConfig().enabled) {
        this.pushDecision({ ts: now, kind: 'info', message: 'mercado: reposição fica com a Economia do Autopilot; não compro em dobro' });
      } else if (ap.enabled) {
        this.pushDecision({ ts: now, kind: 'info', message: 'mercado: reposição fica com o Autopilot (reestoque automático dele está ligado); não compro em dobro' });
      } else {
        const gold = Number(estado.gold);
        if (!Number.isFinite(gold)) this.pushDecision({ ts: now, kind: 'warn', message: 'mercado: ouro da conta desconhecido; reposição adiada' });
        else this.planMarketRestock({ gold, supplies: supplyInputs(estado, catalog, ap) });
      }
    }
  }

  get estado(): EstadoState { return this.client?.estado ?? this.fallbackEstado; }
  get catalogs(): Catalogs { return itemCatalog.complete(this.client?.catalogs ?? this.catalogsCache); }
  get hasSession(): boolean { return !!(this.record.nick && this.record.token && this.record.dispositivo); }

  private pushDecision(d: DecisionLog): void {
    this.decisions.push(d);
    if (this.decisions.length > 100) this.decisions.shift();
    this.host.log('decision', { account: this.record.id, ...d });
    this.host.changed();
  }

  /**
   * Mercado inteligente: avalia a venda de um drop pela mediana. Em dryRun só registra
   * `[simulação]`; com dryRun=false e enabled=true envia market.criar pelo WS.
   * Alimentado pelo ciclo do mercado (market.item → anúncios abertos; market.medias → média vendida).
   */
  evaluateMarketDrop(input: Omit<DropSaleInput, 'discountPct' | 'minProfitPct' | 'minSamples'>): DropSaleDecision | null {
    const cfg = normalizeMarket(this.record.market);
    if (!cfg.enabled || !cfg.autoSellDrops) return null;
    if (normalizeSniper(this.record.sniper).autoUpgrades && ['70011', '70013'].includes(String(input.itemId))) return null;
    const d = evaluateDropSale({ ...input, discountPct: cfg.discountPct, minProfitPct: cfg.minProfitPct, minSamples: cfg.minSamples });
    const tag = cfg.dryRun ? '[simulação] ' : '';
    const label = `${d.name} ×${d.qty}`;
    if (d.action !== 'sell') {
      if (d.action === 'hold') this.marketLast = `${cfg.dryRun ? 'Simulação: ' : ''}segurou ${label}: ${d.reason}.`;
      this.pushDecision({ ts: this.clock(), kind: d.action === 'npc' ? 'info' : 'warn', message: `${tag}mercado ${d.action === 'npc' ? 'vender ao NPC' : 'segurar'}: ${label} — ${d.reason}` });
      return d;
    }
    const block = listingBlock(this.marketListed, d.itemId, this.clock(), parseMarketRules(this.catalogs.mercado));
    if (block) {
      this.pushDecision({ ts: this.clock(), kind: 'info', message: `${tag}mercado segurar: ${label} — ${block}` });
      return { ...d, action: 'hold', reason: block };
    }
    if (cfg.dryRun) {
      this.marketLast = `Simulação: anunciaria ${label} a ${d.unitPrice}/un (${d.source === 'sales' ? 'pelas vendas reais' : d.source === 'average' ? 'pela média vendida do jogo' : 'pelos anúncios abertos'}). Nada foi enviado ao jogo.`;
      this.pushDecision({ ts: this.clock(), kind: 'info', message: `${tag}anunciaria ${label} a ${d.unitPrice}/un (nada enviado ao jogo) — ${d.reason}` });
      return d;
    }
    const used = this.ledger.used('listings', this.clock());
    if (used >= cfg.maxListingsPerDay) {
      this.marketLast = `Teto de ${cfg.maxListingsPerDay} anúncios por dia atingido.`;
      this.pushDecision({ ts: this.clock(), kind: 'info', message: `mercado segurar: ${label} — teto de ${cfg.maxListingsPerDay} anúncios por dia atingido` });
      return { ...d, action: 'hold', reason: 'teto diário de anúncios' };
    }
    const sent = this.gate.send({
      // Mesmo formato que o cliente do pokeidle.io (app.js v1.540.10) manda ao publicar um item.
      // Conta com 2FA para anúncio: o jogo manda {k:'tfaPedir'} e a automação desta conta para.
      t: 'market.criar', tipo: 'item', itemId: Number.isFinite(Number(d.itemId)) ? Number(d.itemId) : d.itemId, pokemonId: null, casaId: null, bicicletaId: null,
      qtd: d.qty, preco: d.unitPrice, moeda: input.currency, dias: null, dm: false,
    });
    if (sent.ok) {
      this.marketListed.set(d.itemId, this.clock());
      this.ledger.add('listings', 1, this.clock());
      this.listingPending.push({ itemId: d.itemId, label: `${label} a ${d.unitPrice}/un`, at: this.clock() });
      this.marketLast = `Enviou o anúncio de ${label}; aguardando o jogo confirmar.`;
      this.pushDecision({ ts: this.clock(), kind: 'info', message: `market.criar ${label} a ${d.unitPrice}/un — ${d.reason} (aguardando confirmação)` });
    } else {
      this.pushDecision({ ts: this.clock(), kind: 'info', message: `mercado segurar: ${label} — ${sent.reason}` });
    }
    return d;
  }

  /** Reposição com trava de caixa. Em dryRun só registra o plano. */
  planMarketRestock(input: Omit<RestockInput, 'minGoldReserve' | 'maxSpendPerRun'>): RestockPlan | null {
    const cfg = normalizeMarket(this.record.market);
    if (!cfg.enabled || !cfg.autoRestockSupplies) return null;
    const left = this.ledger.left('marketGold', cfg.maxSpendPerDay, this.clock());
    const plan = planSupplyRestock({ ...input, minGoldReserve: cfg.minGoldReserve, maxSpendPerRun: Math.min(cfg.maxSpendPerRun, left) });
    if (!plan.orders.length && left <= 0) this.pushDecision({ ts: this.clock(), kind: 'restock', message: `mercado: reposição parada, teto de ${cfg.maxSpendPerDay} de ouro por dia atingido` });
    for (const o of plan.orders) {
      if (cfg.dryRun) this.pushDecision({ ts: this.clock(), kind: 'restock', message: `[simulação] shop.buy ${o.name} ×${o.qty} (${o.cost})` });
      else if (this.gate.send({ t: 'shop.buy', id: o.id, kind: o.kind, qty: o.qty }).ok) {
        this.ledger.add('marketGold', o.cost, this.clock());
        this.pushDecision({ ts: this.clock(), kind: 'restock', message: `shop.buy ${o.name} ×${o.qty} (${o.cost})` });
      }
    }
    return plan;
  }

  private setStatus(s: ConnStatus, detail?: string): void {
    if (s === 'connecting' || s === 'reconnecting' || s === 'offline' || s === 'terminal') {
      this.downSince ??= this.clock();
    } else {
      this.downSince = null;
      this.downAlerted = false;
    }
    this.status = s;
    this.statusDetail = detail;
    this.host.changed();
  }

  private clock(): number { return this.host.now?.() ?? Date.now(); }

  // ---------- Visibilidade e economia ----------
  setOnScreen(visible: boolean, now: number = this.clock()): void {
    if (visible) {
      this.offScreenSince = null;
      if (this.ecoMode) { this.ecoMode = false; this.applyPerformance(); this.host.changed(); }
      if (this.record.mode === 'light' && this.autoLight && !this.record.connectionBlock) this.goVisual();
    } else if (this.offScreenSince === null) {
      this.offScreenSince = now;
    }
  }

  /** Aplica FPS e throttling da janela do jogo conforme a economia e a config de Desempenho. */
  applyPerformance(): void {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return;
    const perf = this.host.getPerformanceConfig();
    const fps = this.ecoMode ? 1 : (perf.fpsLimit || 60);
    try {
      wc.setBackgroundThrottling(this.ecoMode);
      (wc as unknown as { setFrameRate?: (n: number) => void }).setFrameRate?.(fps);
    } catch { /* view sendo destruída */ }
    this.applyReducedMotion(!!perf.reducedMotionVisual);
    // ULTRA mudou com a página já aberta: grava e recarrega. Antes do primeiro load quem aplica é o did-finish-load.
    const ultra = !!perf.ultraGameMode;
    if (this.ultraApplied !== null && this.ultraApplied !== ultra) {
      this.ultraApplied = ultra;
      void this.runVisual?.(ultraJs(ultra)).then((changed) => { if (changed) this.reloadView(); }, () => undefined);
    }
  }

  /**
   * "Reduzir animações": emula `prefers-reduced-motion: reduce` pelo protocolo de depuração (vale para o CSS e para
   * o matchMedia do jogo e continua valendo depois de recarregar). Só manda quando o valor muda.
   */
  private applyReducedMotion(on: boolean): void {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed() || this.motionApplied === on) return;
    // Nunca ligou e continua desligado: não precisa anexar o depurador.
    if (this.motionApplied === null && !on) return;
    const dbg = (wc as unknown as { debugger?: Electron.Debugger }).debugger;
    if (!dbg) return;
    try {
      if (!dbg.isAttached()) {
        dbg.attach('1.3');
        dbg.once('detach', () => { this.motionApplied = null; });
      }
      this.motionApplied = on;
      void dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : '' }] })
        .catch(() => { this.motionApplied = null; });
    } catch { this.motionApplied = null; /* DevTools aberto ou view sendo destruída */ }
  }

  start(): void {
    if (!this.record.active) { this.setStatus('idle', 'desligada'); return; }
    if (this.record.connectionBlock) { this.setStatus('terminal', 'Sessão tomada. Reconecte manualmente.'); return; }
    if (this.record.mode === 'light' && this.hasSession) this.startClient();
    else { this.record.mode = 'visual'; this.autoLight = false; this.startVisual(); }
  }

  // ---------- Visualizar ----------
  startVisual(): void {
    if (this.view || this.disposed) return;
    this.farm.setVisual(true);
    const view = this.host.createView(`persist:pokeauto-acc-${this.record.id}`);
    this.view = view;
    const run = this.runVisual = protectView(view.webContents, () => this.view === view);
    this.motionApplied = null;
    this.ultraApplied = null;
    this.host.attachView(this.record.id, view);
    this.applyMuted();
    let injected = false;
    view.webContents.on('did-finish-load', async () => {
      let reload = false;
      if (!injected && this.record.sessionKey && this.record.token) {
        injected = true;
        try { reload = !!(await run(injectJs(this.record.sessionKey, this.record.token))); } catch { /* página ainda sem localStorage útil */ }
      }
      // Modo ULTRA do jogo: só grava quando ligado; desligado, o ajuste do próprio jogo fica como está.
      const ultra = !!this.host.getPerformanceConfig().ultraGameMode;
      this.ultraApplied = ultra;
      if (ultra) {
        try { reload = !!(await run(ultraJs(true))) || reload; } catch { /* idem */ }
      }
      if (reload && this.view === view && !view.webContents.isDestroyed()) view.webContents.reload();
    });
    // Etiquetas de preço do Mercado: lê só os anúncios que o próprio jogo já mostra (nada é enviado ao servidor).
    view.webContents.on('dom-ready', () => {
      if (!(this.host.getMarketBadges?.() ?? true)) return;
      void view.webContents.executeJavaScript(MARKET_OVERLAY_JS).catch(() => undefined);
    });
    this.lastReloadAt = this.clock();
    this.applyPerformance();
    void view.webContents.loadURL(GAME_URL).catch(() => undefined);
    this.setStatus('idle', 'modo visual');
  }

  /** Há janela do Modo Visual aberta (para recarregar ao mudar as etiquetas). */
  get hasVisualView(): boolean { return !!this.view && !this.view.webContents.isDestroyed(); }

  reloadView(): void {
    this.lastReloadAt = this.clock();
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.reload();
  }

  private destroyView(): void {
    if (!this.view) return;
    this.host.destroyView(this.view);
    this.view = null;
    this.runVisual = undefined;
    this.motionApplied = null;
    this.ultraApplied = null;
  }

  // ---------- Ligar, desligar e som ----------
  /**
   * Desligar fecha a janela do jogo e o WebSocket; sessão, token e configurações continuam no registro.
   * Religar volta no modo em que a conta estava.
   */
  setActive(active: boolean): void {
    if (this.disposed || this.record.active === active) return;
    this.record.active = active;
    if (!active) {
      this.pending = null;
      this.stopClient();
      this.destroyView();
      this.ecoMode = false;
      this.offScreenSince = null;
      this.host.persist();
      this.setStatus('idle', 'desligada');
      return;
    }
    this.host.persist();
    this.start();
  }

  setMuted(muted: boolean): void {
    if (muted) this.record.muted = true; else delete this.record.muted;
    this.applyMuted();
    this.host.persist();
    this.host.changed();
  }

  private applyMuted(): void {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return;
    try { wc.setAudioMuted(!!this.record.muted); } catch { /* view sendo destruída */ }
  }

  async extractSession(): Promise<{ ok: boolean; error?: string }> {
    if (!this.view) return { ok: this.hasSession, error: this.hasSession ? undefined : 'Abra a conta e faça login primeiro' };
    try {
      const r = (await this.runVisual?.(EXTRACT_JS)) as ExtractedSession;
      if (!r?.found || typeof r.dispositivo !== 'string' || !r.dispositivo) return { ok: false, error: 'Sessão não encontrada. Faça login na aba Visualizar antes.' };
      Object.assign(this.record, { nick: r.found.nick, token: r.found.token, sessionKey: r.found.sessionKey, dispositivo: r.dispositivo });
      this.host.persist();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Não foi possível ler a sessão do jogo.' };
    }
  }

  // ---------- Modo Leve ----------
  async goLight(opts: { auto?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
    const auto = !!opts.auto;
    const startOff = this.offScreenSince;
    const r = await this.extractSession();
    if (this.disposed) return { ok: false, error: 'Conta removida' };
    if (!this.record.active) return { ok: false, error: 'Conta desligada' };
    if (!r.ok) {
      if (auto) this.lightBackoffUntil = this.clock() + 60_000; // sem login ainda: não insiste a cada tick
      return r;
    }
    // O usuário voltou para a tela enquanto extraía a sessão: cancela a entrada automática.
    if (auto && (this.offScreenSince !== startOff || this.offScreenSince === null || this.host.getPerformanceConfig().lightAfterMin <= 0)) {
      return { ok: false, error: 'Modo Leve automático cancelado' };
    }
    this.destroyView();
    this.ecoMode = false;
    this.autoLight = auto;
    this.record.mode = 'light';
    this.host.persist();
    this.startClient();
    return { ok: true };
  }

  goVisual(): void {
    if (this.disposed || !this.record.active) return;
    this.stopClient();
    this.autoLight = false;
    this.ecoMode = false;
    this.record.mode = 'visual';
    if (this.record.connectionBlock) this.record.connectionBlock = null;
    this.host.persist();
    this.startVisual();
  }

  startClient(manual = false): void {
    if ((!manual && this.record.connectionBlock) || this.disposed || !this.record.active) return;
    this.stopClient();
    const { nick, token, dispositivo } = this.record;
    if (!nick || !token || !dispositivo) return;
    const c = new PokeIdleClient({ nick, token, dispositivo });
    this.client = c;
    this.farm.attach(c);
    const field = new FieldCounter();
    let shinySeen: number | null = null;
    this.metrics = new MetricsTracker();
    this.stalledAlerted = false;
    c.on('status', (s: string, detail?: string) => {
      if (s !== 'online') { this.gate.invalidate(); this.farmQueries.dropGeneration(this.gate.generation); }
      if (s !== 'online') { field.observe(null); shinySeen = null; }
      if (s === 'online') { this.onlineSince = Date.now(); this.setStatus('online'); }
      else if (s === 'connecting') this.setStatus('connecting');
      else if (s === 'reconnecting') this.setStatus('reconnecting', detail);
      else if (s === 'terminal') this.setStatus('terminal', detail);
      else if (s === 'closed') this.setStatus('offline');
    });
    c.on('token', (t: string) => { this.record.token = t; (this.host.persistNow ?? this.host.persist).call(this.host); this.host.log('token_renewed', { account: this.record.id }); });
    c.on('pvp', (msg: Dict) => { this.pvp = updatePvp(this.pvp ?? updatePvp(null, { rank: c.estado.pvp }), msg); this.host.changed(); });
    c.on('welcome', () => {
      this.commands = new CommandBook();
      this.vip.reject();
      if (this.record.connectionBlock) {
        this.record.connectionBlock = null;
        this.host.persist();
      }
      this.pvp = null; this.catalogsCache = c.catalogs;
      try {
        const eu = (c.estado as Record<string, unknown>).eu as Record<string, unknown> | undefined;
        this.host.saveGameCatalog?.(this.record.id, {
          savedAt: this.clock(), label: this.record.label, trainerLevel: eu?.level ?? null,
          bossesCatalogo: c.catalogs.bossesCatalogo ?? null, bossesJogaveis: c.catalogs.bossesJogaveis ?? null,
          tiposBoost: c.catalogs.tiposBoost ?? null, lojaProdutos: c.catalogs.lojaProdutos ?? null,
          chanceShiny: c.catalogs.chanceShiny ?? null, chanceBossToken: c.catalogs.chanceBossToken ?? null,
          tabelaTipos: c.catalogs.tabelaTipos ?? null, hunts: c.catalogs.hunts ?? null, pokemons: (c.estado as Record<string, unknown>).pokemons ?? null,
        });
      } catch { /* catálogo é auxiliar */ }
      this.updateRmtPlan(this.clock(), this.shouldFarmForGoal()); this.engine.tick(); this.host.changed(); });
    c.on('estado', () => this.host.changed());
    c.on('campo', (slug: string) => { this.huntSlug = slug; this.economy.onHuntChanged(slug); this.engine.onHuntChanged(slug); this.hunt.onHuntChanged(slug);
      this.commands.confirm('engine', 'hunt.select');
      if (!this.hunt.pending) this.commands.confirm('manual', 'hunt.select');
      this.host.changed(); });
    c.on('estado', (e: EstadoState) => {
      if (this.client === c) {
        field.observe(e.activeId);
        if (e.pokedex && typeof e.pokedex === 'object' && !Array.isArray(e.pokedex)) {
          const dex = { ...(e.pokedex as Dict), ...e.dex };
          const seen = Object.values(dex).reduce<number>((sum, entry) => {
            const count = Number((entry as Dict | null)?.sv);
            return sum + (Number.isSafeInteger(count) && count > 0 ? count : 0);
          }, 0);
          const increase = shinySeen === null ? 0 : seen - shinySeen;
          shinySeen = seen;
          if (increase > 0 && c.isOnline) {
            this.record.recentShinySightings = [{ ts: this.clock(), count: increase }, ...(this.record.recentShinySightings ?? [])].slice(0, 50);
            this.centralDirty = true;
            this.host.alert('shiny_seen', this, increase === 1 ? '1 shiny avistado' : `${increase} shinies avistados`);
          }
        }
        if (!this.record.fieldLog && e.activeId) {
          this.record.fieldLog = readFieldLog(undefined, this.clock());
          this.centralDirty = true;
        }
      }
      this.commands.observedState();
      if (e.automation && typeof e.automation === 'object') {
        const owner = this.vip.observe(e.automation as Dict, this.clock());
        if (owner) this.commands.confirm(owner, 'auto.set');
      }
      const srv = Number((e as Dict).servidorAgora);
      if (Number.isFinite(srv) && srv > 0) this.serverSkew = Date.now() - srv;
      this.rememberAvatar(e);
      if (enrichCaptures(this.record.recentCaptures, e.pokemons, this.clock())) this.centralDirty = true;
      this.resolveLateGrades(e.pokemons);
    });
    c.on('welcome', () => this.rememberAvatar(c.estado));
    c.on('erro', (err: GameError) => this.onGameError(err));
    c.on('throttle', (i: { read: number; write: number; complaints: number }) => this.pushDecision({
      ts: this.clock(), kind: 'warn',
      message: `O jogo pediu calma ("Devagar aí"): envio cai para ${Math.round(i.write * 60)} ações/min e ${Math.round(i.read * 60)} consultas/min e volta a subir aos poucos.`,
    }));
    c.on('fault', (e: unknown) => this.host.log('client_fault', { account: this.record.id, error: e instanceof Error ? (e.stack ?? e.message).slice(0, 800) : String(e).slice(0, 800) }));
    c.on('message', (msg: Dict) => {
      if (msg.t === 'market') this.onMarketMessage(msg);
      this.routines.onMessage(msg);
      this.sniper.onMessage(msg);
      this.progression.onMessage(msg);
    });
    c.on('batalha', (msg) => {
      const now = Date.now();
      this.stalledAlerted = false;
      this.economy.onBattle(msg);
      // Custo de consumíveis da rota pelos eventos de uso (bola/cura/revive), não pela queda de estoque.
      this.engine.onBattle(msg);
      for (const ev of Array.isArray(msg.ev) ? msg.ev as unknown[] : []) {
        const e = ev as Dict | null;
        if (e && e.k === 'hunt' && Number(e.trocaLivreEm) > 0) this.trocaHuntLivreEm = Number(e.trocaLivreEm);
        const tfa = e ? tfaRequestReason(e) : null;
        if (tfa) this.gate.halt(tfa);
        if (e && e.k === 'marketCriado') this.onListingCreated();
        if (e) this.xpMeter.add(e, now);
        const cap = capturedSpecies(e);
        if (cap) this.onTopCatchCapture(cap.pokeId);
        if (e && c === this.client && this.record.fieldLog && field.record(this.record.fieldLog, e)) this.centralDirty = true;
        if (e) this.recordCentral(e, this.clock());
      }
      // Captura sem IVs no evento: completa com o pokémon do estado (nota oficial e alerta de nota alta).
      const full = enrichCaptureEvents(msg, this.estado.pokemons);
      this.pendingGrades.track(full, this.clock(), findCaptureSpecies);
      for (const ev of this.metrics.ingestBattle(full, now, this.host.getMinGradeAlert?.(), findCaptureSpecies)) {
        if (ev.kind === 'wipe') {
          this.engine.onWipe();
          const at = this.clock();
          if (at - this.lastProgressionWipeAt >= WIPE_DEDUP_MS) { this.lastProgressionWipeAt = at; this.progression.onWipe(this.huntSlug); }
        }
        if (ev.kind === 'evolution') {
          this.pushDecision({ ts: now, kind: 'info', message: ev.detail });
          continue;
        }
        this.host.alert(ev.kind, this, ev.detail + (ev.kind === 'sale' ? ` (+${ev.value})` : ''));
      }
    });
    c.on('amigos', (msg) => {
      for (const dm of extractIncomingDms(msg, this.record.nick)) {
        const key = `${dm.from}|${dm.text}`;
        if (this.seenDms.has(key)) continue;
        this.seenDms.add(key);
        if (this.seenDms.size > 200) this.seenDms.delete(this.seenDms.values().next().value as string);
        this.host.alert('pm', this, `**${dm.from}**: ${dm.text}`);
      }
    });
    c.on('terminal', (info: { reason: string; code?: number }) => {
      if (info.code === 4001 || info.reason === 'sessao_tomada') {
        this.record.connectionBlock = 'session_taken';
        this.autoLight = false;
      }
      this.gate.halt(`sessão encerrada pelo jogo (${info.reason})`);
      (this.host.persistNow ?? this.host.persist).call(this.host);
      this.host.alert('session_taken', this, `Conexão encerrada: ${info.reason}. Reconexão automática desativada.`);
    });
    this.routines.reset();
    this.sniper.reset();
    this.economy.reset();
    this.progression.reset();
    this.listingPending = [];
    this.engine.setConfig(this.record.autopilot);
    c.start();
  }

  private readonly starterTracker = new StarterProgressTracker();

  private starterSampleKey(): string | null {
    if (!this.client?.isOnline || !this.huntSlug || this.record.safety?.paused || this.gate.halted || this.host.globalPaused?.()) return null;
    const area = accountPlace(this.estado, this.huntSlug);
    return area === 'hunt' || area === 'outland' ? JSON.stringify([this.huntSlug, this.estado.activeId]) : null;
  }

  stopClient(): void {
    this.starterTracker.observe(null, null, this.clock());
    this.gate.invalidate();
    this.marketReads = [];
    this.commands = new CommandBook();
    this.vip.reject();
    // Guarda a amostra de gold/h: reconexão curta na mesma hunt continua de onde parou.
    if (this.client) this.economy.suspend(this.huntSlug);
    this.pendingGrades.clear();
    this.client?.stop();
    // stop() already pushed the socket drop through the tap: the reading is suspended, then the tap goes away.
    this.farm.detach();
    this.client?.removeAllListeners();
    this.client = null;
    this.pvp = null;
    this.huntSlug = null;
    this.hunt.cancel();
    this.marketPending.clear();
    this.marketHistorySeq.clear();
    this.goalAsks.clear();
    this.goalQuotes.clear();
    this.marketNextAt = 0;
    this.pokemonPrices.reset();
    this.flushCentral(true);
    this.setStatus('idle');
  }

  /** Reconexão pedida pelo usuário: única saída do bloqueio de sessão tomada, nos dois modos. */
  reconnect(): void {
    if (this.disposed || !this.record.active) return;
    if (this.record.mode === 'light') { this.startClient(true); return; }
    if (!this.record.connectionBlock) return;
    // Modo visual: a própria página do jogo reconecta; o bloqueio sai só por este pedido explícito.
    this.record.connectionBlock = null;
    this.host.persist();
    this.startVisual();
  }

  /** ~1×/s */
  tick(now: number = this.clock()): void {
    this.managePower(now);
    this.farm.tick(now);
    this.starterTracker.observe(this.starterSampleKey(), readStarterKills(this.estado.pokemons[String(this.estado.activeId)]), now);
    if (this.client && this.downSince !== null && !this.downAlerted && now - this.downSince > 90_000) {
      this.downAlerted = true;
      this.host.alert('disconnected', this, 'Conta desconectada há mais de 90 segundos.');
    }
    if (!this.client?.isOnline) {
      this.engine.setPurchaseGoalActive(false);
      this.updateRmtPlan(now, false);
    }
    if (this.client?.isOnline) {
      this.hunt.tick(this.huntSlug);
      const automation = this.estado.automation;
      if (automation && typeof automation === 'object') {
        this.vip.flush(automation as Dict, now, this.vipContext(), packet => this.gate.send(packet, 'vip').ok);
      }
      const { goal } = this.currentPurchase();
      if (goal?.state === 'pending' && !this.sniper.pendingGoal(goal.id) && this.ledger.shopIntent()?.p.goalId !== goal.id) {
        this.updateGoalState(goal.id, 'review');
      }
      const farmForGoal = this.shouldFarmForGoal();
      this.engine.setPurchaseGoalActive(farmForGoal);
      this.updateRmtPlan(now, farmForGoal);
      this.progression.tick(farmForGoal, this.rmtDecision !== null);
      this.engine.tick();
      this.routines.tick();
      if (goal?.action === 'lot' && goal.state === 'active') this.sniper.requestGoal(goal.id, goal.itemId, goal.quantity);
      this.sniper.tick();
      if (goal?.action !== 'lot' || !this.sniper.pendingGoal(goal.id)) this.economy.tick();
      this.marketCycle(now);
      this.centralTick(now);
      if (this.listingPending.length && now - this.listingPending[0].at > 20_000) {
        const p = this.listingPending.shift()!;
        this.marketLast = `Sem confirmação do anúncio de ${p.label}.`;
        this.pushDecision({ ts: now, kind: 'warn', message: `mercado: o jogo não confirmou o anúncio de ${p.label}` });
      }
      const limit = this.host.getStalledMinutes() * 60_000;
      const last = this.metrics.lastEventAt ?? this.onlineSince;
      if (limit > 0 && !this.stalledAlerted && Date.now() - last > limit) {
        this.stalledAlerted = true;
        this.host.alert('stalled', this, `Sem eventos de batalha há mais de ${this.host.getStalledMinutes()} min.`);
      }
      this.stallTick();
    }
  }

  /** Escada de recuperação da batalha parada (stall.ts): troca de hunt, reconecta e, sem efeito, só alerta. */
  private stallTick(): void {
    const now = Date.now();
    const fighting = !!this.huntSlug && !naPracaDoCentro(this.estado) && !this.gate.halted && !this.record.safety?.paused && !this.host.globalPaused?.();
    const act = this.stall.tick(now, { lastXpAt: this.metrics.lastXpAt, onlineSince: this.onlineSince, fighting, canSwitch: this.engine.canSwitch });
    if (!act) return;
    const min = (ms: number) => Math.max(1, Math.round(ms / 60_000));
    switch (act.kind) {
      case 'recovered':
        this.pushDecision({ ts: this.clock(), kind: 'info', message: `Batalha voltou a render XP (parada por ${min(act.afterMs)} min).` });
        break;
      case 'switch':
        if (this.huntSlug) this.engine.onStall(this.huntSlug, STALL_QUARANTINE_MS, min(act.idleMs));
        break;
      case 'reconnect':
        this.pushDecision({ ts: this.clock(), kind: 'warn', message: `Batalha parada há ${min(act.idleMs)} min sem XP: reconectando a conta.` });
        this.startClient();
        break;
      case 'giveup':
        this.host.alert('stalled', this, `Sem XP há ${min(act.idleMs)} min (${act.reason}): parei de tentar até o XP voltar.`);
        break;
    }
  }

  private managePower(now: number): void {
    if (this.record.mode !== 'visual' || !this.view || this.disposed) return;
    const perf = this.host.getPerformanceConfig();
    if (this.ecoMode && perf.ecoAfterMin <= 0) { this.ecoMode = false; this.applyPerformance(); this.host.changed(); }
    const away = this.offScreenSince === null ? -1 : now - this.offScreenSince;
    if (!this.ecoMode && perf.ecoAfterMin > 0 && away >= perf.ecoAfterMin * 60_000) {
      this.ecoMode = true;
      this.applyPerformance();
      this.host.changed();
    }
    if (perf.lightAfterMin > 0 && away >= perf.lightAfterMin * 60_000 && !this.pending && now >= this.lightBackoffUntil) {
      const p = this.goLight({ auto: true }).finally(() => { if (this.pending === p) this.pending = null; });
      this.pending = p;
      void p.then(() => this.host.changed(), () => undefined);
      return;
    }
    if (perf.autoReloadMin > 0 && now - this.lastReloadAt >= perf.autoReloadMin * 60_000) this.reloadView();
  }

  /** Capturas que estavam sem nota e agora têm o pokémon completo no estado: nota e alerta de nota alta. */
  private resolveLateGrades(pokemons: Record<string, Dict>): void {
    for (const g of this.pendingGrades.resolve(pokemons, this.clock(), this.host.getMinGradeAlert?.(), findCaptureSpecies)) {
      this.metrics.lastCaptureGrade = g.grade;
      if (g.alert) this.host.alert('high_grade', this, `${g.name} · nota ${g.grade}/10`);
    }
  }

  // ---------------------------------------------------------------- Central do PokeIdle

  /** Captura e drops de um evento de batalha → listas recentes da conta (gravadas com atraso). */
  private recordCentral(e: Dict, now: number): void {
    const rec = captureFromEvent(e, this.estado.pokemons, (id, name) => speciesCatalog.find(id, name), now);
    if (rec) { this.record.recentCaptures = pushCapture(this.record.recentCaptures, rec); this.centralDirty = true; }
    // Boss prizes stay out of the hunt drop list: they are boss observations (farm), never merged by item here.
    const drops = e.k !== 'bossMorto' && Array.isArray(e.drops) && e.drops.length ? dropsFromEvent(e, itemIndex(this.catalogs.itensNossos)) : [];
    if (drops.length) { this.record.recentDrops = pushDrops(this.record.recentDrops, drops, now); this.centralDirty = true; }
  }

  private flushCentral(force = false, now = this.clock()): void {
    if (!this.centralDirty || (!force && now - this.centralSavedAt < CENTRAL_PERSIST_MS)) return;
    this.centralDirty = false;
    this.centralSavedAt = now;
    this.host.persist();
  }

  /**
   * Leituras da central no Modo Leve: guarda carteira e ficha de tempos em tempos e pede preço do que caiu, sem
   * martelar o jogo (uma consulta de pokémon a cada 90 s no máximo, market.medias a cada 15 min, só com algo a avaliar).
   */
  private centralTick(now: number): void {
    if (now - this.centralSnapAt >= CENTRAL_SNAPSHOT_MS) {
      this.centralSnapAt = now;
      const wallet = this.liveWallet(now);
      const card = this.liveTrainerCard(now);
      if (wallet) this.record.lastWallet = { ...wallet, live: false };
      if (card) this.record.lastTrainerCard = { ...card, live: false };
      if (wallet || card) this.centralDirty = true;
    }
    this.flushCentral(false, now);
    if (this.record.mode !== 'light' || this.gate.blockReason(now)) return;
    const want = capturesToPrice(this.record.recentCaptures, (id) => speciesCatalog.get(id), now);
    const ask = this.pokemonPrices.next(want, now);
    if (ask) {
      const seq = ++this.marketSeq;
      if (this.gate.send({ t: 'market.historicoGlobal', pagina: 0, seq, tipo: 'pokemon', moeda: ask.currency, busca: ask.name.slice(0, 40) }, 'central').ok) {
        this.pokemonPrices.asked(seq, ask, now);
        this.farmQueries.expect({ generation: this.gate.generation, seq, type: 'pokemon', itemId: ask.sp, currency: ask.currency }, now);
      }
    }
    const recentDrop = (this.record.recentDrops ?? []).some((d) => now - d.ts < 2 * 3_600_000);
    const fresh = this.marketAverages && now - this.marketAverages.at < CENTRAL_MEDIAS_MS;
    if (recentDrop && !fresh && now - this.centralMediasAt >= CENTRAL_MEDIAS_MS) {
      this.centralMediasAt = now;
      this.gate.send({ t: 'market.medias' });
    }
  }

  private updateRmtPlan(now: number, purchase: boolean): void {
    const cfg = this.record.autopilot;
    const enabled = cfg.mode === 'full' && cfg.strategicRmt !== false
      && (cfg.strategicRmt === true || (cfg.objective ?? 'xp') === 'xp') && playerLevel(this.estado) >= 200;
    if (!enabled || purchase || !this.goalModeEnabled()) {
      if (this.rmtDecision !== null) this.rmtEpoch++;
      this.rmtPlanner.pause();
      this.rmtAdvice = null;
      this.rmtDecision = null;
      this.nextRmtReview = 0;
      this.engine.setStrategicObjective(null);
      return;
    }
    if (now < this.nextRmtReview) return;
    this.nextRmtReview = now + 60_000;
    this.farm.view(now); // Refresh the bounded history available to the planner.
    const readings = this.farm.readings();
    const live = readings.liveVisit?.() ?? null;
    const activeBonus = (kind: 'shiny' | 'loot') => live?.context.boosts.some(boost =>
      boost.kind === kind && (boost.multiplier ?? 1) > 1 && (boost.expiresAt === null || boost.expiresAt > now - this.serverSkew)) ?? false;
    const visits = readings.previousVisits?.() ?? [];
    const priceFn = this.farmPriceFn();
    const rules = this.farmQueries.rules(this.catalogs.mercado);
    const ids = this.farmPricesEnabled() && this.farmQueries.currencies().includes('orb')
      ? [...new Set((this.record.recentDrops ?? []).slice(0, 16).map(drop => drop.itemId))] : [];
    const prices = ids.map(id => priceFn({ asset: { kind: 'item', id }, currency: 'orb', filters: {}, rules, now, lotQty: null }));
    const outland = this.engine.canTryOutland();
    const lootBoost = activeBonus('loot');
    const shinyBoost = activeBonus('shiny');
    const local = this.rmtPlanner.decide({
      now, prices, live, visits,
      outland,
      struggling: this.economy.teamHealth().level === 'struggling',
      availableGold: this.economy.goalBudget()?.available ?? null,
      shinyBoost, lootBoost,
    });
    if ((local.objective === 'drops' || local.objective === 'shiny') && now >= this.nextClaudeRmtReview) {
      const area = live?.context.area;
      const evidence: RmtEvidence = {
        field: rmtFieldEvidence(visits, this.estado.automation, now, now - this.serverSkew),
        starterAo2: this.starterProgress(now),
        boss300: boss300Penalty(this.catalogs.bossesJogaveis, this.estado.pokemons),
        level: playerLevel(this.estado), objective: local.objective,
        area: area === 'hunt' || area === 'outland' ? area : null,
        activeMinutes: Math.floor((live?.activeMs ?? 0) / 60_000),
        killsPerHour: live && !live.shortSample ? live.killsPerHour.value : null,
        netGoldPerHour: live && !live.shortSample ? live.netGoldPerHour.value : null,
        outlandAvailable: outland, lootBonus: lootBoost, shinyBonus: shinyBoost, testInProgress: this.rmtPlanner.testing,
        items: prices.filter(price => price.asset.kind === 'item' && price.sales.n >= 3
          && price.status === 'measured' && price.net.unit !== null)
          .slice(0, 8).map(price => ({ id: price.asset.id, comparableSales: price.sales.n, netGems: price.net.unit! })),
      };
      this.requestRmtAdvice(evidence, now);
    }
    const advice = this.rmtAdvice && now < this.rmtAdvice.expires ? this.rmtAdvice.plan : null;
    const canUseAdvice = advice && (local.objective === 'drops' || local.objective === 'shiny')
      && (!this.rmtPlanner.testing || advice.objective === local.objective)
      && (!shinyBoost || advice.objective === 'shiny') && (!lootBoost || shinyBoost || !outland || advice.objective === 'drops')
      && (advice.objective !== 'drops' || outland);
    const next = canUseAdvice ? {
      objective: advice.objective,
      title: advice.objective === 'drops' ? 'Claude · Loot na Outland' : 'Claude · Caçar Pokémon raros',
      reason: advice.reason,
      sources: advice.sources,
    } : local;
    if (next.title !== this.rmtDecision?.title || next.reason !== this.rmtDecision?.reason)
      this.pushDecision({ ts: now, kind: 'info', message: 'Plano RMT · ' + next.title + '. ' + next.reason });
    this.rmtDecision = next;
    this.engine.setStrategicObjective(next.objective);
  }

  private requestRmtAdvice(evidence: RmtEvidence, now: number): void {
    const review = this.host.adviseRmt?.(evidence, now);
    this.nextClaudeRmtReview = now + 3_600_000;
    if (!review) return;
    const epoch = this.rmtEpoch;
    void review.then(plan => {
      if (epoch !== this.rmtEpoch || !this.goalModeEnabled()) return;
      if (!plan) {
        this.pushDecision({ ts: this.clock(), kind: 'warn', message: 'Claude não devolveu um objetivo válido. Seguindo o plano local de RMT.' });
        return;
      }
      this.rmtAdvice = { plan, expires: now + 2 * 3_600_000 };
      this.nextRmtReview = 0;
      this.pushDecision({ ts: this.clock(), kind: 'info', message: 'Claude avaliou o plano de RMT.' });
      this.host.changed();
    }).catch((err: unknown) => {
      const status = err instanceof Error ? /^Claude HTTP (\d{3})$/.exec(err.message)?.[1] : undefined;
      this.pushDecision({ ts: this.clock(), kind: 'warn', message: 'Claude indisponível' + (status ? ' (HTTP ' + status + ')' : '') + '. Seguindo o plano local de RMT.' });
    });
  }

  private askRmtItemSales(now: number): boolean {
    if (!this.rmtDecision || !this.farmPricesEnabled()) return false;
    const probe = this.farmQueries.support.probe('item', 'orb');
    if (this.orbItemAsk) {
      if (now - this.orbItemAsk.at < MARKET_REPLY_WAIT_MS) return false;
      probe?.timedOut(now);
      this.orbItemAsk = null;
    }
    if (!probe?.probes(now)) return false;
    const { marketItems } = this.purchaseGoalCatalog();
    const drops = this.record.recentDrops ?? [];
    const drop = drops.find(d => marketItems.has(d.itemId) && now - d.ts < 3 * 3_600_000
      && now - (this.farmQueries.cache.answeredAt('item', d.itemId, 'orb') ?? -Infinity) > MARKET_HISTORY_TTL_MS);
    if (!drop) return false;
    const item = marketItems.get(drop.itemId)!;
    const seq = ++this.marketSeq;
    const query = { t: 'market.historicoGlobal', pagina: 0, seq, tipo: 'item', moeda: 'orb', busca: item.name.slice(0, 40) };
    if (!this.gate.send(query, 'central').ok) return false;
    this.farmQueries.expect({ generation: this.gate.generation, seq, type: 'item', itemId: drop.itemId, currency: 'orb' }, now);
    this.orbItemAsk = { at: now, seq };
    return true;
  }

  private liveWallet(now: number) {
    if (!this.client?.isOnline) return null;
    return readWallet(this.estado as unknown as Dict, itemIndex(this.catalogs.itensNossos), now);
  }

  private liveTrainerCard(now: number) {
    if (!this.client?.isOnline) return null;
    const pvp = this.pvp ?? (this.estado.pvp ? updatePvp(null, { rank: this.estado.pvp }) : null);
    return readTrainerProfile(this.estado, {
      nick: this.record.nick ?? null,
      level: playerLevel(this.estado),
      speciesTotal: speciesCatalog.countBelow(OUTLAND_POKE_MIN),
      serverNow: now - this.serverSkew,
      toLocal: (ms) => ms + this.serverSkew,
      pvp: pvp ? { points: pvp.points, position: pvp.position } : null,
      now,
    });
  }

  private centralView(now: number): Pick<AccountView, 'wallet' | 'trainerCard' | 'recentCaptures' | 'recentDrops'> {
    const items = itemIndex(this.catalogs.itensNossos);
    const rules = parseMarketRules(this.catalogs.mercado);
    const dropCtx = {
      items, tradable: rules.tradable, minGold: rules.minGold, averages: this.marketAverages,
      report: (id: string) => this.liquidity.report(id, now), now,
    };
    const capCtx = { species: (id: number) => speciesCatalog.get(id), prices: this.pokemonPrices, now };
    // Prices capability on: the first entries carry the per-currency evidence (F4); the rest keep the summary.
    const verified = this.farmPricesEnabled() ? this.farmQueries.rules(this.catalogs.mercado) : null;
    const priceFn = verified ? this.farmPriceFn() : null;
    const capDetail = verified ? { ...capCtx, rules: verified } : capCtx;
    const dropDetail = verified && priceFn ? {
      ...dropCtx,
      evidence: (itemId: number, currency: Currency) => priceFn({ asset: { kind: 'item', id: itemId }, currency, filters: {}, rules: verified, now, lotQty: null }),
    } : dropCtx;
    const wallet = this.liveWallet(now) ?? this.record.lastWallet;
    const trainerCard = this.liveTrainerCard(now) ?? this.record.lastTrainerCard;
    return {
      ...(wallet ? { wallet } : {}),
      ...(trainerCard ? { trainerCard } : {}),
      recentCaptures: (this.record.recentCaptures ?? []).map((c, i) => captureView(c, i < CENTRAL_DETAIL_LIMIT ? capDetail : capCtx)),
      recentDrops: (this.record.recentDrops ?? []).map((d, i) => dropView(d, i < CENTRAL_DETAIL_LIMIT ? dropDetail : dropCtx)),
    };
  }

  destroy(): void {
    this.disposed = true;
    this.stopClient();
    this.destroyView();
    this.farm.dispose();
  }

  /** Guarda o retrato do treinador quando muda, para a foto aparecer também no modo visual e após reiniciar. */
  private rememberAvatar(e: EstadoState): void {
    const look = readTrainerLook(e);
    if (!look || sameLook(look, this.record.avatar)) return;
    this.record.avatar = look;
    this.host.persist();
  }

  private starterProgress(now: number) {
    const starter = Object.values(this.estado.pokemons).find(p => p.starter === true && p.slot != null);
    const kills = readStarterKills(starter);
    if (!starter || kills === null) return undefined;
    const key = Number(starter.id) === Number(this.estado.activeId) ? this.starterSampleKey() : null;
    return this.starterTracker.progress(kills, key, now);
  }

  toView(): AccountView {
    const now = Date.now();
    const view: AccountView = {
      id: this.record.id,
      label: this.record.label,
      nick: this.record.nick,
      mode: this.record.mode,
      ecoMode: this.ecoMode,
      autoLight: this.autoLight,
      active: this.record.active,
      muted: !!this.record.muted,
      hasSession: this.hasSession,
      status: this.status,
      statusDetail: this.statusDetail,
      huntSlug: this.huntSlug,
      orbs: typeof this.estado.orbs === 'number' ? this.estado.orbs : null,
      place: accountPlace(this.estado, this.huntSlug),
      pvp: this.pvp ?? (this.estado.pvp ? updatePvp(null, { rank: this.estado.pvp }) : null),
      level: playerLevel(this.estado),
      metrics: this.metrics.snapshot(now),
      engine: this.engine.status(),
      autopilot: this.record.autopilot,
      extensions: { ...DEFAULT_EXTENSIONS, ...this.record.extensions },
      market: normalizeMarket(this.record.market),
      recentShinySightings: this.record.recentShinySightings,
      decisions: this.decisions.slice(-50),
      hunts: normalizeHunts(this.catalogs.hunts),
      huntSwitch: this.hunt.status as HuntSwitchStatus | null,
      automation: this.automationView(),
      purchaseGoal: this.purchaseGoalView(now),
      progressionConfig: normalizeProgression(this.record.progression),
      progression: this.progression.view(),
      avatar: (this.client ? readTrainerLook(this.estado) : null) ?? this.record.avatar ?? null,
      trainer: this.client?.isOnline ? readTrainerCard(this.estado) : null,
      bag: this.record.mode === 'light' && this.client?.isOnline ? {
        ...readBag(this.estado as unknown as Dict, this.economy.shop(), this.clock() - this.serverSkew, this.clock(), itemIndex(this.catalogs.itensNossos), this.record.fieldLog),
        starterProgress: this.starterProgress(this.clock()),
      } : null,
      onlineSince: this.status === 'online' && this.onlineSince > 0 ? this.onlineSince : null,
      ...this.centralView(now),
      goldSampleSince: this.economy.goldSampleSince(),
      goldSampleMinMs: METER_MIN_MS,
      farm: this.farm.view(),
    };
    const strategy = this.rmtDecision ?? chooseStrategicGoal(view, now);
    if (strategy) view.strategicGoal = strategy;
    return view;
  }

  /**
   * Liga o Autopilot completo: rotinas + economia + progressão de uma vez. A economia nasce ligada pelo modo
   * (resolveEconomy), salvo um desliga explícito da conta; compras no mercado, gemas, Boss Token e 2FA seguem desligados.
   */
  enterFullAutopilot(): void {
    this.record.routines = { ...normalizeRoutines(this.record.routines), enabled: true };
    this.record.progression = normalizeProgression(this.record.progression);
    this.pushDecision({ ts: this.clock(), kind: 'info', message: 'Autopilot completo ligado: rotinas, economia e progressão (Pokédex, rota por objetivo, build)' });
    this.host.persist();
  }

  setProgression(patch: Partial<ProgressionConfig>): void {
    this.record.progression = normalizeProgression({ ...normalizeProgression(this.record.progression), ...patch });
    this.host.persist();
  }

  setPurchaseGoal(input: unknown): PurchaseGoalResult {
    if (this.record.purchaseGoal?.state === 'pending') {
      return { ok: false, message: 'Aguarde a confirmação da compra em andamento.' };
    }
    const goal = parsePurchaseGoal(input);
    if (input !== null && !goal) return { ok: false, message: 'Confira o item, a quantidade e o limite em Gold.' };
    if (goal?.source === 'npc' && !this.goalShopEntry(goal)) {
      return { ok: false, message: 'Esse item está indisponível na loja do NPC em Gold.' };
    }
    if (goal?.action === 'lot' && (!this.matchUpgrade(goal) || (this.record.purchaseGoal?.state === 'done' && this.record.purchaseGoal.action === 'lot' && this.record.purchaseGoal.itemId === goal.itemId))) return { ok: false, message: 'O estoque ou a melhoria mudou. Revise a quantidade sugerida.' };
    const prior = this.record.purchaseGoal;
    this.record.purchaseGoal = goal ? { ...goal, id: randomUUID(), state: 'active' } : undefined;
    try {
      (this.host.persistNow ?? this.host.persist).call(this.host);
    } catch {
      this.record.purchaseGoal = prior;
      return { ok: false, message: 'Falha ao salvar a meta. Tente novamente.' };
    }
    this.goalQuotes.clear();
    this.goalAsks.clear();
    this.engine.setPurchaseGoalActive(this.shouldFarmForGoal());
    return { ok: true };
  }

  private updateGoalState(id: string, state: PurchaseGoal['state']): void {
    const goal = this.record.purchaseGoal;
    if (goal?.id !== id || goal.state === state) return;
    this.record.purchaseGoal = { ...goal, state };
    this.host.persist();
  }

  private goalShopEntry(goal: Pick<PurchaseGoal, 'kind' | 'itemId'>) {
    return this.purchaseGoalCatalog().shop.find(e => e.kind === goal.kind && e.id === goal.itemId);
  }

  private goalQuote(goal: PurchaseGoal) {
    const entry = goal.source === 'npc' ? this.goalShopEntry(goal) : undefined;
    const cached = this.goalQuotes.get(goal.id);
    const now = this.clock();
    const fresh = goal.source === 'market' && this.farmPricesEnabled() && cached !== undefined
      && cached.generation === this.gate.generation && now >= cached.at && now - cached.at < MARKET_CYCLE_MS + MARKET_REPLY_WAIT_MS;
    const total = goal.source === 'market' ? fresh ? cached.cost : goal.marketQuote : (entry?.price ?? 0) * goal.quantity;
    return { entry, cost: total && Number.isSafeInteger(total) && total > 0 ? total : null, fresh };
  }

  private upgrades() {
    if (!this.record.active || !this.client?.isOnline || this.record.mode !== 'light') return [];
    return upgradeGoals(this.estado as Dict, playerLevel(this.estado), this.purchaseGoalCatalog().marketRules.tradable);
  }

  private matchUpgrade(input: Pick<PurchaseGoal, 'itemId' | 'quantity'>) {
    return this.upgrades().some(({ goal }) => goal.itemId === input.itemId && goal.quantity === input.quantity);
  }

  private quoteGoals() {
    const saved = this.record.purchaseGoal;
    return saved && saved.state !== 'done' ? [saved] : this.upgrades().map(x => x.goal);
  }

  private currentPurchase() {
    const prior = this.record.purchaseGoal;
    const candidates = prior && prior.state !== 'done' ? [] : this.upgrades().filter(({ goal }) =>
      prior?.action !== 'lot' || prior.itemId !== goal.itemId);
    const price = (g: PurchaseGoal) => this.goalQuote(g).cost ?? Infinity;
    const suggestion = candidates.sort((a,b) => price(a.goal) - price(b.goal))[0];
    const cfg = normalizeSniper(this.record.sniper);
    if (suggestion && cfg.enabled && cfg.autoUpgrades && !cfg.dryRun && this.farmPricesEnabled()) {
      suggestion.goal.action = 'lot';
      suggestion.goal.maxGold = Math.min(cfg.dailyGoldCap, normalizeMarket(this.record.market).maxSpendPerDay, 200_000);
    }
    return { suggestion, goal: suggestion?.goal ?? prior ?? null };
  }

  private lotEnabled(goal: PurchaseGoal) {
    const cfg = normalizeSniper(this.record.sniper);
    if (!this.farmPricesEnabled() || !cfg.enabled || cfg.dryRun) return false;
    return goal.id.startsWith('upgrade-') ? cfg.autoUpgrades === true : !normalizeMarket(this.record.market).dryRun;
  }

  private lotReserve(goal: PurchaseGoal) {
    const min = normalizeSniper(this.record.sniper).minGoldReserve;
    return goal.id.startsWith('upgrade-') ? Math.max(100_000, min, normalizeMarket(this.record.market).minGoldReserve) : min;
  }

  private lotDailyLeft(goal: PurchaseGoal): number {
    const now = this.clock();
    const cap = normalizeSniper(this.record.sniper).dailyGoldCap;
    return Math.min(this.ledger.left('sniperGold', goal.id.startsWith('upgrade-') ? Math.min(cap, 200_000) : cap, now),
      this.ledger.left('marketGold', normalizeMarket(this.record.market).maxSpendPerDay, now));
  }

  private lotLimit(id: string): number {
    const { goal: g } = this.currentPurchase();
    if (g?.id !== id || g.action !== 'lot' || g.state !== 'active' || !this.goalModeEnabled()
      || this.ledger.shopIntent() || !this.matchUpgrade(g)) return 0;
    if (!this.lotEnabled(g)) return 0;
    const gold = Number(this.estado.gold);
    if (!Number.isSafeInteger(gold)) return 0;
    const { cost, fresh } = this.goalQuote(g);
    const budget = Math.min(gold - this.lotReserve(g), this.lotDailyLeft(g), this.sniper.budget(this.clock()).value, this.economy.goalBudget()?.available ?? 0, g.maxGold);
    return fresh && cost && cost <= budget ? cost : 0;
  }

  private goalModeEnabled(): boolean {
    const mode = this.record.autopilot.mode;
    return this.record.active && this.record.mode === 'light' && !!this.client?.isOnline
      && (mode === 'meta-rush' || mode === 'full') && !this.host.globalPaused?.()
      && !this.record.safety?.paused && !this.gate.halted;
  }

  private shouldFarmForGoal(): boolean {
    const { goal } = this.currentPurchase();
    if (!goal || goal.action === 'preview' || !this.goalModeEnabled()) return false;
    if (goal.state === 'pending') return true;
    if (goal.state !== 'active') return false;
    if (goal.action === 'lot' && (!this.matchUpgrade(goal) || !this.lotEnabled(goal))) return false;
    const { cost } = this.goalQuote(goal);
    if (cost === null || cost > goal.maxGold) return false;
    const budget = this.economy.goalBudget();
    if (!budget) return false;
    if (goal.action === 'lot') {
      if (cost > this.lotDailyLeft(goal)) return false;
      return budget.available < cost || Number(this.estado.gold) < cost + this.lotReserve(goal);
    }
    if (budget.available < cost) return true;
    const economy = this.economyConfig();
    return goal.action === 'buy' && economy.enabled && economy.progressBuys && budget.spendable >= cost;
  }

  private goalOrder(freeGold: number): Purchase | undefined {
    const goal = this.record.purchaseGoal;
    if (!goal || goal.source !== 'npc' || goal.action !== 'buy' || goal.state !== 'active' || !this.goalModeEnabled()) return;
    const { entry, cost } = this.goalQuote(goal);
    if (!entry || cost === null || cost > goal.maxGold || cost > freeGold) return;
    return { goalId: goal.id, entry, cost, qty: goal.quantity, why: 'meta de compra autorizada', tier: 'progress', by: 'Meta de compra' };
  }

  private purchaseGoalCatalog() {
    const catalogs = this.catalogs;
    if (this.goalCatalog?.catalogs === catalogs) return this.goalCatalog;
    const marketRules = parseMarketRules(catalogs.mercado);
    const marketItems = new Map<number, CatalogItem>();
    if (marketRules.tradable) {
      for (const item of parseItemCatalog(catalogs.itensNossos)) {
        if (marketRules.tradable.has(item.id)) marketItems.set(Number(item.id), item);
      }
    }
    const marketOptions = [...marketItems]
      .map(([id, item]) => ({ id, name: item.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const shop = parseShop(catalogs).filter(e => e.buyable);
    const options = shop.map(({ kind, id, name, price }) => ({ kind, id, name, price }));
    return this.goalCatalog = { catalogs, shop, options, marketOptions, marketItems, marketRules };
  }

  teamPurchaseBudget(): number | null {
    if (!this.record.active || this.record.mode !== 'light' || !this.client?.isOnline) return null;
    return this.economy.goalBudget()?.available ?? null;
  }

  teamMarketStock(ids: ReadonlySet<number>) {
    if (!this.record.active || this.record.mode !== 'light' || !this.client?.isOnline) return null;
    const { catalogs, marketRules: rules, marketItems } = this.purchaseGoalCatalog();
    if (!rules.tradable) return null;
    const entries: CatalogItem[] = [];
    for (const id of ids) {
      const item = marketItems.get(id);
      if (item) entries.push(item);
    }
    const candidates = pickMarketDrops(this.estado as unknown as Dict, entries, { limit: ids.size, tradable: rules.tradable });
    const now = this.clock();
    const stock = new Map<number, { quantity: number; name: string }>();
    for (const item of candidates) {
      if (!listingBlock(this.marketListed, item.itemId, now, rules)) {
        stock.set(Number(item.itemId), { quantity: item.qty, name: item.name });
      }
    }
    return { stock, minGold: rules.minGold, rules: this.farmQueries.rules(catalogs.mercado) };
  }

  private purchaseGoalView(now: number): PurchaseGoalView {
    const { suggestion, goal } = this.currentPurchase();
    const connected = this.record.mode === 'light' && this.client?.isOnline;
    const catalog = connected ? this.purchaseGoalCatalog() : null;
    const view: PurchaseGoalView = {
      goal, suggestion: suggestion?.reason, options: catalog?.options ?? [], marketOptions: catalog?.marketOptions ?? [],
      itemName: null, quoteSource: null, cost: null, missingGold: null, minutes: null, route: null, status: '',
    };
    if (!goal) return view;
    const { entry, cost, fresh } = this.goalQuote(goal);
    view.itemName = entry?.name ?? view.marketOptions.find(i => i.id === goal.itemId)?.name ?? `Item #${goal.itemId}`;
    view.cost = cost;
    view.quoteSource = cost === null ? null : goal.source === 'npc' ? 'npc' : fresh ? 'market' : 'manual';
    const running = this.goalModeEnabled();
    const budget = connected ? this.economy.goalBudget() : null;
    view.availableGold = budget?.available ?? null;
    view.missingGold = budget && cost !== null ? Math.max(0, cost - budget.available) : null;
    view.route = this.huntSlug;
    const rate = this.huntSlug && connected ? this.farm.readings().current(this.huntSlug)?.netGoldPerHour : null;
    view.goldPerHour = rate?.status === 'measured' && (rate.value ?? 0) > 0 ? rate.value : null;
    if (view.missingGold === 0) view.minutes = 0;
    else if (view.missingGold !== null && view.goldPerHour !== null) {
      const minutes = Math.ceil(view.missingGold * 60 / view.goldPerHour);
      if (Number.isSafeInteger(minutes)) view.minutes = minutes;
    }
    if (goal.state === 'done') view.status = 'Compra confirmada. Objetivo da conta retomado.';
    else if (goal.state === 'review') view.status = 'Compra não confirmada. Confira a mochila antes de criar outra meta.';
    else if (goal.state === 'pending') view.status = 'Aguardando confirmação no inventário.';
    else if (goal.action === 'lot' && !this.matchUpgrade(goal)) view.status = 'Estoque ou melhoria mudou. Revise a meta.';
    else if (cost === null) view.status = fresh ? 'Ofertas em Gold insuficientes para o lote.'
      : goal.source === 'market' && !normalizeMarket(this.record.market).enabled ? 'Ligue a extensão Mercado para cotar.'
      : goal.source === 'market' && !this.goalAsks.has(goal.itemId) && this.marketNextAt > now + MARKET_FIRST_DELAY_MS
        ? 'Sem cotação confirmada. Nova tentativa na próxima rodada.' : 'Aguardando cotação em Gold.';
    else if (suggestion && goal.action === 'lot' && cost > goal.maxGold) view.status = 'Compra automática acima do teto de ' + goal.maxGold.toLocaleString('pt-BR') + ' Gold. Mantendo a rota.';
    else if (cost > goal.maxGold) view.status = 'Preço acima do limite da meta.';
    else if (goal.action === 'preview') view.status = suggestion ? 'Sugestão automática. Sem autorização de gasto.' : 'Simulação.';
    else if (goal.action === 'lot' && !this.lotEnabled(goal)) view.status = 'Compra bloqueada. Mercado e Sniper precisam estar ativos e fora da simulação.';
    else if (!running) view.status = this.record.mode === 'light' && this.client?.isOnline
      ? this.gate.blockReason(now) ?? 'Selecione Autopilot Completo ou Meta Rush.'
      : 'Aguardando conexão no Modo Leve.';
    else if (view.missingGold === null) view.status = 'Aguardando saldo.';
    else if (goal.action === 'lot' && cost > this.lotDailyLeft(goal)) view.status = 'Acima do saldo diário do Mercado ou Sniper.';
    else if (view.missingGold > 0) view.status = 'Juntando Gold.';
    else if (goal.action === 'lot') view.status = this.gate.blockReason(now) ?? (this.lotLimit(goal.id) ? 'Aguardando nova cotação do lote.' : 'Aguardando reserva livre ou suprimentos.');
    else if (goal.action === 'farm') view.status = 'Saldo suficiente. Compra manual.';
    else if (!this.economyConfig().enabled || !this.economyConfig().progressBuys) view.status = 'Compras da Progressão desligadas na Economia.';
    else if (budget && budget.spendable < cost) view.status = 'Saldo suficiente. Aguardando espaço no teto diário.';
    else view.status = this.gate.blockReason(now) ?? 'Na fila de compra, depois dos suprimentos.';
    return view;
  }

  /** Pausa manual desta conta (persistida). */
  setPaused(paused: boolean): void {
    if (paused) this.gate.invalidate();
    this.record.safety = { paused, haltReason: this.gate.halted, haltedAt: this.record.safety?.haltedAt ?? null };
    this.pushDecision({ ts: this.clock(), kind: 'info', message: paused ? 'Automação pausada nesta conta' : 'Automação desta conta retomada' });
    this.host.persist();
  }

  private automationView(): AutomationView {
    if (this.host.globalPaused?.()) this.gate.invalidate();
    const now = this.clock();
    const online = this.record.mode === 'light' && !!this.client?.isOnline;
    const market = normalizeMarket(this.record.market);
    const sniper = normalizeSniper(this.record.sniper);
    const spend = this.ledger.data(now);
    const block = this.gate.blockReason(now);
    const offline = this.record.mode !== 'light' ? 'Precisa do Modo Leve: no modo visual quem joga é a página do jogo.' : 'Aguardando a conexão com o jogo.';
    const e = this.engine.status();
    const modeLabel = { manual: 'Hunt manual', 'meta-rush': 'Meta Rush', 'outland-farm': 'Outland', full: 'Autopilot completo' }[e.mode];
    const hunt = e.fallback ?? e.warning ?? (e.mode === 'manual' ? null : e.huntSlug ? `Caçando em ${e.huntSlug}.` : null);
    const sw = this.hunt.status;
    const tradable = parseMarketRules(this.catalogs.mercado).tradable;
    const catalog = parseItemCatalog(this.catalogs.itensNossos);
    return {
      online,
      paused: !!this.record.safety?.paused,
      globalPaused: !!this.host.globalPaused?.(),
      halted: this.gate.halted,
      backoffUntil: this.gate.backoffUntil > now ? this.gate.backoffUntil : null,
      rate: { lastMinute: this.gate.lastMinute(now), limit: this.gate.limit },
      routinesConfig: normalizeRoutines(this.record.routines),
      routines: this.routines.routineViews(),
      status: {
        autopilot: !online ? offline : `${modeLabel}${hunt ? `: ${hunt}` : '.'} ${this.routines.summary()}`,
        market: !market.enabled ? 'Desligado nesta conta.' : !online ? offline : block ? `${block}.`
          : `${market.dryRun ? 'Simulação. ' : ''}${this.marketLast ?? 'Primeira rodada em instantes.'} Próxima rodada em ${Math.max(1, Math.ceil(Math.max(0, this.marketNextAt - now) / 60_000))} min.`,
        sniper: !sniper.enabled ? 'Desligado nesta conta.' : !online ? offline : this.sniper.status,
        hunt: sw ? sw.message : this.record.mode === 'light' ? 'Pronto para trocar de hunt.' : 'Abre o atalho oficial na janela do jogo.',
      },
      spend: {
        sniperGold: spend.sniperGold, sniperCap: sniper.dailyGoldCap,
        restockGold: spend.restockGold, restockCap: this.record.autopilot.autoRestock.maxGoldPerDay ?? 100000,
        marketGold: spend.marketGold, marketCap: market.maxSpendPerDay,
        listings: spend.listings, listingsCap: market.maxListingsPerDay,
        raidTokens: this.ledger.raidTokensFor(raidIdNow(now - this.serverSkew)),
      },
      sniper,
      marketItems: catalog.filter((c) => !tradable || tradable.has(c.id)).map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
      economy: this.economy.view(),
    };
  }
}
