import type { Currency, MarketQueryKey } from '../../shared/farm';

/**
 * Whether market.historicoGlobal for items works on this server. A silent timeout is not a refusal:
 * it only pauses the probe for a growing wait (30 min, 1 h, 2 h... up to 6 h); the state lives across
 * reconnects, so the next connection probes once that wait is over. An explicit refusal pauses
 * for a day. Either way, at most one probe per wait: never more queries than before.
 */
export const HISTORY_TIMEOUT_BASE_MS = 30 * 60_000;
export const HISTORY_TIMEOUT_MAX_MS = 6 * 3_600_000;
export const HISTORY_REFUSED_MS = 24 * 3_600_000;

export type HistorySupport = 'unknown' | 'yes' | 'no';

export class MarketHistoryProbe {
  private support: HistorySupport = 'unknown';
  private retryAt = 0;
  private timeouts = 0;

  get state(): HistorySupport { return this.support; }

  /** Probes allowed this round: 1 while unknown, unlimited when supported, 0 while paused. */
  probes(now: number): number {
    if (this.support === 'no' && now >= this.retryAt) this.support = 'unknown';
    return this.support === 'unknown' ? 1 : this.support === 'yes' ? Infinity : 0;
  }

  supported(): void {
    this.support = 'yes';
    this.timeouts = 0;
  }

  /** No reply in time. Returns true when this paused the probe (first time in this state). */
  timedOut(now: number): boolean {
    if (this.support !== 'unknown') return false;
    this.timeouts++;
    this.support = 'no';
    this.retryAt = now + Math.min(HISTORY_TIMEOUT_MAX_MS, HISTORY_TIMEOUT_BASE_MS * 2 ** (this.timeouts - 1));
    return true;
  }

  /** The server refused the query explicitly. Returns false when it already works (a stray refusal). */
  refused(now: number): boolean {
    if (this.support === 'yes') return false;
    this.support = 'no';
    this.retryAt = now + HISTORY_REFUSED_MS;
    return true;
  }
}

// ---------------------------------------------------------------- F4 · suporte e cache por tipo e moeda
// The legacy probe above stays the item/Coins probe the runtime already owns. These helpers only keep state:
// they never send a query. F6 decides when to ask, owns `seq`, and hands each reply here with its full key.

export type HistoryKind = 'item' | 'pokemon';
const supportKey = (kind: HistoryKind, currency: Currency) => `${kind}:${currency}`;

/** One probe per (kind, currency): a Gemas timeout never pauses the Coins history, nor the reverse. */
export class MarketHistorySupport {
  private probes = new Map<string, MarketHistoryProbe>();

  /** `itemGold` lets the runtime keep its existing probe as the item/Coins one. */
  constructor(itemGold?: MarketHistoryProbe) {
    if (itemGold) this.probes.set(supportKey('item', 'gold'), itemGold);
  }

  /** Diamonds have no market history: null, never a probe. */
  probe(kind: HistoryKind, currency: Currency): MarketHistoryProbe | null {
    if (currency === 'diamonds') return null;
    const k = supportKey(kind, currency);
    let p = this.probes.get(k);
    if (!p) { p = new MarketHistoryProbe(); this.probes.set(k, p); }
    return p;
  }

  state(kind: HistoryKind, currency: Currency): HistorySupport {
    return currency === 'diamonds' ? 'no' : this.probes.get(supportKey(kind, currency))?.state ?? 'unknown';
  }

  /** Shape of VerifiedMarketRules.support: only an observed reply counts as support. */
  support(): { orbHistory: boolean; itemHistory: boolean } {
    return { orbHistory: this.state('item', 'orb') === 'yes' || this.state('pokemon', 'orb') === 'yes', itemHistory: this.state('item', 'gold') === 'yes' };
  }
}

/** Cached replies kept per account. Oldest entries leave first. */
export const MARKET_REPLY_CACHE_MAX = 128;
/** Pending questions are forgotten after this (a late reply is then ignored, never attributed). */
export const MARKET_REPLY_WAIT_MS = 30_000;

const replyKey = (k: Pick<MarketQueryKey, 'type' | 'itemId' | 'currency'>) => `${k.type}:${k.itemId ?? '-'}:${k.currency}`;
const pendingKey = (k: MarketQueryKey) => `${k.accountId}|${k.generation}|${k.seq}`;

/**
 * Correlates read-only replies by account + generation + seq + type + item + currency, and remembers when each
 * (type, item, currency) was last answered. A reply whose key differs in any field (another currency, an old socket
 * generation, another account) is refused. Bounded; no prices are stored here.
 */
export class MarketReplyCache {
  private pending = new Map<string, { key: MarketQueryKey; at: number }>();
  private answered = new Map<string, number>();

  constructor(private readonly accountId: string, private readonly max = MARKET_REPLY_CACHE_MAX) {}

  expect(key: MarketQueryKey, at: number): boolean {
    if (key.accountId !== this.accountId || key.currency === 'diamonds') return false;
    this.pending.set(pendingKey(key), { key: { ...key }, at });
    while (this.pending.size > this.max) this.pending.delete(this.pending.keys().next().value!);
    return true;
  }

  /** True only for the exact question asked, within the wait. Consumes the pending entry. */
  accept(key: MarketQueryKey, at: number): boolean {
    const pk = pendingKey(key);
    const p = this.pending.get(pk);
    if (!p) return false;
    if (at - p.at > MARKET_REPLY_WAIT_MS) { this.pending.delete(pk); return false; }
    const k = p.key;
    if (k.type !== key.type || k.itemId !== key.itemId || k.currency !== key.currency) return false;
    this.pending.delete(pk);
    const rk = replyKey(k);
    this.answered.delete(rk);
    this.answered.set(rk, at);
    while (this.answered.size > this.max) this.answered.delete(this.answered.keys().next().value!);
    return true;
  }

  /** Socket replaced: every question of the old generation is dropped. */
  dropGeneration(generation: number): void {
    for (const [k, p] of this.pending) if (p.key.generation !== generation) this.pending.delete(k);
  }

  answeredAt(type: MarketQueryKey['type'], itemId: number | null, currency: Currency): number | null {
    return this.answered.get(replyKey({ type, itemId, currency })) ?? null;
  }

  /** TTL of the QUERY (when it was answered), not the age of the sales inside it. */
  fresh(type: MarketQueryKey['type'], itemId: number | null, currency: Currency, now: number, ttlMs: number): boolean {
    const at = this.answeredAt(type, itemId, currency);
    return at !== null && at <= now && now - at <= ttlMs;
  }

  get size(): { pending: number; answered: number } { return { pending: this.pending.size, answered: this.answered.size }; }
}
