// Farm, rotas e mercado: contrato de fronteira entre as fases F2–F8.
//
// Regras deste arquivo:
//  - Folha do grafo de tipos: não importa nada (nem de ./types). ./types importa daqui, só tipos.
//  - Só dados serializáveis em JSON (sem Map, Set, Date, função nem classe nos DTOs que chegam ao renderer).
//  - Sem Electron, sem WebSocket, sem payload bruto do jogo. Nomes de negociantes, tokens e sessões nunca entram.
//  - `null` = lido e desconhecido; `0` = zero observado; campo ausente = nunca lido. Os três nunca se misturam.
//  - Nenhum parser: aqui só moram formas, limites e assinaturas. As fases implementam fora deste arquivo.
//  - Fixtures não são regra do servidor: nomes de campos novos só viram leitor de produção com amostra autorizada.

export const FARM_SCHEMA_VERSION = 1 as const;
/** Versão das regras locais (taxas, tolerâncias, janelas). Mudou a regra, sobe aqui e nos DTOs gerados. */
export const FARM_RULES_VERSION = 'farm-rules-2026-12-11' as const;

// ── Limites de retenção e de tamanho ─────────────────────────────────────────────────────────────
/** Tudo que o main guarda ou entrega ao renderer tem teto. Teste de tamanho em tests/farm-f1-contract.test.ts. */
export const FARM_LIMITS = {
  /** Leituras fechadas guardadas por conta (histórico de visitas não substitui huntMemory). */
  maxClosedSegments: 80,
  /** Resumos de visita já fechados, mais antigos que os segmentos. */
  maxVisitSummaries: 40,
  /** Observações de boss por conta (sem atribuição a edição quando não há vínculo). */
  maxBossObservations: 60,
  /** Checkpoints exatos por segmento, em minutos ativos. Nunca interpolar de uma janela curta. */
  checkpointMinutes: [30, 60] as readonly number[],
  maxCheckpointsPerSegment: 2,
  /** Drops distintos por segmento (por ID de item). */
  maxDropsPerSegment: 24,
  /** Membros da equipe (ativo + 6) e reservas identificadas (até 4). */
  maxTeamMembers: 7,
  maxReserves: 4,
  /** Linhas do ranking devolvidas ao renderer. */
  maxDecisionRows: 12,
  maxProjections: 24,
  maxPriceEvidence: 24,
  maxBossScenarios: 8,
  maxUpgradeScenarios: 12,
  /** Opções de lote pré-calculadas por cenário. */
  maxLotOptions: 8,
  /** Cobertura e motivos textuais não crescem sem limite. */
  maxBlockers: 6,
  maxNotes: 6,
  maxReasonChars: 160,
  /** Vendas comparáveis amostradas dentro de um PriceEvidence (as estatísticas usam todas, a lista não). */
  maxPriceSamples: 12,
  /** Tamanho de JSON por conta. O teste falha acima disso. */
  maxFarmViewBytes: 48 * 1024,
  maxFarmHistoryBytes: 384 * 1024,
} as const;

// ── Primitivas ───────────────────────────────────────────────────────────────────────────────────
/** Mesmo conjunto de HuntObjective em ./types; um teste de tipo garante a igualdade. */
export type FarmObjective = 'xp' | 'gold' | 'shiny' | 'drops';
export const FARM_OBJECTIVES: readonly FarmObjective[] = ['xp', 'gold', 'shiny', 'drops'];

export type Currency = 'gold' | 'orb' | 'diamonds';
export const CURRENCIES: readonly Currency[] = ['gold', 'orb', 'diamonds'];
/** Valores por moeda. Nunca somados nem convertidos entre si. Cada chave: null = desconhecido, 0 = zero. */
export type Money = { [K in Currency]?: number | null };

export type ItemId = number;
/** Id estável de Pokémon individual no servidor. Pode faltar. */
export type PokemonId = number;
export type SpeciesId = number;

/** Código curto de ausência. Texto livre vai em `reason`, limitado por FARM_LIMITS.maxReasonChars. */
export type GapCode =
  | 'not-observed'        // campo nunca chegou
  | 'no-stable-id'        // sem ID de evento: dedupe não é exata
  | 'ambiguous-interval'  // intervalo parcial, sem promover taxa
  | 'short-sample'
  | 'no-checkpoint'       // falta janela de 30/60 min compatível
  | 'unknown-cost'
  | 'no-price'
  | 'stale-price'
  | 'no-link'             // anúncio→venda sem chave
  | 'no-odds'
  | 'no-catalog'
  | 'no-team'
  | 'unknown-rotation'
  | 'unsupported-query'
  | 'invalid-input'
  | 'below-requirement'
  | 'budget-zero'
  | 'mixed-currency'
  | 'conflict';           // ex.: objetivo shiny em modo Outland

export type ReadingStatus = 'measured' | 'estimated' | 'partial' | 'unavailable';
export type ReadingUnit =
  | 'xp' | 'xp/h' | 'gold' | 'gold/h' | 'orb' | 'orb/h' | 'diamonds' | 'diamonds/h'
  | 'kills' | 'kills/h' | 'deaths' | 'deaths/h' | 'units' | 'units/h' | 'attempts' | 'count'
  | 'ms' | 'min' | 'pct' | 'ratio' | 'level';
export type ReadingSource =
  | 'event' | 'counter' | 'state' | 'catalog' | 'sale' | 'average' | 'ask' | 'npc'
  | 'manual' | 'derived' | 'fixture' | 'none';
export type Quality = 'high' | 'medium' | 'low';

/** Um número com procedência. `value: null` com status 'unavailable' é o estado de ausência, nunca zero. */
export interface Reading {
  value: number | null;
  unit: ReadingUnit;
  source: ReadingSource;
  status: ReadingStatus;
  /** Obrigatório quando status é 'unavailable' ou 'partial'. */
  gap?: GapCode;
  reason?: string;
  /** Epoch ms do dado (relógio do servidor quando existir). */
  asOf?: number;
  /** Versão da regra ou do catálogo que gerou a leitura. */
  version?: string;
  /** Amostra curta é um fato à parte da qualidade. */
  shortSample?: boolean;
  quality?: Quality;
}

/** Contador com a procedência de como foi obtido. `ambiguous` quando o dedupe não é exato. */
export interface Counter {
  value: number | null;
  by: 'event' | 'counter-delta' | 'inferred' | 'none';
  ambiguous?: boolean;
}

// ── Contexto e visita ────────────────────────────────────────────────────────────────────────────
export type FarmArea = 'hunt' | 'outland' | 'safari' | 'tower' | 'boss' | 'center';

export interface TierEvidence {
  /** Confirmado por eco do servidor. null = nunca confirmado (tier enviado não é tier aplicado). */
  current: number | null;
  /** Pedido enviado, ainda sem confirmação. */
  requested?: number | null;
  /** Máximo permitido pelo estado (nível do treinador e liberações). */
  allowedMax: number | null;
  nextLevel: number | null;
  /** Multiplicador comprovado do degrau atual; ausente quando só se conhece o rótulo. */
  multiplier: number | null;
  source: ReadingSource;
  /** True quando a base (chance sem tier) é conhecida; sem ela o multiplicador não vira probabilidade. */
  baseKnown: boolean;
  asOf?: number;
}

export interface BoostEffect {
  id: string;
  kind: 'xp' | 'gold' | 'loot' | 'lure' | 'shiny' | 'capture' | 'event' | 'seasonal' | 'other';
  /** null = efeito ativo sem multiplicador comprovado. */
  multiplier: number | null;
  /** Epoch ms de expiração; null = desconhecida. */
  expiresAt: number | null;
  source: ReadingSource;
}

export interface TeamMember {
  pokemonId: PokemonId | null;
  speciesId: SpeciesId | null;
  level: number | null;
  /** Participa do XP (reserva elegível). null = não se sabe. */
  eligible: boolean | null;
  role: 'active' | 'reserve';
}

export interface FarmContext {
  accountId: string;
  slug: string | null;
  area: FarmArea | null;
  trainerLevel: number | null;
  /** Indivíduo real em campo; só a espécie não basta. */
  active: TeamMember | null;
  team: TeamMember[];
  tier: TierEvidence | null;
  boosts: BoostEffect[];
  /** Dia sazonal/efeito do dia (chave virada às 18h BRT). */
  seasonal: { effectId: string | null; dayKey: string | null } | null;
  /** Automações relevantes à medição (auto-ball, cura, lure...). Só ligado/desligado/desconhecido. */
  automation: { id: string; on: boolean | null }[];
  ruleVersion: string;
}

export type SegmentOpenReason = 'arrival' | 'return' | 'reset' | 'context-change' | 'restore';
export type SegmentCloseReason =
  | 'left' | 'reset' | 'interrupted' | 'disconnected' | 'mode-change' | 'center' | 'other-area' | 'idle' | 'open';

/** Custo de uso por família. `unknownCost` impede tratar custo desconhecido como zero. */
export interface FamilyCost {
  units: Counter;
  cost: number | null;
  unknownCost: boolean;
}

export interface DropTally {
  itemId: ItemId;
  qty: number;
  /** De onde veio a contagem; drop do abate e depósito não se somam. */
  by: 'event' | 'counter-delta' | 'inferred';
}

export interface MemberXp {
  /** null = membro sem identificação (não vira projeção individual). */
  pokemonId: PokemonId | null;
  speciesId: SpeciesId | null;
  role: 'active' | 'reserve';
  xp: number | null;
  by: 'event' | 'counter-delta' | 'inferred';
}

export interface FarmCheckpoint {
  /** 30 ou 60 (FARM_LIMITS.checkpointMinutes). Exato, sem interpolação. */
  atActiveMin: number;
  at: number;
  rates: {
    xpPerHour: Reading;
    netXpPerHour: Reading;
    goldPerHour: Reading;
    netGoldPerHour: Reading;
    killsPerHour: Reading;
  };
}

export interface FarmSegment {
  visitId: string;
  segmentId: string;
  openReason: SegmentOpenReason;
  closeReason: SegmentCloseReason;
  startedAt: number;
  /** null = segmento aberto. */
  endedAt: number | null;
  activeMs: number;
  /** Perda atribuível à recuperação (Centro, revive), contada uma vez. */
  downtimeMs: number;
  /** 0–1 do tempo coberto por eventos íntegros. */
  coverage: number | null;
  context: FarmContext;
  kills: Counter;
  deaths: Counter;
  wipes: Counter;
  captures: Counter;
  /** Vistos/capturados shiny pelo delta de sv/sc, e tentativa comprovada de bola em alvo shiny. */
  shiny: { seen: Counter; caught: Counter; attempts: Counter };
  xp: { trainer: Counter; active: Counter; reserves: MemberXp[]; lostToDeaths: Counter };
  /** Ouro + loot por morte selvagem, em moeda. */
  income: Money;
  costs: { ball: FamilyCost; heal: FamilyCost; revive: FamilyCost };
  drops: DropTally[];
  sales: Money;
  checkpoints: FarmCheckpoint[];
  /** Eventos sem ID que impedem dedupe exato; sinaliza cobertura parcial. */
  gaps: GapCode[];
}

export interface BossObservation {
  /** Chave sazonal (virada 18h BRT, hora do servidor). null = sem vínculo com edição. */
  editionKey: string | null;
  bossLevel: number | null;
  at: number;
  /** Item/quantidade observados; sem odds, ficam só como observação. */
  drops: DropTally[];
  tokensObserved: number | null;
}

export interface FarmVisitSummary {
  visitId: string;
  slug: string | null;
  startedAt: number;
  endedAt: number;
  activeMs: number;
  segments: number;
  xpPerHour: Reading;
  netGoldPerHour: Reading;
  killsPerHour: Reading;
}

/** Persistido por conta, opcional, limitado. Não guarda pacotes nem payloads do jogo. */
export interface FarmHistoryV1 {
  v: 1;
  /** Fixture ou dado real; histórico gravado pelo app sempre 'live'. */
  origin: 'live' | 'fixture';
  segments: FarmSegment[];
  summaries: FarmVisitSummary[];
  bossObservations: BossObservation[];
  updatedAt: number;
}

// ── Eventos normalizados (saída do normalizador de F2) ───────────────────────────────────────────
export interface FarmEventBase {
  /** Identidade opcional. Sem ela não há dedupe exato. */
  id?: string | number | null;
  /** Epoch ms do servidor, quando o pacote traz. */
  serverTs?: number | null;
  /** Epoch ms local de recebimento (relógio injetável). */
  receivedAt: number;
  /** Identidade do lote WS e posição dentro dele: abates dos dois lados de uma troca ficam atribuídos. */
  batchId?: string | number | null;
  order: number;
  /** Geração do socket; pacote de socket antigo é descartado antes. */
  generation: number;
}

export type FarmEvent =
  | (FarmEventBase & { kind: 'arrival-confirmed'; slug: string; tier?: number | null; origin: 'echo' | 'state' | 'welcome' })
  | (FarmEventBase & { kind: 'state'; context: Partial<Omit<FarmContext, 'accountId'>> })
  | (FarmEventBase & {
      kind: 'combat';
      outcome: 'kill' | 'death' | 'wipe' | 'capture' | 'boss-kill';
      slug: string | null;
      shiny?: boolean;
      xp?: { trainer?: number | null; active?: number | null; members?: MemberXp[] };
      gold?: number | null;
      drops?: DropTally[];
      speciesId?: SpeciesId | null;
    })
  | (FarmEventBase & { kind: 'move'; moveKind: 'sale' | 'deposit' | 'withdraw' | 'spend' | 'refund'; money?: Money; itemId?: ItemId | null; qty?: number | null })
  | (FarmEventBase & { kind: 'interrupt'; why: 'disconnect' | 'center' | 'other-area' | 'idle' | 'mode-change' | 'counter-dropped' })
  | (FarmEventBase & { kind: 'reset'; visitId: string | null; origin: 'user' | 'system' });

export type FarmEventKind = FarmEvent['kind'];

/** Lote cru que F6 entrega ao normalizador. O conteúdo é opaco aqui: nenhum parser mora neste arquivo. */
export interface FarmRawBatch {
  batchId?: string | number | null;
  receivedAt: number;
  generation: number;
  messages: readonly unknown[];
}

// ── Comparação ───────────────────────────────────────────────────────────────────────────────────
export interface FarmComparison {
  windowMin: 30 | 60;
  status: 'ready' | 'missing' | 'incompatible';
  /** Quando faltam minutos ativos para o checkpoint. */
  minutesMissing: number | null;
  a: { visitId: string; slug: string | null; tier: number | null } | null;
  b: { visitId: string; slug: string | null; tier: number | null } | null;
  /** Só preenchido com status 'ready'. */
  deltas: { xpPerHour: Reading; netGoldPerHour: Reading; killsPerHour: Reading } | null;
  /** Condições que divergem além da rota comparada (tier, boosts, ativo). */
  divergent: ('tier' | 'boosts' | 'active' | 'team' | 'seasonal' | 'automation')[];
  gap?: GapCode;
}

// ── Ranking e decisão ────────────────────────────────────────────────────────────────────────────
export type PrecedenceReason =
  | 'manual-recommends' | 'meta-rush' | 'full-progression' | 'outland-farm-legacy'
  | 'lock-held' | 'objective-conflict' | 'below-150' | 'no-release';

export interface RouteRow {
  slug: string;
  name?: string;
  area: FarmArea | null;
  /** O número que ordena, na unidade do objetivo efetivo. */
  primary: Reading;
  xpPerHour: Reading;
  netXpPerHour: Reading;
  grossGoldPerHour: Reading;
  netGoldPerHour: Reading;
  killsPerHour: Reading;
  dropsPerHour?: Reading;
  risk: 'low' | 'medium' | 'high' | null;
  blocked?: GapCode | 'quarantine' | 'immune' | 'cap' | 'level';
  tier: TierEvidence | null;
  basis: 'visit' | 'hunt-memory' | 'catalog-estimate' | 'none';
}

export interface RouteDecision {
  requestedObjective: FarmObjective;
  effectiveObjective: FarmObjective;
  precedence: PrecedenceReason;
  winner: RouteRow | null;
  alternative: RouteRow | null;
  rows: RouteRow[];
  blockers: { code: GapCode | 'quarantine' | 'immune' | 'cap'; slug?: string; reason?: string }[];
  /** Nível de evidência da decisão; estimativa nunca libera ação adicional. */
  evidence: 'measured' | 'mixed' | 'estimated';
  basis: string;
  ruleVersion: string;
  asOf: number;
}

// ── Preço por moeda ──────────────────────────────────────────────────────────────────────────────
export interface PriceFilters {
  speciesId?: SpeciesId | null;
  form?: string | null;
  shiny?: boolean | null;
  potency?: number | null;
  tm?: boolean | null;
  levelBand?: { min: number; max: number } | null;
  gradeBand?: { min: number; max: number } | null;
  /** Tolerância usada de fato (relaxamento registrado). */
  relaxed?: ('level' | 'grade' | 'form' | 'potency')[];
}

export interface Quartiles { q1: number | null; median: number | null; q3: number | null }

export interface PriceEvidence {
  /** Ativo: item (ID) ou espécie. */
  asset: { kind: 'item' | 'pokemon'; id: number };
  currency: Currency;
  /** Confirmada vs média vs oferta nunca se misturam em `median`. */
  sales: { n: number; windowDays: number | null; coverage: number | null; lastSaleAt: number | null; lastPrice: number | null };
  filters: PriceFilters;
  /** Mediana ponderada (padrão) e a simples, quando usada, rotuladas. */
  median: number | null;
  medianKind: 'weighted' | 'simple' | null;
  quartiles: Quartiles;
  /** Valor típico de uma unidade; lote em netForLot. */
  queriedAt: number | null;
  ask: { price: number | null; n: number | null } | null;
  /** Taxa e custos na própria moeda. null = custo desconhecido (não zero). */
  fee: { rule: string; version: string; amount: number | null } | null;
  costs: { listing: number | null; evolution: number | null; mega: number | null };
  /** Líquido por unidade e, se houver, o do lote pedido. */
  net: { unit: number | null; lotQty: number | null; lot: number | null };
  uncertainty: { low: number | null; high: number | null; quality: Quality | null };
  /** Idade do dado: da venda mais recente, não do TTL da consulta. */
  ageMs: number | null;
  samples: { price: number; at: number; qty: number }[];
  status: ReadingStatus;
  gap?: GapCode;
  notes: string[];
}

/** Regras de mercado verificadas, com origem e data. Catálogo válido prevalece sobre fallback. */
export interface VerifiedMarketRules {
  origin: 'catalog' | 'fallback-2026-11-30' | 'audit-2026-12-11';
  verifiedAt: string;
  version: string;
  /** Taxas em pontos percentuais; null quando a regra não foi verificada. */
  gold: { feePct: number | null; rounding: 'floor' | 'ceil' | null };
  orb: { itemFeePct: number | null; rounding: 'ceil' | null; pokemonTiers: { upTo: number | null; pct: number }[] };
  support: { orbHistory: boolean; itemHistory: boolean };
}

export interface MarketQueryKey {
  accountId: string;
  generation: number;
  seq: number;
  type: 'item' | 'pokemon' | 'average';
  itemId: ItemId | null;
  currency: Currency;
}

// ── Drops, Outland e boss ────────────────────────────────────────────────────────────────────────
export interface DropModifier {
  id: 'tier' | 'loot' | 'lure' | 'aoe' | 'bike' | 'event' | 'seasonal';
  multiplier: number | null;
  /** True: a chance informada já contém o efeito (não dobrar). null = desconhecido. */
  alreadyIncluded: boolean | null;
  proven: boolean;
}

export interface DropRule {
  itemId: ItemId;
  /** Chance por abate elegível, em 0–1, quando `chanceKind` é 'base' ou 'adjusted'. */
  chance: number | null;
  chanceKind: 'base' | 'adjusted' | 'unknown';
  quantityPerSuccess: number | null;
  modifiers: DropModifier[];
  eligibleSpecies?: SpeciesId[];
  source: ReadingSource;
  version: string;
}

export interface DropProjection {
  itemId: ItemId;
  /** Unidades por hora esperadas (longo prazo) e o observado na sessão, separados. */
  expected: Reading;
  observed: Reading;
  netPerHour: Partial<Record<Currency, Reading>>;
  killsPerHour: Reading;
  rule: DropRule | null;
  gap?: GapCode;
}

/** Opção de lote pré-calculada pelo main. O renderer só filtra por orçamento, nunca recalcula. */
export interface LotOption {
  qty: number;
  /** Líquido do lote declarado, na moeda. Nunca extrapolar entre lotes. */
  net: Money;
  /** Custo para executar (moeda por moeda); null = desconhecido. */
  cost: Money;
  note?: string;
}

export interface BossScenario {
  bossLevel: number | null;
  editionKey: string | null;
  /** 'sell' vende; 'use' consome token. Ambos são cenários informativos, sem comando associado. */
  quantity: number | null;
  sellOptions: LotOption[];
  /** Sem odds confiáveis ficam só `observed` e a alternativa de venda. */
  odds: 'known' | 'unknown';
  rotation: 'known' | 'unknown';
  observed: BossObservation[];
  expectedNet: Partial<Record<Currency, Reading>>;
  /** Venda sacrificada contada uma vez. */
  forgoneSale: Partial<Record<Currency, number | null>>;
  differential: Partial<Record<Currency, Reading>>;
  opportunityCostMs: number | null;
  gap?: GapCode;
}

export interface ReserveXpEntry {
  pokemonId: PokemonId | null;
  speciesId: SpeciesId | null;
  /** 5% do XP do ativo por abate elegível: estimativa do anúncio de 08/12, sem arredondamento presumido. */
  estimatePerKill: Reading;
  measuredTotal: Reading;
}

export interface ReserveView {
  entries: ReserveXpEntry[];
  activeXpPerKill: Reading;
  gap?: GapCode;
}

export type UpgradeBottleneck = 'clearing' | 'travel' | 'survival' | 'evolution' | 'reserve' | 'house' | 'unknown';

export interface UpgradeScenario {
  id: string;
  bottleneck: UpgradeBottleneck;
  /** Itens e pré-requisitos. */
  requires: { itemId: ItemId | null; qty: number | null; note?: string }[];
  cost: Money;
  /** Indicador afetado e ganho só nele. */
  affects: 'xp' | 'gold' | 'kills' | 'drops' | 'survival' | 'none';
  gain: Reading;
  /** Só com custo em gemas e incremento líquido positivo demonstrável. */
  paybackHours: Reading;
  source: 'free' | 'house' | 'shop' | 'unknown';
  manualInputs?: boolean;
  gap?: GapCode;
}

export interface ShinyView {
  targetId: SpeciesId | null;
  eligibleKillsPerHour: Reading;
  seen: Counter;
  attempts: Counter;
  caught: Counter;
  ball: { itemId: ItemId | null; stock: number | null };
  autoCatch: boolean | null;
  lure: boolean | null;
  /** Aparição e captura têm chances distintas; nenhuma é inferida sem base. */
  appearChance: Reading;
  captureChance: Reading;
  gap?: GapCode;
}

// ── FarmView: o que chega ao renderer ────────────────────────────────────────────────────────────
export type FarmAvailability = 'ready' | 'warming' | 'partial' | 'legacy' | 'unavailable';

export interface FarmCurrent {
  visitId: string;
  segmentId: string;
  slug: string | null;
  startedAt: number;
  activeMs: number;
  downtimeMs: number;
  context: FarmContext;
  xpPerHour: Reading;
  netXpPerHour: Reading;
  goldPerHour: Reading;
  netGoldPerHour: Reading;
  killsPerHour: Reading;
  deathsPerHour: Reading;
  consumptionPerHour: Reading;
  xp: { trainer: Counter; active: Counter; reserves: MemberXp[] };
  sales: Money;
  drops: DropTally[];
  shortSample: boolean;
}

export interface FarmView {
  v: typeof FARM_SCHEMA_VERSION;
  availability: FarmAvailability;
  /** Epoch ms da leitura. No Visual: horário do último retrato. */
  asOf: number | null;
  /** True quando é o último retrato guardado e a leitura atual está indisponível. */
  stale?: boolean;
  current: FarmCurrent | null;
  history: { segments: number; summaries: FarmVisitSummary[] };
  comparisons: FarmComparison[];
  decision: RouteDecision | null;
  tier: TierEvidence | null;
  shiny: ShinyView | null;
  projections: DropProjection[];
  prices: PriceEvidence[];
  boss: BossScenario[];
  reserves: ReserveView | null;
  upgrades: UpgradeScenario[];
  /** Funções que o runtime já sustenta. A UI nova só ativa o que estiver true. */
  capabilities: { reset: boolean; objectiveDrops: boolean; shinyTarget: boolean; prices: boolean };
}

// ── Reset de medição (IPC estreito de F6) ────────────────────────────────────────────────────────
export type ResetMeasurementError = 'unknown-account' | 'no-active-reading' | 'visit-mismatch' | 'busy' | 'unsupported';
export type ResetMeasurementResult = { ok: true; visitId: string } | { ok: false; error: ResetMeasurementError };

// ── Assinaturas de entrada e saída por fase (só tipos; sem dependência de Electron) ──────────────
export interface FarmClock { now(): number }

/** F3 → F2: custo de uso por abate em função pura (F2 recebe por callback). */
export interface BattleUseInput {
  balls: { itemId: ItemId; qty: number }[];
  potions: { itemId: ItemId; qty: number }[];
  revives: { itemId: ItemId; qty: number }[];
  /** Preços de loja por item; item sem preço torna o custo desconhecido, não zero. */
  prices: Record<number, number | null>;
}
export interface BattleUseCost {
  ball: FamilyCost;
  heal: FamilyCost;
  revive: FamilyCost;
  total: number | null;
  unknownCost: boolean;
}
export type PriceBattleUse = (input: BattleUseInput) => BattleUseCost;

/** F2. Um recorder por conta; relógio injetável. */
export interface FarmRecorderDeps {
  clock: FarmClock;
  accountId: string;
  priceBattleUse: PriceBattleUse;
}
export interface FarmRecorder {
  ingest(events: readonly FarmEvent[]): void;
  checkpoint(): void;
  /** Idempotente: repetir com a visita já fechada não abre outra. */
  reset(expectedVisitId?: string | null): ResetMeasurementResult;
  restore(history: FarmHistoryV1 | null | undefined): void;
  snapshot(): { current: FarmCurrent | null; history: FarmHistoryV1; comparisons: FarmComparison[] };
  compare(windowMin: 30 | 60): FarmComparison;
}
export type NormalizeFarmEvents = (batch: FarmRawBatch) => FarmEvent[];
/** Trilha somente leitura na ordem original do WS (F2 → F6). */
export interface FarmEventTrail {
  subscribe(cb: (events: readonly FarmEvent[], origin: { batchId: string | number | null; confirmation: 'echo' | 'state' | 'none' }) => void): () => void;
}

/** F3. */
export interface NormalizedFarmObjective { objective: FarmObjective; shinyTargetId: number | null }
export type NormalizeFarmObjective = (cfg: { objective?: unknown; shinyTargetId?: unknown }) => NormalizedFarmObjective;
export interface TierInput {
  slug: string;
  requested: number | null;
  echoed: number | null;
  trainerLevel: number | null;
  catalogMax: number | null;
  multiplier: number | null;
}
export type ResolveTier = (input: TierInput) => TierEvidence;
export interface RankRoutesInput {
  objective: FarmObjective;
  mode: 'manual' | 'meta-rush' | 'outland-farm' | 'full';
  trainerLevel: number | null;
  shinyTargetId: number | null;
  candidates: RouteRow[];
  locked: string | null;
  quarantined: string[];
  clock: FarmClock;
}
export type RankRoutes = (input: RankRoutesInput) => RouteDecision;
/** Dependência opcional do engine: leituras compatíveis fornecidas por F6. null = sem leitura. */
export interface FarmReadingsForEngine {
  liveVisit?(): FarmCurrent | null;
  previousVisits?(): readonly FarmSegment[];
  current(slug: string): Pick<FarmCurrent, 'xpPerHour' | 'netXpPerHour' | 'goldPerHour' | 'netGoldPerHour' | 'killsPerHour' | 'shortSample'> | null;
}

/** F4. Injetável em F5: F6 liga as duas. */
export interface PriceEvidenceInput {
  asset: PriceEvidence['asset'];
  currency: Currency;
  filters: PriceFilters;
  rules: VerifiedMarketRules;
  now: number;
  lotQty?: number | null;
}
export type PriceEvidenceFn = (input: PriceEvidenceInput) => PriceEvidence;
export interface NetForLotInput { currency: Currency; unitPrice: number; qty: number; asset: PriceEvidence['asset']; rules: VerifiedMarketRules }
/** Líquido do lote inteiro, taxa aplicada uma vez, em inteiros. null = regra desconhecida. */
export type NetForLot = (input: NetForLotInput) => number | null;
export type NormalizeMarketRules = (raw: unknown, origin: VerifiedMarketRules['origin'], verifiedAt: string) => VerifiedMarketRules;
export interface RadarReadInput { itemId: ItemId; currency: Currency }

/** F5. Funções puras; F4 entra por injeção. */
export interface ProjectDropsInput {
  killsPerHour: Reading;
  rules: DropRule[];
  observed: DropTally[];
  observedMs: number;
  lotQty: Partial<Record<ItemId, number>>;
  netForLot: NetForLot;
  rulesVersion: string;
}
export type ProjectDrops = (input: ProjectDropsInput) => DropProjection[];
export interface CompareBossInput {
  tokenItemId: ItemId;
  quantity: number | null;
  observed: BossObservation[];
  prices: PriceEvidence[];
  nowServerTs: number;
  netForLot: NetForLot;
}
export type CompareBoss = (input: CompareBossInput) => BossScenario[];
export interface ReserveXpInput { activeXpPerKill: Reading; team: TeamMember[]; measured: MemberXp[] }
export type ReserveXpFn = (input: ReserveXpInput) => ReserveView;
export interface AdviseUpgradesInput {
  current: FarmCurrent | null;
  budget: Money;
  options: UpgradeScenario[];
  manual?: { id: string; note: string }[];
}
export type AdviseUpgrades = (input: AdviseUpgradesInput) => UpgradeScenario[];

/** F6. Estados e IPC. */
export interface FarmIpc {
  resetMeasurement(id: string, expectedVisitId: string): Promise<ResetMeasurementResult>;
}

/** F7/F8: fatias mínimas que cada consumidor lê. Nunca o FarmView inteiro em props soltas. */
export type FarmCardSlice = Pick<FarmView, 'availability' | 'asOf' | 'stale' | 'current' | 'comparisons' | 'capabilities'>;
export type FarmRouteSlice = Pick<FarmView, 'availability' | 'decision' | 'tier' | 'shiny' | 'projections' | 'capabilities'>;
export type FarmTeamSlice = Pick<FarmView, 'availability' | 'reserves' | 'upgrades' | 'capabilities'>;
export type FarmMarketSlice = Pick<FarmView, 'availability' | 'prices' | 'projections' | 'boss' | 'capabilities'>;

// ── Construtores de ausência (usados por fábricas e consumidores) ────────────────────────────────
export function unavailable(unit: ReadingUnit, gap: GapCode, reason?: string): Reading {
  return reason === undefined
    ? { value: null, unit, source: 'none', status: 'unavailable', gap }
    : { value: null, unit, source: 'none', status: 'unavailable', gap, reason };
}

export function measured(value: number, unit: ReadingUnit, source: ReadingSource = 'event', extra: Partial<Reading> = {}): Reading {
  return { value, unit, source, status: 'measured', ...extra };
}
