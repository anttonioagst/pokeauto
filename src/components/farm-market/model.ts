// F8a · modelo de exibição do Mercado do farm. Puro, sem React e sem a ponte do app.
//
// Regras deste arquivo:
//  - Só lê o DTO que o main já calculou (FarmView, MarketWorth.detail). Nunca recalcula preço, taxa, líquido ou odds.
//  - Moedas nunca se somam nem se convertem: tudo é agrupado por moeda.
//  - null = desconhecido, 0 = zero medido. O texto de cada um é diferente.
//  - Lote só existe se declarado: a quantidade escolhida na tela busca o lote igual, nunca escala outro.
import type {
  BossObservation, BossScenario, Currency, DropProjection, DropRule, FarmView, LotOption, Money, PriceEvidence, PriceFilters, Reading,
} from '../../../shared/farm';
import { CURRENCIES } from '../../../shared/farm';
import { type BudgetCheck, checkBudget, lotForQty } from '../../../shared/farm-scenarios';
import type { AccountView, MarketWorth } from '../../../shared/types';

export const CURRENCY_NAME: Record<Currency, string> = { gold: 'Coins', orb: 'Gemas', diamonds: 'Diamantes' };
/** Chave do ícone em lib/gameIcons (o jogo chama a gema de "orb" internamente). */
export const CURRENCY_ICON: Record<Currency, 'gold' | 'gem' | 'diamond'> = { gold: 'gold', orb: 'gem', diamonds: 'diamond' };
export const BOSS_TOKEN_ID = 70000;

const pt = (n: number, max = 2) => n.toLocaleString('pt-BR', { maximumFractionDigits: max });
const compact = (n: number) => new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

/** null/undefined = "—" (desconhecido); 0 = "0" (zero medido). */
export function amount(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return Math.abs(v) >= 100_000 ? compact(v) : pt(v, Math.abs(v) < 100 ? 2 : 0);
}

/** "há 12 min", "há 5 h", "há 3 d". null = "—". */
export function ageLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.floor(h / 24)} d`;
}

/** HH:MM do horário local de um retrato. */
export const clockLabel = (ts: number): string => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export function pctLabel(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`;
}

export function durLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

// ── Estado de uma evidência ──────────────────────────────────────────────────────────────────────
export type EvidenceTone = 'ok' | 'warn' | 'danger' | 'neutral';
export interface EvidenceState {
  kind: 'measured' | 'zero' | 'stale' | 'partial' | 'ask-only' | 'short' | 'none';
  label: string;
  tone: EvidenceTone;
}

/** Só anúncio: há oferta aberta, nenhuma venda confirmada. Nunca vira preço nem prazo de venda. */
export const isAskOnly = (p: PriceEvidence): boolean => p.sales.n === 0 && p.ask?.price != null;

export function evidenceState(p: PriceEvidence): EvidenceState {
  if (isAskOnly(p)) return { kind: 'ask-only', label: 'Só anúncio', tone: 'neutral' };
  if (p.status === 'unavailable') {
    if (p.gap === 'short-sample') return { kind: 'short', label: 'Poucas vendas', tone: 'warn' };
    return { kind: 'none', label: 'Sem preço', tone: 'neutral' };
  }
  if (p.gap === 'stale-price') return { kind: 'stale', label: 'Preço antigo', tone: 'warn' };
  if (p.status === 'partial') return { kind: 'partial', label: p.gap === 'ambiguous-interval' ? 'Semana incompleta' : 'Parcial', tone: 'warn' };
  if (p.median === 0) return { kind: 'zero', label: 'Zero medido', tone: 'warn' };
  return { kind: 'measured', label: 'Medido', tone: 'ok' };
}

/** Retenção: quanto da mediana sobra no líquido da unidade. Sem mediana positiva não há razão a mostrar. */
export function retainedPct(p: PriceEvidence): number | null {
  const m = p.median, n = p.net.unit;
  if (m === null || n === null || !(m > 0)) return null;
  return Math.round((n / m) * 1000) / 10;
}

/** Líquido do lote declarado (nunca de outra quantidade). */
export function lotNet(p: PriceEvidence): { qty: number; net: number } | null {
  const { lotQty, lot } = p.net;
  return lotQty !== null && lot !== null && lotQty >= 1 ? { qty: lotQty, net: lot } : null;
}

// ── Custos em moeda própria ──────────────────────────────────────────────────────────────────────
export type CostKey = keyof PriceEvidence['costs'];
export const COST_LABEL: Record<CostKey, string> = { listing: 'Anúncio', evolution: 'Evolução', mega: 'Mega' };
/**
 * Proposta de contrato (F4/F6): o custo de evolução/Mega pode ser em moeda diferente da venda. Hoje o DTO só garante "na própria
 * moeda". Se o main declarar `costCurrency`, o custo é mostrado na moeda dele, fora do líquido, nunca subtraído da outra.
 */
export type PriceEvidenceView = PriceEvidence & { costCurrency?: Partial<Record<CostKey, Currency>> };

export interface CostLine { key: CostKey; label: string; value: number | null; currency: Currency; foreign: boolean }
export function costLines(p: PriceEvidenceView): CostLine[] {
  return (Object.keys(COST_LABEL) as CostKey[]).map((key) => {
    const currency = p.costCurrency?.[key] ?? p.currency;
    return { key, label: COST_LABEL[key], value: p.costs[key], currency, foreign: currency !== p.currency };
  });
}

// ── Filtros ──────────────────────────────────────────────────────────────────────────────────────
export function filterChips(f: PriceFilters, speciesName?: (id: number) => string | undefined): string[] {
  const out: string[] = [];
  if (f.speciesId != null) out.push(speciesName?.(f.speciesId) ?? `Espécie ${f.speciesId}`);
  if (f.form) out.push(`Forma ${f.form}`);
  if (f.shiny != null) out.push(f.shiny ? 'Shiny' : 'Não shiny');
  if (f.potency != null) out.push(`Potência ${f.potency}`);
  if (f.tm != null) out.push(f.tm ? 'Com TM' : 'Sem TM');
  if (f.levelBand) out.push(`Nível ${f.levelBand.min}–${f.levelBand.max}`);
  if (f.gradeBand) out.push(`Nota ${f.gradeBand.min}–${f.gradeBand.max}`);
  return out;
}
const RELAXED_LABEL = { level: 'nível', grade: 'nota', form: 'forma', potency: 'potência' } as const;
export const relaxedLabels = (f: PriceFilters): string[] => (f.relaxed ?? []).map((r) => RELAXED_LABEL[r]);

// ── Agrupar por ativo e moeda ────────────────────────────────────────────────────────────────────
export interface PriceGroup {
  key: string;
  asset: PriceEvidence['asset'];
  /** Moedas em ordem fixa (Coins, Gemas, Diamantes). Cada moeda aparece uma vez. */
  byCurrency: PriceEvidenceView[];
  /** Quantas leituras repetidas do mesmo ativo+moeda foram descartadas. */
  duplicates: number;
}
const assetKey = (a: PriceEvidence['asset']) => `${a.kind}:${a.id}`;
const better = (a: PriceEvidence, b: PriceEvidence): PriceEvidence =>
  b.sales.n > a.sales.n || (b.sales.n === a.sales.n && (b.queriedAt ?? 0) > (a.queriedAt ?? 0)) ? b : a;

/** Um item agregado aparece uma vez por moeda: leituras repetidas do mesmo ativo+moeda ficam com a mais completa. */
export function groupPrices(prices: readonly PriceEvidence[]): PriceGroup[] {
  const groups = new Map<string, { asset: PriceEvidence['asset']; cur: Map<Currency, PriceEvidence>; duplicates: number }>();
  for (const p of prices) {
    const k = assetKey(p.asset);
    const g = groups.get(k) ?? { asset: p.asset, cur: new Map(), duplicates: 0 };
    const prev = g.cur.get(p.currency);
    if (prev) g.duplicates++;
    g.cur.set(p.currency, prev ? better(prev, p) : p);
    groups.set(k, g);
  }
  return [...groups].map(([key, g]) => ({
    key, asset: g.asset, duplicates: g.duplicates,
    byCurrency: CURRENCIES.filter((c) => g.cur.has(c)).map((c) => g.cur.get(c) as PriceEvidenceView),
  }));
}

// ── Nomes ────────────────────────────────────────────────────────────────────────────────────────
export interface NameBook { item(id: number): string; species(id: number): string | undefined }
/** Nomes que a própria conta já conhece (catálogo do Modo Leve, últimos drops e capturas). O DTO só traz IDs. */
export interface NameSources {
  marketItems?: { id: string; name: string }[];
  recentDrops?: { itemId: number; name: string }[];
  recentCaptures?: { speciesId: number; name: string }[];
}
export function nameBook(a: NameSources | undefined): NameBook {
  const items = new Map<number, string>();
  const species = new Map<number, string>();
  for (const i of a?.marketItems ?? []) { const id = Number(i.id); if (Number.isFinite(id)) items.set(id, i.name); }
  for (const d of a?.recentDrops ?? []) items.set(d.itemId, d.name);
  for (const c of a?.recentCaptures ?? []) species.set(c.speciesId, c.name);
  return {
    item: (id) => items.get(id) ?? (id === BOSS_TOKEN_ID ? 'Bronze Boss Token' : `Item ${id}`),
    species: (id) => species.get(id),
  };
}

export function assetName(a: PriceEvidence['asset'], book: NameBook): string {
  return a.kind === 'item' ? book.item(a.id) : (book.species(a.id) ?? `Pokémon ${a.id}`);
}

/** Todas as evidências de preço que a conta tem para um ativo: as do FarmView e a do próprio MarketWorth.detail. */
export function evidenceForAsset(farm: FarmView | undefined, detail: MarketWorth['detail'], asset: PriceEvidence['asset']): PriceEvidenceView[] {
  const list: PriceEvidence[] = [...(farm?.prices ?? [])].filter((p) => assetKey(p.asset) === assetKey(asset));
  if (detail && assetKey(detail.asset) === assetKey(asset)) list.push(detail);
  return groupPrices(list)[0]?.byCurrency ?? [];
}

// ── Disponibilidade do bloco ─────────────────────────────────────────────────────────────────────
export type PanelState =
  | { kind: 'no-farm' }              // runtime sem o contrato (conta antiga)
  | { kind: 'unavailable' }
  | { kind: 'warming' }
  | { kind: 'ok'; partial: boolean; stale: boolean; asOf: number | null };

export function panelState(farm: FarmView | undefined): PanelState {
  if (!farm) return { kind: 'no-farm' };
  if (farm.availability === 'unavailable' || farm.availability === 'legacy') return farm.prices.length || farm.projections.length || farm.boss.length ? { kind: 'ok', partial: true, stale: !!farm.stale, asOf: farm.asOf } : { kind: 'unavailable' };
  if (farm.availability === 'warming' && !farm.prices.length && !farm.projections.length && !farm.boss.length) return { kind: 'warming' };
  return { kind: 'ok', partial: farm.availability !== 'ready', stale: !!farm.stale, asOf: farm.asOf };
}

// ── Projeções ────────────────────────────────────────────────────────────────────────────────────
export interface ProjectionBasis {
  /** Operandos exibidos: abates/h, chance, quantidade. Mostrados como base; o resultado é o do DTO. */
  kills: number | null;
  chance: number | null;
  chanceKind: DropRule['chanceKind'] | null;
  qty: number | null;
  applied: string[];
  notApplied: string[];
  verifiable: boolean;
  why: string | null;
}
const MOD_LABEL: Record<string, string> = { tier: 'degrau', loot: 'Loot', lure: 'Lure', aoe: 'AoE', bike: 'bike', event: 'evento', seasonal: 'dia sazonal' };

export function projectionBasis(p: DropProjection): ProjectionBasis {
  const r = p.rule;
  const kills = p.killsPerHour.value;
  const applied: string[] = [], notApplied: string[] = [];
  for (const m of r?.modifiers ?? []) {
    const label = `${MOD_LABEL[m.id] ?? m.id}${m.multiplier != null ? ` ×${pt(m.multiplier)}` : ''}`;
    if (m.alreadyIncluded === true) notApplied.push(`${label} (já na chance)`);
    else if (!m.proven || m.multiplier === null) notApplied.push(`${label} (sem prova)`);
    else applied.push(label);
  }
  const verifiable = !!r && r.chance !== null && r.chanceKind !== 'unknown' && kills !== null;
  const why = !r ? 'Sem regra de drop no catálogo' : r.chance === null || r.chanceKind === 'unknown' ? 'Sem odds: o multiplicador não vira probabilidade' : kills === null ? 'Abates por hora indisponíveis' : null;
  return { kills, chance: r?.chance ?? null, chanceKind: r?.chanceKind ?? null, qty: r?.quantityPerSuccess ?? null, applied, notApplied, verifiable, why };
}

export function readingText(r: Reading | undefined, unitSuffix = ''): string {
  if (!r || r.value === null) return '—';
  return `${amount(r.value)}${unitSuffix}`;
}

// ── Boss ─────────────────────────────────────────────────────────────────────────────────────────
export type BudgetInput = Money;

export interface BossView {
  qtyOptions: number[];
  qty: number | null;
  stock: 'none' | 'unknown' | 'some';
  lot: LotOption | null;
  noLotForQty: boolean;
  fit: BudgetCheck | null;
  forgone: Money | null;
  differentialShown: boolean;
  odds: BossScenario['odds'];
  rotation: BossScenario['rotation'];
  observed: BossObservation[];
}

export function bossView(s: BossScenario, ui: { qty: number | null; budget: BudgetInput }): BossView {
  const qtyOptions = [...new Set(s.sellOptions.map((o) => o.qty))].sort((a, b) => a - b);
  const qty = ui.qty ?? (s.quantity !== null && qtyOptions.includes(s.quantity) ? s.quantity : (qtyOptions[0] ?? null));
  const lot = qty === null ? null : lotForQty(s.sellOptions, qty);
  return {
    qtyOptions, qty,
    stock: s.quantity === null ? 'unknown' : s.quantity === 0 ? 'none' : 'some',
    lot, noLotForQty: qty !== null && !lot,
    fit: lot ? checkBudget(lot.cost, ui.budget) : null,
    // A venda sacrificada é o líquido do lote declarado para a quantidade escolhida. Nada é extrapolado entre lotes.
    forgone: lot ? lot.net : null,
    // O diferencial veio calculado para s.quantity: só vale para essa quantidade e só com odds conhecidas.
    differentialShown: s.odds === 'known' && qty !== null && qty === s.quantity,
    odds: s.odds, rotation: s.rotation, observed: s.observed,
  };
}

/** Texto do orçamento por moeda: o que decidiu o resultado, sem somar moedas. */
export function fitText(fit: BudgetCheck): { text: string; tone: EvidenceTone } {
  const cur = fit.currencies.map((c) => CURRENCY_NAME[c]).join(', ');
  switch (fit.fit) {
    case 'fits': return { text: 'Cabe no orçamento', tone: 'ok' };
    case 'free': return { text: 'Sem custo declarado', tone: 'neutral' };
    case 'over-budget': return { text: `Acima do orçamento em ${cur}`, tone: 'warn' };
    case 'budget-zero': return { text: `Orçamento zero em ${cur}`, tone: 'warn' };
    case 'mixed-currency': return { text: `Sem orçamento declarado em ${cur}`, tone: 'neutral' };
    case 'unknown-cost': return { text: `Custo desconhecido em ${cur}`, tone: 'warn' };
  }
}

export const hasMoney = (m: Money | null | undefined): boolean => !!m && CURRENCIES.some((c) => m[c] != null);

/** Fontes de nome de uma conta: catálogo do mercado (em automation) mais últimos drops e capturas. */
export const nameSourcesOf = (a: Pick<AccountView, 'automation' | 'recentDrops' | 'recentCaptures'>): NameSources => ({
  marketItems: a.automation?.marketItems, recentDrops: a.recentDrops, recentCaptures: a.recentCaptures,
});
