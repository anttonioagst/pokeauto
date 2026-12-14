// Tipos compartilhados entre main, preload e renderer.
import type { InsightsView } from './insights';
import type { ActivityFileEvent } from './activity';
import type { FarmHistoryV1, FarmView, PriceEvidence, ResetMeasurementResult } from './farm';

export const MAX_ACCOUNTS = 4;

export type AccountMode = 'visual' | 'light';
/** 'full' = Autopilot completo: rotinas + economia + progressão (Pokédex, rotas por objetivo, build). */
export type AutopilotMode = 'manual' | 'meta-rush' | 'outland-farm' | 'full';
export type ConnStatus = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'terminal' | 'offline';
export type AlertKind = 'shiny' | 'shiny_seen' | 'drop_raro' | 'wipe' | 'stalled' | 'session_taken' | 'sale' | 'pm' | 'no_items' | 'outbid' | 'high_grade' | 'disconnected';
export type Tab = 'dashboard' | 'view' | 'autopilot' | 'lives' | 'alerts';
export type NavSection = 'home' | 'inventory' | 'activity' | 'catalog' | 'vote' | 'accounts' | 'farming-twitch' | 'farming-kick' | 'extensions' | 'settings';
export type AccountsLayout = 'focus' | 'grid' | 'columns';
export type SettingsSection = 'account' | 'plan' | 'general' | 'performance' | 'notifications' | 'help' | 'about';
export type Starter = 'squirtle' | 'charmander' | 'bulbasaur' | null;

export interface AutoSetConfig {
  autoBallAteCapturar: boolean;
  autoBallSemParar: boolean;
  autoPotion: boolean;
  autoRevive: boolean;
  ballIds: number[];
}

/** O que o ranking de hunts otimiza. 'drops' = itens por hora (igual a FarmObjective em ./farm). */
export type HuntObjective = 'xp' | 'gold' | 'shiny' | 'drops';
/** Risco pelas mortes/h medidas na hunt (`null` = sem dados). */
export type HuntRisk = 'low' | 'medium' | 'high' | null;

/** Desempenho medido de uma hunt desde que o app abriu (acumulado por hunt). */
export interface HuntMetric {
  slug: string;
  xpPerHour: number;
  goldPerHour: number;
  killsPerHour: number;
  shinies: number;
  deaths: number;
  deathsPerHour: number;
  minutes: number;
  risk: HuntRisk;
  /** Ouro do abate menos consumíveis, por hora; `null` = custo da rota ainda desconhecido. */
  netGoldPerHour?: number | null;
  /** Bolas, curas e revives gastos por hora, a preço de loja; `null` = desconhecido. */
  consumablesPerHour?: number | null;
  /** XP/h descontado o XP perdido nas mortes. */
  netXpPerHour?: number;
  /** 'battle': contador de abates; 'wallet': só ganhos da carteira. */
  goldSource?: 'battle' | 'wallet';
}

export interface AutopilotConfig {
  mode: AutopilotMode;
  starter: Starter;
  /** Se true, o engine envia `auto.set` (automações nativas VIP; o servidor decide se aceita). */
  manageAuto: boolean;
  auto: AutoSetConfig;
  /** `maxGoldPerDay`: teto de ouro gasto por dia (horário de Brasília) no reestoque automático. */
  autoRestock: { enabled: boolean; minPotions: number; minRevives: number; qty: number; maxGoldPerDay?: number };
  benchmarkSec: number;
  lockMin: number;
  cooldownSec: number;
  quarantineMin: number;
  wipesToQuarantine: number;
  /** O que o ranking de hunts otimiza; ausente = 'xp'. */
  objective?: HuntObjective;
  /** Automatic goal selection after the Johto unlock in Full mode. */
  strategicRmt?: boolean;
  /** Espécie-alvo do objetivo shiny (id da espécie); ausente ou null = sem alvo. */
  shinyTargetId?: number | null;
}

export interface ExtensionsConfig {
  huntBar: boolean;
  rotomSniper: boolean;
}

export const DEFAULT_EXTENSIONS: ExtensionsConfig = { huntBar: false, rotomSniper: false };

export interface MarketConfig {
  enabled: boolean;
  /** Só registra decisões; não envia market.criar/shop.buy. */
  dryRun: boolean;
  discountPct: number;
  minSamples: number;
  minProfitPct: number;
  minGoldReserve: number;
  maxSpendPerRun: number;
  autoSellDrops: boolean;
  saleReserves?: Record<string, number>;
  autoRestockSupplies: boolean;
  /** Teto de anúncios reais por dia (horário de Brasília). */
  maxListingsPerDay: number;
  /** Teto de ouro por dia na reposição de suprimentos pelo Mercado. */
  maxSpendPerDay: number;
}

export const DEFAULT_MARKET: MarketConfig = {
  enabled: false, dryRun: true, discountPct: 2, minSamples: 3, minProfitPct: 5,
  minGoldReserve: 50000, maxSpendPerRun: 100000, autoSellDrops: true, autoRestockSupplies: false,
  maxListingsPerDay: 10, maxSpendPerDay: 200000, saleReserves: {},
};

export function normalizeMarket(m?: Partial<MarketConfig>): MarketConfig {
  const d = DEFAULT_MARKET;
  const num = (v: unknown, def: number, min: number, max = Infinity) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  return {
    enabled: bool(m?.enabled, d.enabled),
    dryRun: bool(m?.dryRun, d.dryRun),
    discountPct: num(m?.discountPct, d.discountPct, 0, 25),
    minSamples: Math.round(num(m?.minSamples, d.minSamples, 1)),
    minProfitPct: num(m?.minProfitPct, d.minProfitPct, 0),
    minGoldReserve: Math.round(num(m?.minGoldReserve, d.minGoldReserve, 0)),
    maxSpendPerRun: Math.round(num(m?.maxSpendPerRun, d.maxSpendPerRun, 0)),
    saleReserves: Object.fromEntries(Object.entries(m?.saleReserves ?? {}).filter(([id, qty]) =>
      /^[1-9]\d{0,9}$/.test(id) && Number.isSafeInteger(qty) && qty >= 0).slice(0, 500)),
    autoSellDrops: bool(m?.autoSellDrops, d.autoSellDrops),
    autoRestockSupplies: bool(m?.autoRestockSupplies, d.autoRestockSupplies),
    maxListingsPerDay: Math.round(num(m?.maxListingsPerDay, d.maxListingsPerDay, 0, 20)),
    maxSpendPerDay: Math.round(num(m?.maxSpendPerDay, d.maxSpendPerDay, 0)),
  };
}

// ---------------------------------------------------------------- automação (rotinas, sniper, segurança)

/** Objetivos do painel. Os que têm comando no jogo viram rotina; os outros ficam manuais com o motivo. */
export type RoutineId = 'passe' | 'prey' | 'potions' | 'vote' | 'topcatch' | 'raid' | 'showdown' | 'market' | 'route';

/** Top Catch: início da semana (UTC ms), desde quando o app conta e as espécies capturadas com bola. */
export interface TopCatchState { week: number; since: number; caught: number[] }

export interface RoutinesConfig {
  /** Liga as rotinas do Autopilot nesta conta (só em Modo Leve). */
  enabled: boolean;
  passe: boolean;
  prey: boolean;
  potions: boolean;
  raid: boolean;
  showdown: boolean;
  /** Religar Usar Poções / Usar Revive / Voltar à hunt quando estiverem desligados (gastam itens). */
  fixAutomations: boolean;
  /** Raid gasta 1 Boss Token sem volta: false = só simula. */
  raidSpendToken: boolean;
}

export const DEFAULT_ROUTINES: RoutinesConfig = {
  enabled: false, passe: true, prey: true, potions: true, raid: false, showdown: false, fixAutomations: false, raidSpendToken: false,
};

export function normalizeRoutines(r?: Partial<RoutinesConfig>): RoutinesConfig {
  const d = DEFAULT_ROUTINES;
  const b = (k: keyof RoutinesConfig) => (typeof r?.[k] === 'boolean' ? r[k] as boolean : d[k]);
  return {
    enabled: b('enabled'), passe: b('passe'), prey: b('prey'), potions: b('potions'), raid: b('raid'), showdown: b('showdown'),
    fixAutomations: b('fixAutomations'), raidSpendToken: b('raidSpendToken'),
  };
}

export interface SniperTarget { itemId: string; maxPrice: number; maxQty: number }

export interface SniperConfig {
  autoUpgrades?: boolean;
  enabled: boolean;
  /** Só registra o que compraria; não envia market.comprarLote. */
  dryRun: boolean;
  /** Teto de ouro por dia (horário de Brasília). */
  dailyGoldCap: number;
  /** Nunca deixa o ouro da conta abaixo disso. */
  minGoldReserve: number;
  /** Minutos entre consultas (com variação aleatória). */
  intervalMin: number;
  targets: SniperTarget[];
}

export const DEFAULT_SNIPER: SniperConfig = { enabled: false, dryRun: true, dailyGoldCap: 200000, minGoldReserve: 100000, intervalMin: 5, targets: [] };
export const MAX_SNIPER_TARGETS = 8;

export function normalizeSniper(s?: Partial<SniperConfig>): SniperConfig {
  const d = DEFAULT_SNIPER;
  const num = (v: unknown, def: number, min: number, max = Infinity) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : def;
  const targets: SniperTarget[] = [];
  for (const t of Array.isArray(s?.targets) ? s!.targets : []) {
    const id = String(t?.itemId ?? '').trim();
    if (!/^\d{1,9}$/.test(id) || targets.some((x) => x.itemId === id)) continue;
    targets.push({ itemId: id, maxPrice: num(t.maxPrice, 0, 1), maxQty: num(t.maxQty, 1, 1, 100000) });
    if (targets.length >= MAX_SNIPER_TARGETS) break;
  }
  return {
    enabled: typeof s?.enabled === 'boolean' ? s.enabled : d.enabled,
    dryRun: typeof s?.dryRun === 'boolean' ? s.dryRun : d.dryRun,
    ...(s?.autoUpgrades === true ? { autoUpgrades: true } : {}),
    dailyGoldCap: num(s?.dailyGoldCap, d.dailyGoldCap, 0),
    minGoldReserve: num(s?.minGoldReserve, d.minGoldReserve, 0),
    intervalMin: num(s?.intervalMin, d.intervalMin, 2, 120),
    targets,
  };
}

// ---------------------------------------------------------------- progressão (Autopilot completo)

/** Partes da progressão. Todas são de custo zero (só a captura gasta bola, que vem da Economia). */
export interface ProgressionConfig {
  /** Capturar as espécies que faltam na Pokédex nas hunts liberadas. */
  capture: boolean;
  /** Escolher a hunt pelo objetivo (captura, gold, XP). */
  routes: boolean;
  /** Prey Picker: escolher o pokémon da cartela pela hunt. */
  prey: boolean;
  /** Garagem: equipar a melhor bike. */
  bike: boolean;
  /** XP Share: preencher os postos das casas com a equipe que não luta. */
  xpShare: boolean;
  /** Auto Coleção protegendo P4, P5, shiny e lendário. */
  autoColecao: boolean;
  /** Garantir um pokémon ativo na equipe. */
  team: boolean;
  /** Inicial primeiro: o inicial fica em campo (o plano é subir ele antes do resto). Desligado = o de maior nível. */
  starterFirst: boolean;
  /**
   * Evoluir sozinho (desligado por padrão): pokemon.evoluir quando o nível chegou e a pedra já está na bolsa.
   * Nunca compra pedra, nunca usa Shiny Stone, não mexe em evolução com mais de um destino nem em quem está em `noEvolve`.
   */
  autoEvolve: boolean;
  /** Pokémon (id) que o jogador pediu para não evoluir. */
  noEvolve: number[];
  /**
   * Treinar o time (desligado por padrão): com o foco bem acima do resto e a hunt segura para o mais fraco, ele luta
   * por um bloco; volta o foco se o XP/h cair demais, se ele desmaiar ou houver nocaute.
   */
  trainTeam: boolean;
  /** Tempo máximo tentando capturar uma espécie antes de pular para a próxima. */
  captureMinutes: number;
  /** Tempo mínimo num objetivo antes de reavaliar (não troca a cada minuto). */
  holdMinutes: number;
  /** Abaixo disso de gold, o objetivo vira farm de gold. */
  goldTarget: number;
}

export const DEFAULT_PROGRESSION: ProgressionConfig = {
  capture: true, routes: true, prey: true, bike: true, xpShare: true, autoColecao: true, team: true, starterFirst: true,
  autoEvolve: false, noEvolve: [], trainTeam: false,
  captureMinutes: 20, holdMinutes: 30, goldTarget: 20000,
};

export function normalizeProgression(p?: Partial<ProgressionConfig>): ProgressionConfig {
  const d = DEFAULT_PROGRESSION;
  const b = (k: keyof ProgressionConfig) => (typeof p?.[k] === 'boolean' ? p[k] as boolean : d[k] as boolean);
  const num = (v: unknown, def: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : def;
  return {
    capture: b('capture'), routes: b('routes'), prey: b('prey'), bike: b('bike'), xpShare: b('xpShare'), autoColecao: b('autoColecao'), team: b('team'),
    starterFirst: b('starterFirst'), autoEvolve: b('autoEvolve'), trainTeam: b('trainTeam'),
    noEvolve: Array.isArray(p?.noEvolve)
      ? [...new Set(p.noEvolve.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200) : [],
    captureMinutes: num(p?.captureMinutes, d.captureMinutes, 3, 240),
    holdMinutes: num(p?.holdMinutes, d.holdMinutes, 10, 240),
    goldTarget: num(p?.goldTarget, d.goldTarget, 0, 1e12),
  };
}

/** Pedido de compra de progressão que a PROGRESSÃO faz à ECONOMIA (ela decide, dentro dos tetos). */
export interface ProgressionPurchaseRequest {
  kind: 'balls' | 'bike' | 'boost';
  reason: string;
  ballId?: number;
  qty?: number;
}

/**
 * O que a PROGRESSÃO usa da ECONOMIA. Interface mínima até `electron/automation/economy.ts` existir:
 * o runtime injeta a implementação dela; sem ela, vale o recuo local (bola do estoque, pedido só registrado).
 */
export interface ProgressionEconomy {
  /**
   * Bola para tentar capturar o alvo (id do catalogoBolas); null = sem bola agora. `minutes` = janela da captura
   * (a Economia escolhe a bola mais barata com boa chance de capturar nela); `value` padrão 'high' (Pokédex).
   */
  ballFor(target: { pokeId: number; name: string; huntLevel: number; minutes?: number; value?: 'high' | 'low' }): number | null;
  /** Pedido de compra (bike, boost, bolas). Não compra na hora: a Economia decide. */
  request(req: ProgressionPurchaseRequest): void;
}

export type ProgressionObjective = 'capture' | 'gold' | 'xp' | 'idle';
export type BuildPartId = 'prey' | 'bike' | 'xpShare' | 'autoColecao' | 'team' | 'evolve' | 'endgame';

export interface ProgressionView {
  /** Só roda no modo Autopilot completo. */
  active: boolean;
  objective: ProgressionObjective;
  /** "Subir ao nível 25 para liberar 40 hunts novas". */
  goal: string;
  /** O que o Autopilot está fazendo neste objetivo. */
  now: string;
  next: string;
  blockers: string[];
  capture: {
    target: { pokeId: number; name: string; slug: string; huntLevel: number } | null;
    method: 'vip' | 'manual' | null;
    startedAt: number | null;
    deadline: number | null;
    missing: number;
    caught: number;
    total: number;
  };
  build: { id: BuildPartId; label: string; state: 'done' | 'pending' | 'waiting' | 'blocked' | 'off' | 'manual'; message: string }[];
  milestones: { at: number; text: string }[];
  hunts: { slug: string; minutes: number; xpPerHour: number | null; goldPerHour: number | null }[];
  /** Revisor de time (team-review.ts); null = sem catálogo de espécies ou estado. */
  team?: TeamReviewView | null;
}

/**
 * Papel de cada pokémon no plano: foco (quem luta e sobe primeiro), treino (sobe por XP Share/posto),
 * reserva (fica na equipe, sem pressa) e peso morto (ocupa vaga sem render nada; sugestão de trocar).
 */
export type TeamRole = 'foco' | 'treino' | 'reserva' | 'peso-morto';

export interface TeamMemberView {
  id: number;
  name: string;
  level: number;
  /** "Fogo/Voador". */
  types: string;
  starter: boolean;
  shiny: boolean;
  /** Em campo agora. */
  inField: boolean;
  role: TeamRole;
  /** Média dos IVs em % do máximo (31). */
  ivPct: number | null;
  quality: number | null;
  potencia: number | null;
  nota: number | null;
  /** "Charmeleon no Nv 40 com Fire Stone (0 na bolsa)"; null = não evolui. */
  evolve: string | null;
  evolveReady: boolean;
  /** Níveis que faltam para evoluir (0 = já tem o nível); null = não evolui. */
  evolveInLevels: number | null;
  /** O jogador pediu para não evoluir este. */
  noEvolve: boolean;
  /** Por que "Evoluir sozinho" não evolui este agora (null = evolui assim que der, ou não evolui). */
  evolveHold: string | null;
  /** Treino do time: 'treinando' (em campo pelo treino), 'vale' (candidato) ou null; `trainWhy` explica. */
  train: 'treinando' | 'vale' | null;
  trainWhy: string | null;
  /** XP/h estimado se ele lutasse na hunt atual (null = sem dados) e a efetividade do melhor golpe lá. */
  hereXph: number | null;
  hereEff: number | null;
  notes: string[];
}

export interface TeamReviewView {
  /** Quem deve lutar ("Charmander Nv 22"). */
  focus: string | null;
  members: TeamMemberView[];
  /** Sugestões que ficam com o dono (evoluir com pedra, trocar de ativo por tipo, tirar peso morto). */
  suggestions: string[];
  /** Opções ligadas (Autopilot): evoluir sozinho e treinar o time. */
  autoEvolve?: boolean;
  trainTeam?: boolean;
  /** Treino em andamento: quem luta no lugar do foco, até quando e por quê. */
  training?: { id: number; name: string; until: number; slug: string; why: string } | null;
  /** Treino ligado e parado: por quê (ex.: "ninguém 10+ níveis atrás do foco"). */
  trainNote?: string;
}

// ---------------------------------------------------------------- economia (suprimentos e gold)

/**
 * Compras na loja do NPC com gold (shop.buy). Mercado entre jogadores, diamantes, Boss Token e ações com 2FA
 * não passam pela Economia. No modo Autopilot completo as compras valem ligadas, salvo `enabled: false` explícito.
 */
export interface EconomyConfig {
  enabled: boolean;
  /** Teto diário: % do gold que a conta tinha no dia (gold atual + gasto hoje). */
  dailyCapPct: number;
  /** Nunca deixa o gold abaixo disso. */
  minReserve: number;
  /** Compra o bastante para estas horas de hunt pelo consumo medido. */
  hours: number;
  /** Repõe quando o estoque acabaria em menos que isso (min). */
  lowMinutes: number;
  minPotions: number;
  minRevives: number;
  minBalls: number;
  /** Repor as bolas em uso (auto-ball do jogo e as escolhidas para captura). */
  buyBalls: boolean;
  /** Aceitar pedidos de compra da Progressão (com o gold livre). */
  progressBuys: boolean;
}

export const DEFAULT_ECONOMY: EconomyConfig = {
  enabled: false, dailyCapPct: 40, minReserve: 1000, hours: 3, lowMinutes: 30,
  minPotions: 20, minRevives: 5, minBalls: 50, buyBalls: true, progressBuys: true,
};

export function normalizeEconomy(e?: Partial<EconomyConfig>): EconomyConfig {
  const d = DEFAULT_ECONOMY;
  const num = (v: unknown, def: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : def;
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  return {
    enabled: bool(e?.enabled, d.enabled),
    dailyCapPct: num(e?.dailyCapPct, d.dailyCapPct, 0, 100),
    minReserve: num(e?.minReserve, d.minReserve, 0, 1e12),
    hours: num(e?.hours, d.hours, 1, 24),
    lowMinutes: num(e?.lowMinutes, d.lowMinutes, 5, 240),
    minPotions: num(e?.minPotions, d.minPotions, 0, 9999),
    minRevives: num(e?.minRevives, d.minRevives, 0, 9999),
    minBalls: num(e?.minBalls, d.minBalls, 0, 9999),
    buyBalls: bool(e?.buyBalls, d.buyBalls),
    progressBuys: bool(e?.progressBuys, d.progressBuys),
  };
}

export interface EconomySupplyView {
  key: string;
  role: 'potion' | 'revive' | 'ball';
  /** Item que a Economia compra para isso. */
  name: string;
  /** Estoque da categoria (todas as poções / revives; a bola em si). */
  stock: number;
  min: number;
  perHour: number | null;
  /** Dura ~X min no consumo medido (null = sem consumo medido ainda). */
  minutesLeft: number | null;
  /** Por que este item. */
  pick: string;
}

export interface EconomyPurchaseView { at: number; text: string; state: 'pending' | 'ok' | 'failed'; cost: number }

export interface EconomyView {
  config: EconomyConfig;
  /** null = estado ainda não chegou. */
  vip: boolean | null;
  vipUntil: number | null;
  gold: number | null;
  /** Gold livre para a Progressão (reserva, teto e essenciais já descontados). */
  freeGold: number;
  spentToday: number;
  capToday: number;
  /** Teto da cura e do revive mínimos (o fôlego acima do teto do dia para o time não ficar sem). */
  essentialCapToday?: number;
  /** Quando o teto do dia renova (meia-noite de Brasília, ms). */
  capResetsAt?: number;
  /** Itens que o teto do dia está segurando agora (vazio = nada barrado). */
  capHeld?: string[];
  reserve: number;
  /** Gold ganho por hora em batalha (null = sem amostra). */
  goldPerHour: number | null;
  /** Início da amostra de gold/h (ms); goldPerHour só sai depois de 10 min dela (null = não começou). */
  goldSampleSince?: number | null;
  status: string;
  purchases: EconomyPurchaseView[];
  supplies: EconomySupplyView[];
  /** Pedidos da Progressão esperando orçamento. */
  queue: string[];
  /** O time aguenta a hunt? (nocautes medidos; 'struggling' manda o Autopilot preferir hunt mais fácil). */
  team?: { level: 'unknown' | 'ok' | 'pressed' | 'struggling'; text: string };
}

/** Pausa manual e parada por segurança (2FA, sessão). Persistida: sobrevive a reinício do app. */
export interface SafetyState { paused: boolean; haltReason: string | null; haltedAt: number | null }

/** Gasto do dia (horário de Brasília) e da semana do Raid. */
export interface SpendData { day: string; sniperGold: number; restockGold: number; marketGold: number; listings: number; raidId: string; raidTokens: number; economyGold?: number;
  /** Avisos que saem uma vez por dia (ex.: item barrado pelo teto do dia). */
  notedToday?: string[] }

export interface RoutineMark { period: string; at: number; origin: 'auto' | 'game' }

export interface RoutineView {
  id: RoutineId;
  label: string;
  period: 'daily' | 'weekly';
  /** auto = rotina ligada; off = existe automação mas está desligada; manual = não há como automatizar. */
  mode: 'auto' | 'off' | 'manual';
  state: 'done' | 'pending' | 'waiting' | 'running' | 'blocked' | 'unknown';
  /** Quem concluiu: o PokeAuto ('auto') ou o jogo mostrou feito ('game'). */
  origin: 'auto' | 'game' | null;
  /** O que fez, o que vai fazer ou por que parou. */
  message: string;
  nextAt: number | null;
}

export interface SpendView {
  sniperGold: number; sniperCap: number;
  restockGold: number; restockCap: number;
  marketGold: number; marketCap: number;
  listings: number; listingsCap: number;
  raidTokens: number;
}

export interface AutomationView {
  /** Modo Leve online (as automações só rodam assim). */
  online: boolean;
  paused: boolean;
  globalPaused: boolean;
  /** Parada por segurança (2FA, sessão); só volta com "Retomar". */
  halted: string | null;
  backoffUntil: number | null;
  /** Mensagens automáticas no último minuto e o limite. */
  rate: { lastMinute: number; limit: number };
  routinesConfig: RoutinesConfig;
  routines: RoutineView[];
  /** Linha de status por extensão (o que fez, o que vai fazer, por que parou). */
  status: { autopilot: string; market: string; sniper: string; hunt: string };
  spend: SpendView;
  sniper: SniperConfig;
  /** Itens que o mercado aceita (para os alvos do Sniper). */
  marketItems: { id: string; name: string }[];
  /** Suprimentos e gold (loja do NPC). */
  economy?: EconomyView;
}

export interface AccountRecord {
  purchaseGoal?: import('./purchase-goal').PurchaseGoal;
  id: string;
  label: string;
  nick?: string;
  token?: string;
  sessionKey?: string;
  dispositivo?: string;
  mode: AccountMode;
  /** Entrou no Modo Leve automaticamente (volta ao visual ao reabrir, mesmo após reiniciar o app). */
  autoLight?: boolean;
  /** false = desligada: sem janela e sem WebSocket, mas sessão e configurações continuam guardadas. */
  active: boolean;
  /** Modo Visual: som da janela do jogo silenciado. */
  muted?: boolean;
  autopilot: AutopilotConfig;
  extensions?: ExtensionsConfig;
  market?: MarketConfig;
  routines?: RoutinesConfig;
  sniper?: SniperConfig;
  safety?: SafetyState;
  spend?: SpendData;
  /** Rotinas concluídas no período atual de cada uma. */
  routineMarks?: Partial<Record<RoutineId, RoutineMark>>;
  /** Top Catch da semana: espécies capturadas com bola (a semana vira domingo 00:00 BRT). */
  topCatch?: TopCatchState;
  progression?: ProgressionConfig;
  economy?: Partial<EconomyConfig>;
  /** Marcos do personagem (mais recente por último, até 40). */
  milestones?: { at: number; text: string }[];
  /** Último retrato do treinador visto no jogo (para mostrar a foto também no modo visual). */
  avatar?: TrainerLook;
  /** Cérebro de hunt: medições por hunt e teto de nível (sobrevive a reinício). */
  huntMemory?: HuntMemoryData;
  /** Central do PokeIdle: últimas capturas (mais recente primeiro, até 50). */
  recentCaptures?: CaptureRecord[];
  /** Central do PokeIdle: últimos drops (mais recente primeiro, até 50; o mesmo item em 10 min soma). */
  recentDrops?: DropRecord[];
  fieldLog?: FieldLog;
  recentShinySightings?: ShinySighting[];
  /** Última carteira e ficha lidas no Modo Leve (aparecem também no modo visual, com `at`). */
  lastWallet?: WalletView;
  lastTrainerCard?: TrainerProfileCard;
  /** Histórico resumido e limitado de visitas do farm (não substitui huntMemory). */
  farmHistory?: FarmHistoryV1;
  createdAt: number;
}

// ---------------------------------------------------------------- Central do PokeIdle

/** Faixa da nota em 6 degraus (o jogo usa 10; ver `gradeBand`). */
export type GradeLabel = 'ruim' | 'comum' | 'bom' | 'ótimo' | 'excelente' | 'magnífico';
export type Level3 = 'alta' | 'média' | 'baixa';

/**
 * Moedas e recursos que o jogo mostra ao jogador. `gold` = Coins (ouro); `gems` = Gemas (`estado.orbs`, a moeda do
 * menu RMT, a única que vira dinheiro: saque a US$ 0,009); `diamonds` = Diamantes (moeda da Loja, não se vende).
 */
export interface WalletView {
  gold: number;
  gems?: number;
  diamonds?: number;
  /** Gemas em dólar pelo preço de saque do RMT (US$ 0,009 por Gema). */
  gemsUsd?: number;
  /** Itens-moeda da mochila com estoque: Boss Token, fragmentos, peças de TM, tickets. `icon` = caminho do jogo. */
  extra?: { key: string; label: string; amount: number; icon?: string }[];
  /** Quando foi lido (ms) e se é do jogo agora (false = último valor salvo). */
  at?: number;
  live?: boolean;
}

/** Espelho da Ficha do Treinador do jogo. */
export interface TrainerProfileCard {
  name: string;
  level: number;
  /** 0–100 dentro do nível atual; 0 quando o jogo não mandou a régua. */
  xpPct: number;
  xp?: { into: number; span: number } | null;
  /** URL de imagem pronta não existe no jogo: o retrato sai de `look` (src/lib/trainerSprite.ts). */
  avatar?: string;
  look?: TrainerLook;
  title?: string;
  /** Maior região liberada pelo nível do treinador (Kanto … Paldea). */
  region?: string;
  /** Espécies com captura / espécies do catálogo (sem Outland). */
  pokedex?: { caught: number; total: number };
  /** Espécies da Outland com captura. */
  outlandCaught?: number;
  /** Totais da Pokédex: abates e capturas de todas as espécies; shinies vistos e capturados. */
  kills?: number;
  captures?: number;
  shiny?: { seen: number; caught: number };
  guild?: { tag: string | null; name: string | null };
  vip?: { active: boolean; until: number | null };
  pvp?: { points: number | null; position: number | null };
  at?: number;
  live?: boolean;
}

/** Nomes usados pela frente de design (src/lib/central.ts). */
export type TrainerCardView = TrainerProfileCard;
export type MarketHint = MarketWorth;

/** Valor de mercado de uma captura ou drop. `gold` = preço estimado por unidade em Coins; `coins` = o mesmo valor
 * (o jogo chama o ouro de Coins); `gems` = em Gemas (shiny só se vende em Gemas). */
export interface MarketWorth {
  coverageMs?: number;
  liquidityState?: 'warming' | 'low' | 'normal';
  worth: boolean;
  gold?: number;
  coins?: number;
  gems?: number;
  /** `gold` × quantidade (drops). */
  goldTotal?: number;
  confidence?: Level3;
  liquidity?: Level3;
  /** Semana de vendas ainda não coberta: sem nota de liquidez, a contagem é um piso ("aquecendo"). */
  warming?: boolean;
  /** Por quê, em uma linha ("6 vendas parecidas em 7 dias", "nota abaixo de 3,5"). */
  note?: string;
  /** Evidência por moeda (vendas, mediana, taxa, líquido); ausente = só o valor resumido acima. */
  detail?: PriceEvidence;
}

/** Captura guardada (fatos crus; nota e valor saem na hora de mostrar). */
export interface CaptureRecord {
  ts: number;
  pokemonId?: number;
  speciesId: number;
  name: string;
  level: number;
  shiny: boolean;
  quality?: number;
  potencia?: number;
  ivs?: Record<string, number>;
  /** Nota que o servidor mandou (0–10); ausente = estimativa local. */
  serverGrade?: number;
}

export interface CaptureView {
  ts: number;
  pokemonId?: number;
  speciesId: number;
  name: string;
  level: number;
  shiny: boolean;
  quality?: number;
  potencia?: number;
  ivs?: Record<string, number>;
  /** IV médio em % (0–100). */
  ivPct?: number;
  grade: number | null;
  /** server = nota que o jogo mandou; formula = a fórmula oficial do jogo calculada pelo app (mesma escala). */
  gradeSource: 'server' | 'formula';
  gradeLabel: GradeLabel;
  /** Faixa oficial do jogo (Extremamente Fraco … Divino; "Inestimável" para lendário/mítico). */
  gradeBand?: string;
  /** Preço de venda ao NPC (valorBase × (1 + nível/50) × qualidade × shiny 10). */
  npcSell?: number;
  market?: MarketWorth;
}

export interface ShinySighting { ts: number; count: number }

export interface DropRecord { ts: number; itemId: number; name: string; qty: number }

export interface DropView {
  ts: number;
  itemId: number;
  name: string;
  qty: number;
  rarity?: string;
  icon?: string;
  market?: MarketWorth;
  npcSell?: number;
}

/** Quanto falta para cada bônus do PokeIdle num canal, com o saldo atual. */
export interface BonusProgress {
  type: 'xp' | 'capture' | 'shiny' | string;
  title: string;
  cost: number;
  hours?: number;
  missing: number;
  ready: boolean;
  /** Recompensa em recarga na plataforma até este instante (ms). */
  cooldownUntil?: number;
}

/** Conta removida com "manter dados": sai da lista, mas sessão e configurações ficam para restaurar. */
export interface ArchivedAccountRecord extends AccountRecord { archivedAt: number }

/** O que a interface mostra de uma conta arquivada (sem token). */
export interface ArchivedAccountView { id: string; label: string; nick?: string; archivedAt: number }

/** Retrato do treinador como o jogo desenha: looktype da roupa + 4 cores da paleta (cabeça, corpo, pernas, pés). */
export interface TrainerLook { looktype: number; visual: [number, number, number, number] }

/** Treinador lido do estado do jogo (só com Modo Leve conectado). */
export interface TrainerCard {
  /** XP dentro do nível atual e o tamanho do nível. */
  xp: { into: number; span: number } | null;
  /** Pokémon em campo. */
  active: { name: string; level: number; looktype: number | null; shiny: boolean } | null;
}

/** Mochila e bônus do Modo Leve (estado do jogo). Horários no relógio local. */
export interface FieldLog { since: number; counts: Record<string, number> }

export interface StarterProgress {
  kills: number;
  target: number;
  remaining: number;
  killsPerHour: number | null;
  etaMs: number | null;
}

export interface BagView {
  starterProgress?: StarterProgress;
  fieldSince?: number;
  items?: { id: number; name: string; qty: number; icon?: string }[];
  gold: number | null;
  diamonds: number | null;
  orbs: number | null;
  /** Bolas com estoque (ou na lista do auto-ball), na ordem do catálogo. */
  balls: { id: number; name: string; qty: number; inUse: boolean }[];
  /** Poções e revives com estoque (ou na lista do auto do jogo). */
  heals: { id: number; name: string; qty: number; inUse: boolean; revive: boolean }[];
  autoBall: boolean;
  /** Time em campo, o ativo primeiro; hp null = o jogo não mandou. */
  team: { starter?: boolean; fieldKills?: number; id: number; name: string; level: number; looktype: number | null; shiny: boolean; hp: number | null; maxHp: number | null; active: boolean }[];
  boosts: { key: string; kind: 'boost' | 'vip' | 'twitch' | 'kick' | 'event' | 'sacrifice'; label: string; icon: string | null; until: number | null; pausedMs: number | null }[];
  /** Multiplicador de XP total agora (treinador e pokémon) e as fontes que valem. */
  xpMult: { trainer: number; pokemon: number; sources: string[] } | null;
}

export interface MetricsSnapshot {
  goldTotal: number;
  lastCaptureGrade: number | null;
  startedAt: number;
  xpTotal: number;
  xpPerHour: number;
  kills: number;
  killsPerHour: number;
  captures: number;
  levelups: number;
  wipes: number;
  shinies: number;
  rareDrops: number;
  sales: number;
  salesValue: number;
  lastEventAt: number | null;
}

export interface DecisionLog {
  ts: number;
  kind: 'switch' | 'benchmark' | 'lock' | 'quarantine' | 'outland' | 'auto' | 'restock' | 'info' | 'warn';
  message: string;
}

export interface EngineStatus {
  mode: AutopilotMode;
  /** 'route' = Autopilot completo seguindo a hunt do plano (captura ou gold). */
  phase: 'idle' | 'benchmarking' | 'locked' | 'outland' | 'route';
  huntSlug: string | null;
  targetSlug: string | null;
  lockUntil: number | null;
  benchmarks: Record<string, number>;
  quarantined: { slug: string; until: number }[];
  seasonKey: string;
  warning: string | null;
  /** Outland sem tier liberado: caça em hunt normal até liberar. */
  fallback?: string | null;
  /** Time parado no Centro Pokémon (o Autopilot está curando e voltando à hunt). */
  inCenter?: boolean;
  /** Hunts já medidas, da melhor para a pior no objetivo escolhido. */
  huntRanking: HuntMetric[];
  /** Cérebro de hunt: estimativa por fórmula do jogo, calibrada pelo medido. Ausente = catálogo de espécies ainda não chegou. */
  brain?: HuntBrainView | null;
}

// ---------------------------------------------------------------- cérebro de hunt (estimativa + medido)

/** Uma medição de XP/h numa hunt (benchmark ou bloco travado), guardada por conta para calibrar a estimativa. */
export interface HuntSampleRecord {
  slug: string;
  at: number;
  minutes: number;
  /** XP do treinador por hora medido. */
  xph: number;
  /** Idas ao Centro (time inteiro caiu) durante a medição. */
  deaths: number;
  /** Estimativa por fórmula (sem calibração) no momento da medição; 0 = sem estimativa. */
  est: number;
  /** Quem lutava: espécie e nível do ativo (a medição só vale para o mesmo pokémon). */
  speciesId: number | null;
  level: number;
  /** Premissas da estimativa no momento (para calibrar o tempo de abate): ms para matar 1 mob pela fórmula, mobs por onda,
   *  XP por abate e multiplicador de XP conhecido. */
  killMs?: number;
  points?: number;
  xpk?: number;
  mult?: number;
}

/** Memória do cérebro de hunt por conta (persistida em accounts.json): medições e teto de nível das hunts. */
export interface HuntMemoryData {
  samples: HuntSampleRecord[];
  /** Nível máximo de hunt considerado (desce quando o time cai no Centro, sobe quando aguenta). null = o do treinador. */
  ceiling: number | null;
  /** Quando o teto foi definido ou mudou de degrau pela última vez (ms). Sem isso = teto antigo, sem origem. */
  ceilingAt?: number;
  /** Por que o teto está onde está (vai para o log). */
  ceilingWhy?: string;
  /** Quem lutava quando o teto foi definido: o teto vence se o ativo trocar ou subir de nível. */
  ceilingBy?: { speciesId: number | null; level: number };
}

export interface HuntBrainRow {
  slug: string;
  name: string;
  level: number;
  /** "Planta/Veneno". */
  mobTypes: string;
  /** Efetividade do nosso melhor golpe contra os mobs (já amplificada da hunt). */
  eff: number;
  /** XP/h do treinador esperado (estimativa calibrada, com o medido por cima). */
  xph: number;
  /** XP/h do pokémon em campo. */
  pokemonXph: number;
  risk: HuntRisk;
  viable: boolean;
  /** Minutos medidos que entram no valor (0 = só estimativa). */
  measuredMinutes: number;
  measuredWeight?: number;
  /** Gold/h gasto em poção estimado (null = sem preço de poção). */
  potionGoldPerHour: number | null;
}

export interface HuntBrainView {
  /** "Charmander Nv 22". */
  active: string | null;
  ceiling: number | null;
  /** Tempo de abate medido ÷ fórmula, aprendido nas medições da conta (1 = a fórmula acerta; 0,3 = o jogo mata 3× mais rápido). */
  factor: number;
  ranking: HuntBrainRow[];
  /** Por que está na hunt atual (texto do último lock). */
  why: string | null;
}

export interface PvpSummary {
  points: number | null;
  wins: number | null;
  losses: number | null;
  streak: number | null;
  position: number | null;
  queued: boolean | null;
}

export interface AccountView {
  orbs: number | null;
  place: 'hunt' | 'outland' | 'safari' | 'tower' | 'boss' | 'center' | null;
  pvp: PvpSummary | null;
  id: string;
  label: string;
  nick?: string;
  mode: AccountMode;
  /** Economia máxima ativa (janela fora da tela há tempo). */
  ecoMode: boolean;
  /** Entrou no Modo Leve sozinha por tempo fora da tela; volta ao visual ao reaparecer. */
  autoLight: boolean;
  active: boolean;
  muted: boolean;
  hasSession: boolean;
  status: ConnStatus;
  statusDetail?: string;
  huntSlug: string | null;
  level: number;
  metrics: MetricsSnapshot;
  engine: EngineStatus;
  autopilot: AutopilotConfig;
  extensions: ExtensionsConfig;
  market: MarketConfig;
  decisions: DecisionLog[];
  hunts: { slug: string; name: string; minLevel: number }[];
  /** Último pedido de /hunt (Modo Leve): aguardando trava, enviado, confirmado ou recusado. */
  huntSwitch?: { slug: string; state: 'waiting' | 'sent' | 'confirmed' | 'failed'; message: string; retryAt: number | null; attempts: number; updatedAt: number } | null;
  automation: AutomationView;
  purchaseGoal?: import('./purchase-goal').PurchaseGoalView;
  strategicGoal?: import('./purchase-goal').StrategicGoal;
  progressionConfig?: ProgressionConfig;
  progression?: ProgressionView;
  /** Retrato do treinador (ao vivo ou o último salvo); null = nunca visto. */
  avatar?: TrainerLook | null;
  trainer?: TrainerCard | null;
  /** Desde quando o Modo Leve está online (ms); null = offline. */
  onlineSince?: number | null;
  /** Mochila, time e bônus ativos (Modo Leve online). */
  bag?: BagView | null;
  /** Central do PokeIdle: moedas, ficha do treinador, capturas e drops recentes com nota e valor. */
  wallet?: WalletView;
  trainerCard?: TrainerProfileCard;
  /** Início da amostra de gold/h (ms): até `goldSampleMinMs` depois disso, goldPerHour fica null ("medindo"). */
  goldSampleSince?: number | null;
  goldSampleMinMs?: number;
  recentCaptures?: CaptureView[];
  recentDrops?: DropView[];
  recentShinySightings?: ShinySighting[];
  /** Leitura do farm por visita (resumida e limitada); ausente = runtime sem o contrato. */
  farm?: FarmView;
}

export type LivePlatform = 'twitch' | 'kick';

export interface LiveChannel {
  platform: LivePlatform;
  slug: string;
  name: string;
  source?: 'official' | 'custom';
  /** Só para oficiais: 'jogo' = lista que veio de estado.*.oficiais (agora ou salva em disco); 'semente' = lista fixa embutida. */
  origin?: 'jogo' | 'semente';
  /** Só para oficiais vindos do jogo agora: `oficiais[].aoVivo` e `oficiais[].espectadores` (nunca salvos em disco). */
  live?: boolean;
  viewers?: number;
}

/** Estatística do dia (data local `YYYY-MM-DD`) por plataforma. `points` = pontos reais de baús resgatados. */
export interface DailyLivesStat {
  date: string;
  platform: LivePlatform;
  watchedMs: number;
  points: number;
  chests: number;
}

/** Conta da plataforma conectada na partição própria (`persist:pokeauto-{platform}`). Nunca guarda senha. */
export interface PlatformAuth {
  connected: boolean;
  username?: string;
  checkedAt: number | null;
  /** Janela de login aberta, aguardando o usuário. */
  pending?: boolean;
}

export type LivesAuthState = Record<LivePlatform, PlatformAuth>;

/** Bônus do PokeIdle trocável por pontos de canal (vem de `estado.{plataforma}.recompensas`). */
export interface PokeIdleReward { type: string; title: string; cost: number }

/** Situação de um canal seguido, medida na própria plataforma. `null` = ainda não medido. */
export interface LiveChannelStatus {
  platform: LivePlatform;
  slug: string;
  name: string;
  source: 'official' | 'custom';
  origin?: 'jogo' | 'semente';
  live: boolean | null;
  viewers: number | null;
  title: string | null;
  /** Saldo de pontos do canal na conta conectada. */
  balance: number | null;
  pointsToday: number;
  chestsToday: number;
  watchedMsToday: number;
  watching: boolean;
  error: string | null;
  /** Pacotes do bônus do PokeIdle que o saldo deste canal paga agora (resgate manual de 1 clique). */
  redeemables?: { rewardId: string; type: string; title: string; hours: number; cost: number }[];
  /** Tirado das vagas automáticas à mão: não volta sozinho até este instante (ms). */
  skippedUntil?: number | null;
  /** Tocou ao vivo sem creditar pontos: fica no fim da fila das vagas automáticas até este instante (ms). */
  noCreditUntil?: number | null;
  /** Foto do canal (Twitch profileImageURL; Kick user.profile_pic). */
  avatarUrl?: string;
  /** Quanto falta para cada bônus do PokeIdle com o saldo atual (sem saldo lido ou canal próprio: ausente). */
  bonusProgress?: BonusProgress[];
}

/** Totais de um dia (data local) por plataforma e canal. `points` = ganho real medido pelo saldo. */
export interface DailyChannelStat {
  date: string;
  platform: LivePlatform;
  slug: string;
  watchedMs: number;
  points: number;
  chests: number;
  /** `points` separado por origem (ausente em registros antigos): passivo por tempo tocando, baús e bônus (sequência, raid etc.). */
  passive?: number;
  chestPoints?: number;
  bonus?: number;
}

export type RedemptionStatus = 'pending' | 'credited' | 'refunded' | 'unknown';

export interface LivesPlatformView {
  redeemBlock?: string | null;
  redemptionState?: RedemptionStatus;
  redemptions?: { at: number; slug: string; title: string; cost: number; state: RedemptionStatus }[];
  /** Canais seguidos (seus + oficiais, se estiver seguindo), na ordem de prioridade. */
  channels: LiveChannelStatus[];
  /** Quantos canais oficiais o jogo publica agora (0 sem conta do jogo aberta). */
  officialCount: number;
  followingOfficial: boolean;
  rewards: PokeIdleReward[];
  lastPollAt: number | null;
  pollError: string | null;
  lastRedeem: { at: number; slug: string; title: string; cost: number } | null;
  /** De onde vem a lista oficial em uso: do jogo agora, salva do jogo, semente embutida ou nenhuma. */
  officialOrigin?: 'jogo' | 'salva' | 'semente' | null;
  /** Quando a lista oficial veio do jogo pela última vez (ms). */
  officialSavedAt?: number | null;
  /** Por que o resgate automático do bônus não rodou agora (null = rodou ou está desligado). */
  redeemStatus?: string | null;
  /**
   * Resgate automático inteligente ('auto'): a última decisão, o porquê e o valor por 1.000 pontos de cada bônus
   * para o que a conta vinculada faz agora.
   */
  redeemBrain?: {
    at: number;
    action: 'redeem' | 'save';
    type: string | null;
    text: string;
    scores: { type: string; title: string; cost: number; perPoint: number; note: string; active: boolean; affordable: boolean }[];
  } | null;
  /** Conta do jogo com esta plataforma vinculada: a única que recebe os prêmios (null = ainda não vista). */
  rewardAccount?: string | null;
  /** Bônus do PokeIdle ativos nesta plataforma (tipo → fim, ms), quando há estado do jogo. */
  bonusUntil?: Record<string, number> | null;
  /** Diagnóstico legível do farming (mais recente primeiro). */
  notes?: { at: number; text: string }[];
  /** Resgate automático pausado (ex.: os pontos voltaram, sinal de estorno). Só volta quando o usuário retomar. */
  verificationRequired?: boolean;
  redeemPausedReason?: string | null;
  /** O que cada vaga toca agora (na ordem das vagas). `standIn` = canal fixado offline, coberto por outro. */
  slots?: { choice: LiveSlotChoice; slug: string | null; standIn: boolean }[];
}

export interface LivesView {
  auth: LivesAuthState;
  platforms: Record<LivePlatform, LivesPlatformView>;
  channelHistory: DailyChannelStat[];
  channels: LiveChannel[];
  sessions: { id: string; accountId: string; platform: LivePlatform; slug: string; startedAt: number; watchedMs: number }[];
  watchedMsByAccount: Record<string, number>;
  watchedMsByPlatform: Record<LivePlatform, number>;
  today: Record<LivePlatform, { watchedMs: number; points: number; chests: number; activeSessions: number }>;
  history: DailyLivesStat[];
  lastSyncAt: number | null;
}

/** Vaga de live: escolha automática, canal fixo (com substituto automático quando ele está offline) ou desligada. */
export type LiveSlotChoice = 'auto' | 'off' | { channel: string };

/** Ajustes de farming de uma plataforma (cada página, Twitch e Kick, tem os seus). */
export interface LivePlatformConfig {
  enabled: boolean;
  mode: 'normal' | 'ultra-light';
  quality160p: boolean;
  maxConcurrent: 1 | 2 | 3 | 4;
  autoClaimBonus: boolean;
  /** Segue a lista oficial do PokeIdle (`estado.{plataforma}.oficiais`). */
  followOfficial: boolean;
  /**
   * `tipo` do bônus do PokeIdle a resgatar com pontos nos canais oficiais; 'auto' = o cérebro escolhe o tipo
   * (electron/lives/redeem-brain.ts); null = desligado.
   */
  redeemReward: string | null;
  /** Escolha de cada vaga (até `maxConcurrent`); ausente = todas automáticas. */
  slotChoices?: LiveSlotChoice[];
}

export interface LivesConfig {
  /** Por plataforma. Os campos soltos abaixo são o espelho legado (enabled = alguma ligada; o resto = Twitch). */
  platforms: Record<LivePlatform, LivePlatformConfig>;
  enabled: boolean;
  mode: 'normal' | 'ultra-light';
  quality160p: boolean;
  maxConcurrent: 1 | 2 | 3 | 4;
  autoClaimBonus: boolean;
  preferPlatform: LivePlatform | 'any';
  customChannels: LiveChannel[];
}

/** De onde vem cada processo: janelas do jogo, players de farming ou o próprio app. */
export type ProcessCategory = 'accounts' | 'twitch' | 'kick' | 'app';

export interface MetricsPoint { t: number; cpu: number; ramMb: number }

export interface SystemMetricsSnapshot {
  updatedAt: number;
  totalCpuPercent: number;
  totalRamMb: number;
  /** `owner`: quem abriu o processo ("Twitch · gaules", "Conta Main", "Interface"); sem dono = processo do app (GPU, rede…). */
  processes: { pid: number; type: string; name?: string; cpuPercent: number; ramMb: number; category?: ProcessCategory; accountId?: string; owner?: string }[];
  cpuCores?: number;
  systemRamMb?: number;
  /** Últimas leituras (uma a cada 5 s), mais antiga primeiro. */
  history?: MetricsPoint[];
}

export type FpsLimit = 15 | 30 | 60 | 0;

export interface AppConfig {
  discord: { enabled: boolean; webhookUrl: string; minGradeAlert?: number; kinds: Record<AlertKind, boolean> };
  lives: LivesConfig;
  stalledMinutes: number;
  onboardingCompleted: boolean;
  general: { startMinimized: boolean; confirmClose: boolean };
  /** fpsLimit 0 = sem limite; os minutos 0 = desligado. */
  /** `maxLivesPerPlatform` (Leveza): teto de lives abertas por plataforma, 1–4; ausente = 4. */
  /** `reducedMotionVisual`: emula prefers-reduced-motion nas janelas do jogo; `ultraGameMode`: liga o Modo ULTRA Economia do próprio jogo. */
  performance: {
    fpsLimit: FpsLimit; ecoAfterMin: number; lightAfterMin: number; autoReloadMin: number; maxLivesPerPlatform?: number;
    reducedMotionVisual?: boolean; ultraGameMode?: boolean;
  };
  /** "Pausar tudo": nenhuma conta manda mensagem automática. */
  automationPaused: boolean;
  /** Modo Visual: etiqueta de preço nos anúncios do Mercado. */
  marketBadges: boolean;
}

export interface AlertEntry {
  ts: number;
  kind: AlertKind;
  accountId: string;
  label: string;
  message: string;
  delivered: boolean | null;
}

export interface Snapshot {
  accounts: AccountView[];
  /** Contas removidas mantendo os dados (restauráveis). */
  archivedAccounts?: ArchivedAccountView[];
  selectedId: string | null;
  config: AppConfig;
  lives: LivesView;
  alerts: AlertEntry[];
  maxAccounts: number;
  appVersion: string;
  systemMetrics: SystemMetricsSnapshot;
  floatingReportOpen: boolean;
}

export interface Bounds { x: number; y: number; width: number; height: number }

export interface SettingsPatch {
  onboardingCompleted?: boolean;
  general?: Partial<AppConfig['general']>;
  performance?: Partial<AppConfig['performance']>;
}

export interface PokeautoApi {
  getState(): Promise<Snapshot>;
  onState(cb: (s: Snapshot) => void): () => void;
  /** Segundo sem mudança no estado: o main não reenvia o snapshot, só avisa (a UI re-renderiza com o último). */
  onTick?(cb: () => void): () => void;
  accounts: {
    add(label: string): Promise<{ ok: boolean; error?: string }>;
    /** keepData: arquiva a conta (sessão e configurações ficam). Id de conta arquivada: apaga de vez. */
    remove(id: string, opts?: { keepData?: boolean }): Promise<void>;
    /** Traz de volta uma conta arquivada. */
    restore(id: string): Promise<{ ok: boolean; error?: string }>;
    /** Desliga (fecha janela e WebSocket, mantém tudo) ou religa a conta. */
    setActive(id: string, active: boolean): Promise<void>;
    /** Silencia o som da janela do jogo (Modo Visual). */
    setMuted(id: string, muted: boolean): Promise<void>;
    select(id: string): Promise<void>;
    rename(id: string, label: string): Promise<void>;
    setMode(id: string, mode: AccountMode): Promise<{ ok: boolean; error?: string }>;
    reload(id: string): Promise<void>;
    reconnect(id: string): Promise<void>;
    selectHunt(id: string, slug: string): Promise<{ ok: boolean; error?: string; pending?: boolean; message?: string }>;
    cancelHunt(id: string): Promise<void>;
  };
  automation: {
    setRoutines(id: string, patch: Partial<RoutinesConfig>): Promise<void>;
    setSniper(id: string, patch: Partial<SniperConfig>): Promise<void>;
    /** id null = pausa global ("Pausar tudo"). */
    pause(id: string | null, paused: boolean): Promise<void>;
    /** Tira a parada de segurança (2FA/sessão) e o backoff desta conta. */
    resume(id: string): Promise<void>;
  };
  settings: {
    set(patch: SettingsPatch): Promise<void>;
  };
  extensions: {
    set(id: string, patch: Partial<ExtensionsConfig>): Promise<void>;
  };
  market: {
    set(accountId: string, patch: Partial<MarketConfig>): Promise<void>;
    /** Liga/desliga as etiquetas de preço no Mercado (Modo Visual; recarrega as janelas abertas). */
    setBadges(enabled: boolean): Promise<void>;
  };
  economy: {
    /** Suprimentos e gold (compras na loja do NPC). */
    set(accountId: string, patch: Partial<EconomyConfig>): Promise<void>;
  };
  autopilot: {
    set(id: string, patch: Partial<AutopilotConfig>): Promise<void>;
    /** Partes da progressão do Autopilot completo. */
    setProgression(id: string, patch: Partial<ProgressionConfig>): Promise<void>;
    setPurchaseGoal?(id: string, goal: import('./purchase-goal').PurchaseGoalInput | null): Promise<import('./purchase-goal').PurchaseGoalResult>;
    /** Fecha a leitura atual do farm e abre outra; só mede, nunca comanda o jogo. Ausente até o runtime existir. */
    resetMeasurement?(id: string, expectedVisitId: string): Promise<ResetMeasurementResult>;
  };
  lives: {
    set(patch: Partial<Omit<AppConfig['lives'], 'customChannels'>>): Promise<void>;
    /** Com plataforma: confere o login e lê canais/pontos agora. Sem: relê a lista oficial do jogo. */
    sync(platform?: LivePlatform): Promise<void>;
    addChannel(input: string, defaultPlatform: LivePlatform): Promise<{ ok: boolean; error?: string }>;
    removeChannel(platform: LivePlatform, slug: string): Promise<void>;
    /** Abre a página oficial de login numa janela isolada; resolve quando ela fecha. */
    connect(platform: LivePlatform, opts?: { googleFrom?: string }): Promise<{ ok: boolean; error?: string }>;
    /** Ajustes de uma plataforma. */
    setPlatform(platform: LivePlatform, patch: Partial<LivePlatformConfig>): Promise<void>;
    /** Contas do jogo (deste app) com sessão Google ativa, para reaproveitar no login da Twitch/Kick. */
    googleSessions(): Promise<{ accountId: string; label: string }[]>;
    disconnect(platform: LivePlatform): Promise<void>;
    checkAuth(platform: LivePlatform): Promise<PlatformAuth>;
    /** Resgate manual de um pacote do bônus do PokeIdle num canal (só recompensas do PokeIdle). */
    redeemNow(platform: LivePlatform, slug: string, rewardId: string): Promise<{ ok: boolean; error?: string }>;
    /** Retoma o resgate automático pausado por estorno. */
    resumeRedeem(platform: LivePlatform): Promise<void>;
    /** Tira um canal das vagas automáticas por 30 min. */
    skipChannel(platform: LivePlatform, slug: string): Promise<void>;
  };
  insights: {
    /** Bônus, inventário e o que rendeu no dia, por conta (lido do estado do jogo no main). */
    get(): Promise<InsightsView>;
  };
  activity: {
    /** Histórico recente do events.ndjson (7 dias), para a tela Atividade. */
    events(): Promise<ActivityFileEvent[]>;
  };
  vote: {
    /** Abre o voto do IdleHub numa janela com sessão salva. Não clica nem resolve captcha. */
    open(): Promise<{ ok: boolean; error?: string }>;
    /** A janela detectou o envio do voto. Retorna a função que cancela a assinatura. */
    onVoted(cb: (info: { ts: number; via: string }) => void): () => void;
  };
  alerts: {
    setConfig(patch: Partial<AppConfig['discord']> & { stalledMinutes?: number }): Promise<void>;
    test(): Promise<{ ok: boolean; error?: string }>;
  };
  ui: {
    setTab(tab: Tab): void;
    setBounds(b: Bounds | null): void;
    /** Retângulos por conta (coordenadas do renderer). `{}` esconde todas as views nativas. */
    setViewBounds(bounds: Record<string, Bounds>): void;
    /** IDs das contas exibidas na aba Contas ([] fora dela ou com modal aberto). */
    setVisibleAccounts(ids: string[]): void;
    setFloatingReport(open: boolean): void;
    /** Abre um link https:// no navegador padrão. */
    openExternal(url: string): void;
  };
}
