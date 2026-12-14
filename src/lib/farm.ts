// Modelos de apresentação do farm (F7b). Tudo aqui é puro e sem React: o JSX só desenha o que estas funções devolvem.
//
// Regras:
//  - Nenhuma leitura é calculada de novo. Os números vêm do `FarmView` do main; aqui só se escolhe, formata e rotula.
//  - `null` (lido e desconhecido), `0` (zero observado) e campo ausente (nunca lido) têm três saídas diferentes.
//  - Moedas e unidades nunca se somam entre si. Totais são sempre por unidade ou por moeda, com cobertura.
//  - This module never changes the objective, mode or permissions.
import type { AccountView, AutopilotConfig, AutopilotMode, HuntObjective } from '../../shared/types';
import type {
  ReserveView, BoostEffect, Counter, Currency, DropProjection, FarmComparison, FarmContext, FarmCurrent, FarmObjective, FarmView, GapCode,
  Money, PrecedenceReason, Reading, ReadingUnit, ResetMeasurementError, ResetMeasurementResult, RouteDecision, RouteRow, ShinyView,
  TierEvidence, UpgradeBottleneck, UpgradeScenario,
} from '../../shared/farm';
import { FARM_LIMITS } from '../../shared/farm';
import { checkBudget, type BudgetFit } from '../../shared/farm-scenarios';

// ── Rótulos ──────────────────────────────────────────────────────────────────────────────────────
export const GAP_LABEL: Record<GapCode, string> = {
  'not-observed': 'Ainda não lido',
  'no-stable-id': 'Eventos sem identidade: contagem parcial',
  'ambiguous-interval': 'Intervalo ambíguo',
  'short-sample': 'Amostra curta',
  'no-checkpoint': 'Faltam minutos ativos',
  'unknown-cost': 'Custo desconhecido',
  'no-price': 'Sem preço',
  'stale-price': 'Preço antigo',
  'no-link': 'Sem vínculo de venda',
  'no-odds': 'Sem chance conhecida',
  'no-catalog': 'Sem catálogo',
  'no-team': 'Sem equipe identificada',
  'unknown-rotation': 'Rotação desconhecida',
  'unsupported-query': 'Consulta não suportada',
  'invalid-input': 'Entrada inválida',
  'below-requirement': 'Abaixo do requisito',
  'budget-zero': 'Orçamento zero',
  'mixed-currency': 'Moeda sem orçamento',
  conflict: 'Conflito com o modo',
};

export const UNIT_LABEL: Record<ReadingUnit, string> = {
  xp: 'XP', 'xp/h': 'XP/h', gold: 'ouro', 'gold/h': 'ouro/h', orb: 'Gemas', 'orb/h': 'Gemas/h', diamonds: 'Diamantes', 'diamonds/h': 'Diamantes/h',
  kills: 'abates', 'kills/h': 'abates/h', deaths: 'mortes', 'deaths/h': 'mortes/h', units: 'un.', 'units/h': 'un./h', attempts: 'tentativas',
  count: '', ms: '', min: 'min', pct: '%', ratio: '×', level: 'Nv.',
};

export const CURRENCY_LABEL: Record<Currency, string> = { gold: 'Ouro', orb: 'Gemas', diamonds: 'Diamantes' };
/** Chave do `currencyIcon` do jogo para cada moeda do contrato. */
export const CURRENCY_ICON: Record<Currency, 'gold' | 'gem' | 'diamond'> = { gold: 'gold', orb: 'gem', diamonds: 'diamond' };
const CURRENCIES: readonly Currency[] = ['gold', 'orb', 'diamonds'];

export const OBJECTIVE_INFO: Record<FarmObjective, { label: string; unit: ReadingUnit; unitLabel: string; hint: string }> = {
  xp: { label: 'XP', unit: 'xp/h', unitLabel: 'XP líquido/h', hint: 'Prefere a hunt com mais XP líquido por hora.' },
  gold: { label: 'Ouro', unit: 'gold/h', unitLabel: 'Ouro líquido/h', hint: 'Prefere a hunt com mais ouro líquido por hora, já descontado o consumo.' },
  shiny: { label: 'Shiny', unit: 'kills/h', unitLabel: 'Encontros/h', hint: 'Prefere a hunt com mais encontros por hora da espécie-alvo.' },
  drops: { label: 'Drops', unit: 'units/h', unitLabel: 'Itens/h', hint: 'Prefere a Outland com mais abates por hora no maior degrau liberado.' },
};
export const OBJECTIVE_ORDER: readonly FarmObjective[] = ['xp', 'gold', 'shiny', 'drops'];

export const PRECEDENCE_LABEL: Record<PrecedenceReason, string> = {
  'manual-recommends': 'Manual: só recomenda',
  'meta-rush': 'Meta Rush aplica a meta',
  'full-progression': 'Completo: o plano de Progressão vem antes',
  'outland-farm-legacy': 'Modo Outland legado',
  'lock-held': 'Trava de 10 min ativa',
  'objective-conflict': 'Objetivo e modo conflitam',
  'below-150': 'Abaixo do nível 150',
  'no-release': 'Degrau ainda não liberado',
};

export const MODE_NOTE: Record<AutopilotMode, string> = {
  manual: 'Manual: o ranking só recomenda, nada é trocado.',
  'meta-rush': 'Meta Rush: aplica a meta dentro das hunts permitidas.',
  full: 'Completo: o plano de Progressão vem antes; o objetivo ordena o resto.',
  'outland-farm': 'Outland: sempre o maior degrau liberado; shiny não vale aqui.',
};

export const RISK_LABEL = { low: 'baixo', medium: 'médio', high: 'alto' } as const;
export const RISK_TONE = { low: 'ok', medium: 'warn', high: 'danger' } as const;

export const BOTTLENECK_LABEL: Record<UpgradeBottleneck, string> = {
  clearing: 'Limpeza e AoE', travel: 'Deslocamento e bike', survival: 'Sobrevivência do time', evolution: 'Evolução', reserve: 'Reservas', house: 'Casa', unknown: 'Gargalo não medido',
};
export const SOURCE_LABEL: Record<UpgradeScenario['source'], string> = { free: 'Gratuito', house: 'Casa', shop: 'Loja', unknown: 'Origem não identificada' };
export const SOURCE_ORDER: readonly UpgradeScenario['source'][] = ['free', 'house', 'shop', 'unknown'];
export const BOOST_LABEL: Record<BoostEffect['kind'], string> = {
  xp: 'XP', gold: 'Ouro', loot: 'Loot', lure: 'Lure', shiny: 'Shiny', capture: 'Captura', event: 'Evento', seasonal: 'Dia sazonal', other: 'Boost',
};
export const BUDGET_FIT_LABEL: Record<BudgetFit, string> = {
  fits: 'Cabe no orçamento', free: 'Sem custo', 'over-budget': 'Acima do orçamento', 'budget-zero': 'Orçamento zero',
  'mixed-currency': 'Sem orçamento nessa moeda', 'unknown-cost': 'Custo desconhecido',
};
export const RESET_ERROR_LABEL: Record<ResetMeasurementError | 'ipc', string> = {
  'unknown-account': 'Conta não encontrada.',
  'no-active-reading': 'Não há leitura ativa para zerar.',
  'visit-mismatch': 'A visita mudou antes do reset. Confira a leitura atual.',
  busy: 'Outro reset está em andamento.',
  unsupported: 'Esta versão do app ainda não zera a medição.',
  ipc: 'Falha ao falar com o app.',
};

// ── Números e leituras ───────────────────────────────────────────────────────────────────────────
const NF = new Intl.NumberFormat('pt-BR');
const NF1 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const NFC = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 1.234 · 12,5 · 120 mil. Nunca devolve "NaN"; sem número, o traço. */
export function fmtNumber(v: number | null | undefined, compact = false): string {
  if (!isNum(v)) return '—';
  if (compact && Math.abs(v) >= 10_000) return NFC.format(v);
  return Number.isInteger(v) || Math.abs(v) >= 100 ? NF.format(Math.round(v)) : NF1.format(v);
}

export function fmtMinutes(ms: number | null | undefined): string {
  if (!isNum(ms) || ms < 0) return '—';
  const total = Math.floor(ms / 60_000);
  if (total < 1) return '< 1 min';
  const h = Math.floor(total / 60);
  return h ? `${h} h ${String(total % 60).padStart(2, '0')} min` : `${total} min`;
}

export type ReadingKind = 'value' | 'zero' | 'estimate' | 'partial' | 'missing';
export interface ReadingText {
  /** Valor pronto para o número grande (com "~" quando estimado). "—" quando ausente. */
  text: string;
  unit: string;
  kind: ReadingKind;
  /** Motivo curto da ausência ou ressalva (amostra curta, base estimada...). */
  note: string | null;
  shortSample: boolean;
}

function unitSuffix(unit: ReadingUnit): string { return UNIT_LABEL[unit]; }

/** Um `Reading` em texto. Ausente ≠ zero: `value: 0` medido vira "0"; `null` vira traço com o motivo. */
export function readingText(r: Reading | null | undefined, opts: { compact?: boolean; signed?: boolean } = {}): ReadingText {
  if (!r) return { text: '—', unit: '', kind: 'missing', note: 'Ainda não lido', shortSample: false };
  const unit = unitSuffix(r.unit);
  const shortSample = r.shortSample === true;
  if (!isNum(r.value) || r.status === 'unavailable') {
    const note = r.gap ? GAP_LABEL[r.gap] : r.reason ?? 'Sem leitura';
    return { text: '—', unit, kind: 'missing', note, shortSample };
  }
  let body: string;
  if (r.unit === 'ms') body = fmtMinutes(r.value);
  else if (r.unit === 'pct') body = `${fmtNumber(r.value)}%`;
  else body = fmtNumber(r.value, opts.compact);
  if (opts.signed && r.value > 0) body = `+${body}`;
  const estimated = r.status === 'estimated';
  const partial = r.status === 'partial';
  const notes = [
    estimated ? 'Estimativa' : null,
    partial ? (r.gap ? GAP_LABEL[r.gap] : 'Leitura parcial') : null,
    shortSample ? 'Amostra curta' : null,
  ].filter((x): x is string => x !== null);
  return {
    text: estimated ? `~${body}` : body,
    unit: r.unit === 'ms' ? '' : unit,
    kind: partial ? 'partial' : estimated ? 'estimate' : r.value === 0 ? 'zero' : 'value',
    note: notes.length ? notes.join(' · ') : null,
    shortSample,
  };
}

export interface CounterText { text: string; ambiguous: boolean; missing: boolean }
export function counterText(c: Counter | null | undefined): CounterText {
  if (!c || !isNum(c.value)) return { text: '—', ambiguous: false, missing: true };
  return { text: fmtNumber(c.value, true), ambiguous: c.ambiguous === true || c.by === 'inferred', missing: false };
}

/** Dinheiro por moeda. Chave ausente = moeda não envolvida; `null` = desconhecido; `0` = zero observado. */
export function moneyEntries(m: Money | null | undefined): { currency: Currency; text: string; known: boolean }[] {
  if (!m) return [];
  return CURRENCIES.filter((c) => Object.prototype.hasOwnProperty.call(m, c) && m[c] !== undefined)
    .map((c) => ({ currency: c, text: isNum(m[c]) ? fmtNumber(m[c], true) : '—', known: isNum(m[c]) }));
}

// ── Estado do contrato na conta ──────────────────────────────────────────────────────────────────
export type FarmPanelState = 'legacy' | 'loading' | 'ready' | 'partial' | 'stale' | 'unavailable';

export interface FarmGate {
  view: FarmView | null;
  state: FarmPanelState;
  /** "Leitura legada": a conta não traz o contrato novo. Controles novos ficam desligados. */
  legacy: boolean;
  canReset: boolean;
  canDrops: boolean;
  canShinyTarget: boolean;
  /** Visita atual quando existe leitura viva. */
  current: FarmCurrent | null;
}

export function farmGate(a: Pick<AccountView, 'farm'>): FarmGate {
  const view = a.farm ?? null;
  if (!view) return { view: null, state: 'legacy', legacy: true, canReset: false, canDrops: false, canShinyTarget: false, current: null };
  const state: FarmPanelState = view.availability === 'ready' ? 'ready'
    : view.availability === 'warming' ? 'loading'
      : view.availability === 'partial' ? 'partial'
        : view.availability === 'legacy' ? 'stale' : 'unavailable';
  const live = state === 'ready' || state === 'loading' || state === 'partial';
  return {
    view, state, legacy: false,
    canReset: view.capabilities.reset === true && live && view.current !== null && !view.stale,
    canDrops: view.capabilities.objectiveDrops === true,
    canShinyTarget: view.capabilities.shinyTarget === true,
    // No retrato guardado (Visual, queda) mostra a última visita, marcada; reset só com leitura viva.
    current: live || state === 'stale' ? view.current : null,
  };
}

export const STATE_LABEL: Record<FarmPanelState, string> = {
  legacy: 'Leitura legada', loading: 'Medindo', ready: 'Medição ao vivo', partial: 'Medição parcial', stale: 'Último retrato', unavailable: 'Sem leitura',
};

export function asOfLabel(asOf: number | null | undefined): string {
  if (!isNum(asOf)) return '—';
  return new Date(asOf).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

// ── Objetivo e alvo (única fonte: autopilot.objective) ───────────────────────────────────────────
export interface ObjectiveOption { id: FarmObjective; label: string; enabled: boolean; reason: string | null }

export function objectiveOf(cfg: Pick<AutopilotConfig, 'objective'>): FarmObjective {
  const o = cfg.objective;
  return o === 'gold' || o === 'shiny' || o === 'drops' ? o : 'xp';
}

export function objectiveOptions(gate: FarmGate): ObjectiveOption[] {
  return OBJECTIVE_ORDER.map((id) => {
    if (id !== 'drops') return { id, label: OBJECTIVE_INFO[id].label, enabled: true, reason: null };
    return gate.canDrops
      ? { id, label: OBJECTIVE_INFO[id].label, enabled: true, reason: null }
      : { id, label: OBJECTIVE_INFO[id].label, enabled: false, reason: gate.legacy ? 'Disponível quando o app trouxer a leitura nova do farm.' : 'Este runtime ainda não sustenta o objetivo Drops.' };
  });
}

/** O patch do seletor: só o objetivo. Nunca modo, permissão nem gasto. */
export const objectivePatch = (id: FarmObjective): Pick<AutopilotConfig, 'objective'> => ({ objective: id as HuntObjective });

export type TargetParse = { ok: true; id: number | null } | { ok: false; reason: string };
/** Alvo shiny: vazio remove; inteiro de 1 a 999999 aplica; o resto é inválido e não vai ao main. */
export function parseShinyTarget(text: string): TargetParse {
  const t = text.trim().replace(/^#/, '');
  if (t === '') return { ok: true, id: null };
  if (!/^\d{1,6}$/.test(t)) return { ok: false, reason: 'Use o número da espécie, de 1 a 999999.' };
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1) return { ok: false, reason: 'Use o número da espécie, de 1 a 999999.' };
  return { ok: true, id: n };
}
export const shinyTargetPatch = (id: number | null): Pick<AutopilotConfig, 'shinyTargetId'> => ({ shinyTargetId: id });

// ── Decisão, risco e tier ────────────────────────────────────────────────────────────────────────
export interface TierText {
  current: string;
  currentValue: number | null;
  allowedMaxValue: number | null;
  /** O degrau pedido ainda não foi confirmado pelo servidor: tier enviado não é tier aplicado. */
  pending: boolean;
  allowedMax: string;
  next: string;
  multiplier: string;
  /** Sem a chance base, o multiplicador nunca vira probabilidade. */
  note: string | null;
  source: string;
}
const SOURCE_NAME: Record<string, string> = {
  event: 'evento do jogo', counter: 'contador', state: 'estado do jogo', catalog: 'catálogo', sale: 'venda', average: 'média', ask: 'oferta', npc: 'loja NPC',
  manual: 'manual', derived: 'derivado', fixture: 'fixture', none: 'sem origem',
};
export const sourceName = (s: string): string => SOURCE_NAME[s] ?? s;

export function tierText(t: TierEvidence | null | undefined): TierText | null {
  if (!t) return null;
  const pending = isNum(t.requested) && t.requested !== t.current;
  return {
    current: isNum(t.current) ? `Degrau ${t.current}` : 'Não confirmado',
    currentValue: isNum(t.current) ? t.current : null,
    allowedMaxValue: isNum(t.allowedMax) ? t.allowedMax : null,
    pending,
    allowedMax: isNum(t.allowedMax) ? `Máx. ${t.allowedMax}` : 'Máx. —',
    next: isNum(t.nextLevel) ? `Próximo: nível ${t.nextLevel}` : 'Próximo —',
    multiplier: isNum(t.multiplier) ? `×${NF1.format(t.multiplier)}` : '×—',
    note: t.baseKnown ? null : 'Sem a chance base: o multiplicador não vira probabilidade.',
    source: sourceName(t.source),
  };
}

export interface RouteRowText {
  slug: string;
  name: string;
  primary: ReadingText;
  risk: { label: string; tone: 'ok' | 'warn' | 'danger' } | null;
  tier: TierText | null;
  basis: { label: string; estimated: boolean };
  blocked: string | null;
  outland: boolean;
}
const BASIS_LABEL: Record<RouteRow['basis'], { label: string; estimated: boolean }> = {
  visit: { label: 'Medido nesta visita', estimated: false },
  'hunt-memory': { label: 'Memória da hunt', estimated: false },
  'catalog-estimate': { label: 'Base estimada pelo catálogo', estimated: true },
  none: { label: 'Sem base', estimated: true },
};
const BLOCK_LABEL: Record<string, string> = { quarantine: 'Em quarentena', immune: 'Imune', cap: 'Acima do teto de segurança', level: 'Nível insuficiente' };

export function routeRowText(row: RouteRow | null | undefined): RouteRowText | null {
  if (!row) return null;
  return {
    slug: row.slug,
    name: row.name ?? row.slug,
    primary: readingText(row.primary, { compact: true }),
    risk: row.risk ? { label: RISK_LABEL[row.risk], tone: RISK_TONE[row.risk] } : null,
    tier: tierText(row.tier),
    basis: BASIS_LABEL[row.basis],
    blocked: row.blocked ? (BLOCK_LABEL[row.blocked] ?? GAP_LABEL[row.blocked as GapCode] ?? String(row.blocked)) : null,
    outland: row.area === 'outland',
  };
}

export interface DecisionText {
  requested: FarmObjective;
  effective: FarmObjective;
  /** Pedido e efetivo diferem: o modo ou o plano prevaleceu. */
  overridden: boolean;
  precedence: string;
  conflict: boolean;
  /** Nome da meta que ordena; a unidade vem na própria leitura (nunca presumida pelo objetivo). */
  metricLabel: string;
  reason: string;
  winner: RouteRowText | null;
  alternative: RouteRowText | null;
  blockers: { text: string; slug: string | null }[];
  evidence: 'measured' | 'mixed' | 'estimated';
  evidenceLabel: string;
  estimated: boolean;
}
const EVIDENCE_LABEL: Record<RouteDecision['evidence'], string> = { measured: 'Medido', mixed: 'Medido e estimado', estimated: 'Estimado' };

export function decisionText(d: RouteDecision | null | undefined): DecisionText | null {
  if (!d) return null;
  return {
    requested: d.requestedObjective,
    effective: d.effectiveObjective,
    overridden: d.requestedObjective !== d.effectiveObjective,
    precedence: PRECEDENCE_LABEL[d.precedence],
    conflict: d.precedence === 'objective-conflict',
    metricLabel: `Meta ${OBJECTIVE_INFO[d.effectiveObjective].label}`,
    reason: d.basis.slice(0, FARM_LIMITS.maxReasonChars),
    winner: routeRowText(d.winner),
    alternative: routeRowText(d.alternative),
    blockers: d.blockers.slice(0, FARM_LIMITS.maxBlockers).map((b) => ({
      text: b.reason ?? (BLOCK_LABEL[b.code] ?? GAP_LABEL[b.code as GapCode] ?? String(b.code)), slug: b.slug ?? null,
    })),
    evidence: d.evidence,
    evidenceLabel: EVIDENCE_LABEL[d.evidence],
    estimated: d.evidence !== 'measured',
  };
}

/** Trava de 10 min do motor (dado legado do engine, não do contrato novo). */
export function lockLeftMs(lockUntil: number | null | undefined, now: number): number {
  return isNum(lockUntil) && lockUntil > now ? lockUntil - now : 0;
}

// ── Shiny e drops ────────────────────────────────────────────────────────────────────────────────
export interface ShinyText {
  targetId: number | null;
  volume: ReadingText;
  seen: CounterText;
  attempts: CounterText;
  caught: CounterText;
  ballItemId: number | null;
  stock: string;
  autoCatch: string;
  lure: string;
  appear: ReadingText;
  capture: ReadingText;
  gap: string | null;
}
const triState = (v: boolean | null | undefined): string => (v === true ? 'Ligado' : v === false ? 'Desligado' : 'Não lido');

export function shinyText(s: ShinyView | null | undefined): ShinyText | null {
  if (!s) return null;
  return {
    targetId: s.targetId,
    volume: readingText(s.eligibleKillsPerHour, { compact: true }),
    seen: counterText(s.seen), attempts: counterText(s.attempts), caught: counterText(s.caught),
    ballItemId: s.ball.itemId,
    stock: isNum(s.ball.stock) ? fmtNumber(s.ball.stock) : '—',
    autoCatch: triState(s.autoCatch), lure: triState(s.lure),
    appear: readingText(s.appearChance), capture: readingText(s.captureChance),
    gap: s.gap ? GAP_LABEL[s.gap] : null,
  };
}

export interface ProjectionText {
  itemId: number;
  expected: ReadingText;
  /** Observado na sessão fica à parte da expectativa de longo prazo. */
  observed: ReadingText;
  net: { currency: Currency; reading: ReadingText }[];
  chance: string;
  gap: string | null;
}
const CHANCE_KIND = { base: 'Chance base', adjusted: 'Chance já ajustada', unknown: 'Chance desconhecida' } as const;

export function projectionText(p: DropProjection): ProjectionText {
  return {
    itemId: p.itemId,
    expected: readingText(p.expected, { compact: true }),
    observed: readingText(p.observed, { compact: true }),
    net: CURRENCIES.filter((c) => p.netPerHour[c]).map((c) => ({ currency: c, reading: readingText(p.netPerHour[c], { compact: true }) })),
    chance: p.rule ? CHANCE_KIND[p.rule.chanceKind] : 'Sem regra',
    gap: p.gap ? GAP_LABEL[p.gap] : null,
  };
}

/** Projeções do mesmo item aparecem uma vez (alternativas de rota não dobram o drop). */
export function projectionRows(list: readonly DropProjection[] | null | undefined): ProjectionText[] {
  const seen = new Set<number>();
  const out: ProjectionText[] = [];
  for (const p of list ?? []) {
    if (seen.has(p.itemId)) continue;
    seen.add(p.itemId);
    out.push(projectionText(p));
    if (out.length >= FARM_LIMITS.maxProjections) break;
  }
  return out;
}

// ── Visita atual ─────────────────────────────────────────────────────────────────────────────────
export interface BoostText { id: string; label: string; multiplier: string; left: string; expired: boolean }

export function boostText(b: BoostEffect, now: number): BoostText {
  const left = isNum(b.expiresAt) ? b.expiresAt - now : null;
  return {
    id: b.id,
    label: BOOST_LABEL[b.kind],
    multiplier: isNum(b.multiplier) ? `×${NF1.format(b.multiplier)}` : 'ativo',
    left: left === null ? 'sem prazo lido' : left <= 0 ? 'expirou' : fmtMinutes(left),
    expired: left !== null && left <= 0,
  };
}

export interface VisitText {
  visitId: string;
  slug: string;
  elapsed: string;
  active: string;
  downtime: string | null;
  tier: TierText | null;
  boosts: BoostText[];
  automation: { id: string; label: string; state: string; on: boolean | null }[];
  teamSize: number;
  shortSample: boolean;
  /** Custo incerto: ouro líquido sem custo conhecido. */
  costUncertain: boolean;
  netXp: ReadingText;
  xp: ReadingText;
  gold: ReadingText;
  netGold: ReadingText;
  consumption: ReadingText;
  kills: ReadingText;
  deaths: ReadingText;
  trainerXp: CounterText;
  activeXp: CounterText;
  reservesXp: { text: string; partial: boolean; count: number };
  sales: ReturnType<typeof moneyEntries>;
  drops: { itemId: number; qty: string; ambiguous: boolean }[];
}

const AUTOMATION_NAME: Record<string, string> = { 'auto-ball': 'Auto Catch', lure: 'Lure', potion: 'Poção auto', revive: 'Revive auto' };

export function visitText(c: FarmCurrent, now: number): VisitText {
  const ctx: FarmContext = c.context;
  const reserves = c.xp.reserves;
  const known = reserves.filter((r) => isNum(r.xp));
  const reservesTotal = known.reduce((s, r) => s + (r.xp as number), 0);
  const netGoldUnknown = !isNum(c.netGoldPerHour.value) || c.netGoldPerHour.gap === 'unknown-cost';
  return {
    visitId: c.visitId,
    slug: c.slug ?? '—',
    elapsed: fmtMinutes(Math.max(0, now - c.startedAt)),
    active: fmtMinutes(c.activeMs),
    downtime: c.downtimeMs > 0 ? fmtMinutes(c.downtimeMs) : null,
    tier: tierText(ctx.tier),
    boosts: ctx.boosts.map((b) => boostText(b, now)),
    automation: ctx.automation.map((x) => ({ id: x.id, label: AUTOMATION_NAME[x.id] ?? x.id, state: triState(x.on), on: x.on })),
    teamSize: ctx.team.length,
    shortSample: c.shortSample,
    costUncertain: netGoldUnknown || c.consumptionPerHour.value === null,
    netXp: readingText(c.netXpPerHour, { compact: true }),
    xp: readingText(c.xpPerHour, { compact: true }),
    gold: readingText(c.goldPerHour, { compact: true }),
    netGold: readingText(c.netGoldPerHour, { compact: true }),
    consumption: readingText(c.consumptionPerHour, { compact: true }),
    kills: readingText(c.killsPerHour, { compact: true }),
    deaths: readingText(c.deathsPerHour, { compact: true }),
    trainerXp: counterText(c.xp.trainer),
    activeXp: counterText(c.xp.active),
    // O total das reservas é a soma só dos membros identificados e lidos; se algum faltou, a leitura é parcial.
    reservesXp: reserves.length === 0
      ? { text: '—', partial: false, count: 0 }
      : { text: known.length ? fmtNumber(reservesTotal, true) : '—', partial: known.length < reserves.length, count: reserves.length },
    sales: moneyEntries(c.sales),
    drops: c.drops.slice(0, FARM_LIMITS.maxDropsPerSegment).map((d) => ({ itemId: d.itemId, qty: fmtNumber(d.qty), ambiguous: d.by === 'inferred' })),
  };
}

// ── Comparação 30/60 min ─────────────────────────────────────────────────────────────────────────
const DIVERGENT_LABEL: Record<FarmComparison['divergent'][number], string> = {
  tier: 'degrau', boosts: 'boosts', active: 'Pokémon ativo', team: 'equipe', seasonal: 'dia sazonal', automation: 'automação',
};

export interface ComparisonText {
  windowMin: 30 | 60;
  status: FarmComparison['status'];
  headline: string;
  a: string | null;
  b: string | null;
  deltas: { label: string; reading: ReadingText }[];
  divergent: string[];
}

export function comparisonText(c: FarmComparison): ComparisonText {
  const missing = c.status === 'missing';
  const headline = c.status === 'ready' ? `${c.windowMin} min comparados`
    : missing ? (isNum(c.minutesMissing) ? `Faltam ${c.minutesMissing} min ativos` : 'Sem visita compatível')
      : 'Visitas não comparáveis';
  const side = (x: FarmComparison['a']) => (x ? `${x.slug ?? '—'}${isNum(x.tier) ? ` · degrau ${x.tier}` : ''}` : null);
  return {
    windowMin: c.windowMin,
    status: c.status,
    headline,
    a: side(c.a), b: side(c.b),
    deltas: c.deltas ? [
      { label: 'XP/h', reading: readingText(c.deltas.xpPerHour, { compact: true, signed: true }) },
      { label: 'Ouro líq./h', reading: readingText(c.deltas.netGoldPerHour, { compact: true, signed: true }) },
      { label: 'Abates/h', reading: readingText(c.deltas.killsPerHour, { compact: true, signed: true }) },
    ] : [],
    divergent: c.divergent.map((d) => DIVERGENT_LABEL[d]),
  };
}

// ── Zerar medição (um estado por conta, resistente à troca rápida de conta) ──────────────────────
export type ResetPhase =
  | { kind: 'idle' }
  | { kind: 'pending'; expectedVisitId: string; startedAt: number }
  | { kind: 'done'; expectedVisitId: string; newVisitId: string; at: number }
  | { kind: 'error'; expectedVisitId: string; error: ResetMeasurementError | 'ipc'; at: number };

export interface ResetApi { (id: string, expectedVisitId: string): Promise<ResetMeasurementResult> }

export interface ResetStore {
  get(accountId: string): ResetPhase;
  subscribe(fn: () => void): () => void;
  run(accountId: string, expectedVisitId: string): Promise<void>;
  dismiss(accountId: string): void;
}

/** O estado fica por conta: um reset em andamento na conta A não aparece nem bloqueia a conta B. */
export function createResetStore(deps: { api: () => ResetApi | undefined; now: () => number }): ResetStore {
  const IDLE: ResetPhase = { kind: 'idle' };
  const phases = new Map<string, ResetPhase>();
  const subs = new Set<() => void>();
  const set = (id: string, p: ResetPhase) => { phases.set(id, p); subs.forEach((f) => f()); };
  return {
    get: (id) => phases.get(id) ?? IDLE,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    dismiss(id) { if (phases.get(id)?.kind !== 'pending') set(id, IDLE); },
    async run(accountId, expectedVisitId) {
      if (phases.get(accountId)?.kind === 'pending') return;
      const api = deps.api();
      if (!api) { set(accountId, { kind: 'error', expectedVisitId, error: 'unsupported', at: deps.now() }); return; }
      set(accountId, { kind: 'pending', expectedVisitId, startedAt: deps.now() });
      try {
        const r = await api(accountId, expectedVisitId);
        set(accountId, r.ok
          ? { kind: 'done', expectedVisitId, newVisitId: r.visitId, at: deps.now() }
          : { kind: 'error', expectedVisitId, error: r.error, at: deps.now() });
      } catch {
        set(accountId, { kind: 'error', expectedVisitId, error: 'ipc', at: deps.now() });
      }
    },
  };
}

export type ResetView =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'done'; at: number }
  | { kind: 'error'; text: string; at: number };

/** O que mostrar para a visita que está na tela: resultado velho de outra visita some. */
export function resetView(phase: ResetPhase, currentVisitId: string | null): ResetView {
  if (phase.kind === 'pending') return { kind: 'pending' };
  if (phase.kind === 'done') return currentVisitId === phase.newVisitId ? { kind: 'done', at: phase.at } : { kind: 'idle' };
  if (phase.kind === 'error') return currentVisitId === phase.expectedVisitId ? { kind: 'error', text: RESET_ERROR_LABEL[phase.error], at: phase.at } : { kind: 'idle' };
  return { kind: 'idle' };
}

// ── Equipe: reservas, upgrades e orçamento local ─────────────────────────────────────────────────
/** Extensões opcionais que F5 pode devolver nos cenários. Lidas sem importar o módulo do main. */
export interface UpgradeExtras { boost?: { kind?: string; durationMs?: number | null } | null; prerequisitesMet?: boolean | null }

export interface UpgradeText {
  id: string;
  bottleneck: string;
  source: UpgradeScenario['source'];
  requires: { itemId: number | null; qty: string; note: string | null }[];
  cost: ReturnType<typeof moneyEntries>;
  fit: BudgetFit;
  fitLabel: string;
  fitCurrencies: Currency[];
  gain: ReadingText;
  affects: string;
  payback: ReadingText;
  /** Duração do efeito (Loot Boost, Lure) quando o main informou. */
  duration: string | null;
  manual: boolean;
  prerequisites: string | null;
  gap: string | null;
}
const AFFECTS_LABEL: Record<UpgradeScenario['affects'], string> = { xp: 'XP/h', gold: 'Ouro/h', kills: 'Abates/h', drops: 'Drops/h', survival: 'Mortes/h', none: 'Sem indicador' };

export function upgradeText(u: UpgradeScenario, budget: Money): UpgradeText {
  const extras = u as UpgradeScenario & UpgradeExtras;
  const check = checkBudget(u.cost, budget);
  const duration = extras.boost && isNum(extras.boost.durationMs) ? fmtMinutes(extras.boost.durationMs) : null;
  return {
    id: u.id,
    bottleneck: BOTTLENECK_LABEL[u.bottleneck],
    source: u.source,
    requires: u.requires.map((r) => ({ itemId: r.itemId, qty: isNum(r.qty) ? fmtNumber(r.qty) : '—', note: r.note ?? null })),
    cost: moneyEntries(u.cost),
    fit: check.fit,
    fitLabel: BUDGET_FIT_LABEL[check.fit],
    fitCurrencies: check.currencies,
    gain: readingText(u.gain, { compact: true }),
    affects: AFFECTS_LABEL[u.affects],
    payback: readingText(u.paybackHours),
    duration,
    manual: u.manualInputs === true,
    prerequisites: extras.prerequisitesMet === true ? 'Pré-requisitos atendidos' : extras.prerequisitesMet === false ? 'Pré-requisito faltando' : null,
    gap: u.gap ? GAP_LABEL[u.gap] : null,
  };
}

export interface UpgradeGroupText { source: UpgradeScenario['source']; label: string; items: UpgradeText[] }

/** Gratuito, casa e Loja em blocos separados; dentro de cada um, o que cabe no orçamento vem primeiro. */
export function upgradeGroups(list: readonly UpgradeScenario[] | null | undefined, budget: Money): UpgradeGroupText[] {
  const items = (list ?? []).slice(0, FARM_LIMITS.maxUpgradeScenarios).map((u) => upgradeText(u, budget));
  const rank = (f: BudgetFit) => (f === 'fits' || f === 'free' ? 0 : f === 'over-budget' ? 1 : 2);
  return SOURCE_ORDER.map((source) => ({
    source, label: SOURCE_LABEL[source],
    items: items.filter((i) => i.source === source).sort((a, b) => rank(a.fit) - rank(b.fit)),
  })).filter((g) => g.items.length > 0);
}

/** Gargalo declarado pelos cenários: o primeiro com gargalo conhecido. Sem nenhum, não se afirma. */
export function observedBottleneck(list: readonly UpgradeScenario[] | null | undefined): string | null {
  const hit = (list ?? []).find((u) => u.bottleneck !== 'unknown');
  return hit ? BOTTLENECK_LABEL[hit.bottleneck] : null;
}

// ── Reservas (XP Share) ──────────────────────────────────────────────────────────────────────────
export interface ReserveText {
  /** 5% do XP do ativo por abate elegível é estimativa do anúncio de 08/12: sempre rotulada. */
  activeXpPerKill: ReadingText;
  rows: { pokemonId: number | null; speciesId: number | null; estimate: ReadingText; measured: ReadingText }[];
  slots: number;
  gap: string | null;
}

export function reserveText(r: ReserveView | null | undefined): ReserveText | null {
  if (!r) return null;
  return {
    activeXpPerKill: readingText(r.activeXpPerKill, { compact: true }),
    rows: r.entries.slice(0, FARM_LIMITS.maxReserves).map((e) => ({
      pokemonId: e.pokemonId, speciesId: e.speciesId, estimate: readingText(e.estimatePerKill, { compact: true }), measured: readingText(e.measuredTotal, { compact: true }),
    })),
    slots: FARM_LIMITS.maxReserves,
    gap: r.gap ? GAP_LABEL[r.gap] : null,
  };
}

export const PAIRED_TEST_NOTE = 'Sem decomposição de tempos: compare 30 min com e 30 min sem o upgrade, mesma rota, degrau e boosts.';

export type BudgetInput = Partial<Record<Currency, string>>;
/** Campo vazio = moeda sem orçamento declarado; "0" = orçamento zero (são casos diferentes). Inválido é ignorado. */
export function parseBudget(input: BudgetInput): { budget: Money; invalid: Currency[] } {
  const budget: Money = {};
  const invalid: Currency[] = [];
  for (const c of CURRENCIES) {
    const raw = input[c]?.trim();
    if (raw === undefined || raw === '') continue;
    if (!/^\d{1,12}$/.test(raw)) { invalid.push(c); continue; }
    budget[c] = Number(raw);
  }
  return { budget, invalid };
}

const BUDGET_KEY = (id: string) => `pokeauto:farm-budget:v1:${id}`;
export function loadBudgetInput(accountId: string, storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): BudgetInput {
  try {
    const raw = storage?.getItem(BUDGET_KEY(accountId));
    if (!raw) return {};
    const o = JSON.parse(raw) as Record<string, unknown>;
    const out: BudgetInput = {};
    for (const c of CURRENCIES) if (typeof o[c] === 'string') out[c] = o[c] as string;
    return out;
  } catch { return {}; }
}
export function saveBudgetInput(accountId: string, input: BudgetInput, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  try { storage?.setItem(BUDGET_KEY(accountId), JSON.stringify(input)); } catch { /* cota cheia ou sem storage: o orçamento fica só na tela */ }
}
function safeStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}

// ── Início: contas por meta, totais por unidade e por moeda ──────────────────────────────────────
export interface HomeTotal {
  key: string;
  label: string;
  unit: string;
  /** Soma das leituras de contas distintas na mesma unidade (taxas simultâneas). Nunca mistura unidades. */
  total: ReadingText;
  /** Quantas contas do grupo entraram na soma. */
  counted: number;
  of: number;
  /** Alguma parcela é estimativa ou parcial. */
  estimated: boolean;
}

export interface HomeGroup {
  objective: FarmObjective;
  label: string;
  accountIds: string[];
  /** Nenhuma conta do grupo traz o contrato novo. */
  legacy: boolean;
  totals: HomeTotal[];
  currencies: { currency: Currency; label: string; totals: HomeTotal[] }[];
}

function sumReadings(key: string, label: string, unit: ReadingUnit, readings: (Reading | null | undefined)[], of: number): HomeTotal {
  const usable = readings.filter((r): r is Reading => !!r && isNum(r.value) && r.status !== 'unavailable');
  const value = usable.reduce((s, r) => s + (r.value as number), 0);
  const estimated = usable.some((r) => r.status !== 'measured');
  const total: Reading = usable.length === 0
    ? { value: null, unit, source: 'none', status: 'unavailable', gap: 'not-observed' }
    : { value, unit, source: 'derived', status: estimated ? 'estimated' : 'measured' };
  return { key, label, unit: UNIT_LABEL[unit], total: readingText(total, { compact: true }), counted: usable.length, of, estimated };
}

/**
 * Agrupa pelo objetivo do plano de RMT quando ativo, ou pela meta configurada. Cada total soma só a mesma unidade;
 * o mesmo item de drop conta uma vez por conta; ouro, Gemas e Diamantes ficam em linhas separadas.
 */
export function homeGroups(accounts: readonly Pick<AccountView, 'id' | 'autopilot' | 'farm' | 'strategicGoal'>[]): HomeGroup[] {
  const groups = new Map<FarmObjective, Pick<AccountView, 'id' | 'autopilot' | 'farm' | 'strategicGoal'>[]>();
  for (const a of accounts) {
    const o = a.strategicGoal?.objective ?? objectiveOf(a.autopilot);
    groups.set(o, [...(groups.get(o) ?? []), a]);
  }
  return OBJECTIVE_ORDER.filter((o) => groups.has(o)).map((objective) => {
    const members = groups.get(objective) ?? [];
    const withFarm = members.filter((m) => m.farm && !m.farm.stale && m.farm.current);
    const cur = (pick: (c: FarmCurrent) => Reading) => withFarm.map((m) => pick((m.farm as FarmView).current as FarmCurrent));
    const of = members.length;
    const totals: HomeTotal[] = [];
    if (objective === 'xp') totals.push(sumReadings('netXp', 'XP líquido', 'xp/h', cur((c) => c.netXpPerHour), of));
    if (objective === 'gold') totals.push(sumReadings('netGold', 'Ouro líquido', 'gold/h', cur((c) => c.netGoldPerHour), of));
    if (objective === 'shiny') totals.push(sumReadings('kills', 'Encontros', 'kills/h', members.map((m) => m.farm?.shiny?.eligibleKillsPerHour), of));
    if (objective === 'drops') {
      const perItem = new Map<number, Reading[]>();
      for (const m of members) {
        const seen = new Set<number>();
        for (const p of m.farm?.projections ?? []) {
          if (seen.has(p.itemId)) continue;
          seen.add(p.itemId);
          perItem.set(p.itemId, [...(perItem.get(p.itemId) ?? []), p.expected]);
        }
      }
      for (const [itemId, rs] of perItem) totals.push(sumReadings(`item-${itemId}`, `Item #${itemId}`, 'units/h', rs, of));
    }
    // Vendas por moeda, cada uma na sua linha; só contas com leitura viva.
    const currencies = CURRENCIES.map((currency) => {
      const readings: Reading[] = withFarm.flatMap((m) => {
        const v = (m.farm as FarmView).current?.sales[currency];
        return v === undefined ? [] : [isNum(v) ? { value: v, unit: 'count' as const, source: 'event' as const, status: 'measured' as const } : { value: null, unit: 'count' as const, source: 'none' as const, status: 'unavailable' as const, gap: 'not-observed' as const }];
      });
      return { currency, label: CURRENCY_LABEL[currency], totals: readings.length ? [sumReadings(`sales-${currency}`, 'Vendas', 'count', readings, of)] : [] };
    }).filter((c) => c.totals.length > 0);
    return {
      objective, label: OBJECTIVE_INFO[objective].label, accountIds: members.map((m) => m.id),
      legacy: members.every((m) => !m.farm), totals, currencies,
    };
  });
}
