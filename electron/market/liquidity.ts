import { median, type Currency } from './planner';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const unit = (s: ConfirmedSale) => s.totalPrice / s.qty;
// One radar per currency: a Gemas sale never enters the Coins radar (and vice versa). Gold stays the default.
const validIn = (s: ConfirmedSale, currency: Currency) => s.currency === currency && Number.isSafeInteger(s.qty) && s.qty > 0 &&
  Number.isFinite(s.totalPrice) && s.totalPrice > 0 && Number.isFinite(s.ts);

export interface ConfirmedSale {
  id?: string | number;
  itemId: string | number;
  itemName: string;
  qty: number;
  totalPrice: number;
  currency: Currency;
  ts: number; // Unix milliseconds
}

// Runtime filters salesOf() down to scoring targets. Keep their warm-up references
// local to this process without adding enumerable fields to sale records.
interface History {
  from: number;
  through: number;
  rows: readonly ConfirmedSale[];
}
const historyOf = new WeakMap<ConfirmedSale, History>();

export class LiquidityRadar {
  /** Currency this radar accepts; the legacy default keeps every existing caller in Coins. */
  constructor(readonly currency: Currency = 'gold') {}

  private history = new Map<string, History>();
  private pending = new Map<string, number>();
  private sales = new Map<string, Map<string, ConfirmedSale>>();
  private ordered = new Map<string, ConfirmedSale[]>();
  private lastSweep = -Infinity;
  private lastAlert = new Map<string, { ts: number; deviation: number }>();

  private expire(item: string, now: number) {
    const bucket = this.sales.get(item);
    if (!bucket) return;
    const size = bucket.size;
    for (const [key, sale] of bucket) {
      if (sale.ts <= now - 2 * WEEK || sale.ts > now) bucket.delete(key);
    }
    if (bucket.size !== size) this.ordered.delete(item);
    if (!bucket.size) {
      this.sales.delete(item);
      this.history.delete(item);
      this.pending.delete(item);
      this.lastAlert.delete(item);
    }
  }

  private sweep(now: number) {
    if (now - this.lastSweep < HOUR) return;
    for (const item of this.sales.keys()) this.expire(item, now);
    this.lastSweep = now;
  }

  private observe(item: string, oldest: number, now: number) {
    if (oldest > now || !this.sales.has(item)) return;
    const history = this.history.get(item) ?? { from: oldest, through: now, rows: [] };
    if (now < history.through) return;
    // A page that no longer reaches the last observation may hide missing sales.
    history.from = oldest > history.through ? oldest : Math.min(history.from, oldest);
    history.through = now;
    this.history.set(item, history);
  }

  /** Import a snapshot. Anonymous identical rows retain the maximum multiplicity seen in one import. */
  ingest(rows: readonly ConfirmedSale[], observedAt?: number): number {
    if (observedAt !== undefined) this.sweep(observedAt);
    const oldest = new Map<string, number>();
    const occurrences = new Map<string, number>();
    let added = 0;
    for (const sale of rows) {
      if (!validIn(sale, this.currency) || (observedAt !== undefined && (sale.ts <= observedAt - 2 * WEEK || sale.ts > observedAt))) continue;
      const item = String(sale.itemId);
      oldest.set(item, Math.min(oldest.get(item) ?? Infinity, sale.ts));
      let key = 'id:' + sale.id;
      if (sale.id == null) {
        const fingerprint = JSON.stringify([item, sale.ts, sale.qty, sale.totalPrice]);
        const occurrence = (occurrences.get(fingerprint) ?? 0) + 1;
        occurrences.set(fingerprint, occurrence);
        key = fingerprint + ':' + occurrence;
      }
      const bucket = this.sales.get(item) ?? new Map<string, ConfirmedSale>();
      if (bucket.has(key)) continue;
      bucket.set(key, Object.freeze({ ...sale }));
      this.ordered.delete(item);
      this.sales.set(item, bucket);
      added++;
    }
    for (const [item, from] of oldest) {
      // The runtime supplies its clock on alert/report immediately after ingest.
      if (observedAt === undefined) this.pending.set(item, from);
      else this.observe(item, from, observedAt);
    }
    return added;
  }

  /** Interval the read pages cover for this item (read-only; pending imports are not resolved here). */
  coverageOf(itemId: ConfirmedSale['itemId']): { from: number; through: number } | null {
    const h = this.history.get(String(itemId));
    return h ? { from: h.from, through: h.through } : null;
  }

  /** Vendas guardadas do item (para o backtest). */
  salesOf(itemId: ConfirmedSale['itemId']): readonly ConfirmedSale[] {
    const item = String(itemId);
    const bucket = this.sales.get(item);
    if (!bucket) return [];
    let rows = this.ordered.get(item);
    if (!rows) {
      rows = [...bucket.values()].sort((a, b) => a.ts - b.ts);
      this.ordered.set(item, rows);
    }
    const history = this.history.get(item);
    if (history && history.rows !== rows) {
      history.rows = rows;
      for (const row of rows) historyOf.set(row, history);
    }
    return rows;
  }

  /** Both rolling windows end at now. Rate counts transactions per calendar duration, including quiet days. */
  report(itemId: ConfirmedSale['itemId'], now: number) {
    this.sweep(now);
    const item = String(itemId);
    this.expire(item, now);
    const pending = this.pending.get(item);
    if (pending !== undefined) {
      this.observe(item, pending, now);
      this.pending.delete(item);
    }
    const history = this.history.get(item);
    const coverageMs = history ? Math.max(0, Math.min(now, history.through) - Math.max(now - WEEK, history.from)) : 0;
    const complete = !!history && history.through <= now && now - history.through <= HOUR / 2 &&
      history.through - history.from >= WEEK;
    const week = this.salesOf(itemId).filter((s) => s.ts > now - WEEK && s.ts <= now);
    const recent = week.filter((s) => s.ts > now - DAY);
    const median7d = median(week.map(unit));
    const median24h = median(recent.map(unit));
    const salesPerDay = week.length / 7;
    const liquidity = salesPerDay >= 20 ? 'high' : salesPerDay >= 5 ? 'medium' : 'low';
    return {
      itemId, sales24h: recent.length, sales7d: week.length, salesPerDay, liquidity,
      // liquidity remains the lower-bound tier for the legacy runtime formatter.
      coverageMs, complete, salesPerDayLowerBound: salesPerDay,
      liquidityState: complete ? liquidity : 'warming',
      units7d: week.reduce((sum, s) => sum + s.qty, 0), median7d, median24h,
      changePct: median7d && median24h ? 100 * (median24h - median7d) / median7d : null,
      reliable: complete && week.length >= 10 && median24h !== null,
    };
  }

  /** Absolute deviation in percentage points. Repeat after six hours or five additional points. */
  alert(itemId: ConfirmedSale['itemId'], now: number, thresholdPct = 20) {
    const report = this.report(itemId, now);
    if (!report.reliable || report.changePct == null) return null;
    const deviation = Math.abs(report.changePct);
    if (deviation < thresholdPct || deviation === 0) return null;
    const key = String(itemId);
    const previous = this.lastAlert.get(key);
    if (previous && now < previous.ts + 6 * HOUR && deviation < previous.deviation + 5) return null;
    this.lastAlert.set(key, { ts: now, deviation });
    return report;
  }
}

// ---------------------------------------------------------------- vendas reais de item (Tabela de preços)
// `market.historicoGlobal` devolve as últimas vendas (30 por página, com ID sequencial, `qtd`, `bruto` = total,
// `moeda`, `em` em ms). O pedido com `tipo`/`moeda`/`busca` é o mesmo da tela (confirmado para pokémon no overlay);
// para item, a linha pode trazer o id do item ou só a descrição: casa por id e, sem id, pelo nome exato.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Obj : null);
const norm = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase().replace(/\s+/g, ' ') : '');

function rowItemId(l: Obj): number | null {
  const ficha = obj(l.ficha);
  const item = obj(l.item);
  for (const v of [l.itemId, item?.id, ficha?.itemId]) {
    const n = Number(v);
    if (v != null && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function rowMatchesName(l: Obj, name: string): boolean {
  const want = norm(name);
  if (!want) return false;
  const ficha = obj(l.ficha);
  for (const raw of [l.descricao, l.nome, ficha?.nome, ficha?.name]) {
    const s = norm(raw).replace(/^\d+\s*[x×]\s*/, '').replace(/\s*[x×]\s*\d+$/, '');
    if (s && s === want) return true;
  }
  return false;
}

/** Linhas de `{t:'market', aba:'historicoGlobal'}` que são vendas em ouro deste item. */
export function parseItemSales(msg: unknown, itemId: string | number, itemName: string): ConfirmedSale[] {
  const m = obj(msg);
  if (!m || m.t !== 'market' || m.aba !== 'historicoGlobal' || !Array.isArray(m.linhas)) return [];
  const id = Number(itemId);
  const out: ConfirmedSale[] = [];
  for (const raw of m.linhas) {
    const l = obj(raw);
    if (!l || (l.tipo !== undefined && l.tipo !== 'item')) continue;
    const rid = rowItemId(l);
    if (rid !== null ? rid !== id : !rowMatchesName(l, itemName)) continue;
    let ts = Number(l.em);
    if (Number.isFinite(ts) && ts > 1e9 && ts < 1e11) ts *= 1000; // segundos → ms
    const qty = Math.floor(Number(l.qtd) || 1);
    const total = Number(l.bruto);
    if (l.moeda !== 'gold' && l.moeda !== 'orb') continue;
    out.push({ id: l.id != null && Number.isFinite(Number(l.id)) ? Number(l.id) : undefined, itemId: String(itemId), itemName, qty, totalPrice: total, currency: l.moeda, ts });
  }
  return out;
}

/**
 * Backtest walk-forward do preço de item: para cada venda, o "previsto" é a mediana por unidade das vendas
 * dos 7 dias anteriores (mín. 3). Acerto = previsto a até 25% do preço real. Mesmo critério do
 * backtestPriceConfidence (evaluator.ts) para pokémon. Vendas simultâneas só entram na referência depois do grupo.
 */
export function backtestItemPrice(sales: readonly ConfirmedSale[], minRefs = 3) {
  const history = historyOf.get(sales[0]);
  const targets = new Set(sales);
  const currency: Currency = sales[0]?.currency ?? 'gold';
  const ordered = history?.rows ?? sales.filter((s) => validIn(s, currency)).sort((a, b) => a.ts - b.ts);
  const from = history?.from ?? ordered[0]?.ts;
  const through = history?.through ?? ordered.at(-1)?.ts ?? -Infinity;
  if (through - from < WEEK || sales.some((s) => String(s.itemId) !== String(sales[0].itemId) || s.currency !== currency)) {
    return { hits: 0, evaluated: 0, accuracyPct: null, reliable: false };
  }
  const prices: number[] = [];
  function position(price: number) {
    let lo = 0, hi = prices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (prices[mid] < price) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  let left = 0;
  let hits = 0;
  let evaluated = 0;
  for (let start = 0; start < ordered.length;) {
    const t = ordered[start].ts;
    while (left < start && ordered[left].ts <= t - WEEK) {
      prices.splice(position(unit(ordered[left++])), 1);
    }
    const n = prices.length;
    const covered = t - WEEK >= from && t > through - WEEK && t <= through;
    const mid = n >>> 1;
    const predicted = !n ? 0 : n % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
    let end = start;
    while (end < ordered.length && ordered[end].ts === t) {
      const sale = ordered[end++];
      if (covered && targets.has(sale) && n >= Math.max(1, minRefs)) {
        const price = unit(sale);
        evaluated++;
        if (Math.abs(predicted - price) <= price * 0.25) hits++;
      }
    }
    for (let i = start; i < end; i++) {
      const price = unit(ordered[i]);
      prices.splice(position(price), 0, price);
    }
    start = end;
  }
  return { hits, evaluated, accuracyPct: evaluated ? 100 * hits / evaluated : null, reliable: evaluated >= 10 };
}
