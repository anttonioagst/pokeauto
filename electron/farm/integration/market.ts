// F6 · Market reads for the farm view: one price book over what the runtime already read, and reply correlation.
//
// Nothing here sends a query. The runtime keeps its budgets (five messages per round, TTL, gate, refusal and backoff)
// and asks only what it asked before; this module only (a) correlates each read-only reply by account + generation +
// seq + type + item + currency, so an old-socket or foreign reply is refused instead of attributed, and (b) exposes
// the answers as F4's PriceBook. Gold listing (market.criar) handling never sees these replies.
import type { Currency, MarketQueryKey, VerifiedMarketRules } from '../../../shared/farm';
import type { PriceBook } from '../../market/farm-price';
import type { CurrencyRadars } from '../../market/farm-radar';
import { resolveMarketRules } from '../../market/farm-rules';
import { MarketHistorySupport, MarketReplyCache, type MarketHistoryProbe } from '../../session/market-history';
import type { SaleDetail } from '../../market/evaluator';

type QueryType = MarketQueryKey['type'];

export type ReplyVerdict = { kind: 'accepted'; key: MarketQueryKey } | { kind: 'refused' } | { kind: 'unknown' };

/** Bounded seq → key index on top of F4's MarketReplyCache (which owns the pending/answered state). */
export class FarmMarketQueries {
  readonly cache: MarketReplyCache;
  readonly support: MarketHistorySupport;
  private bySeq = new Map<number, MarketQueryKey>();

  constructor(private readonly accountId: string, itemGoldProbe?: MarketHistoryProbe) {
    this.cache = new MarketReplyCache(accountId);
    this.support = new MarketHistorySupport(itemGoldProbe);
  }

  /** Register a question that was actually sent. Diamonds and foreign accounts are refused by the cache. */
  expect(q: { generation: number; seq: number; type: QueryType; itemId: number | null; currency: Currency }, at: number): boolean {
    const key: MarketQueryKey = { accountId: this.accountId, ...q };
    if (!this.cache.expect(key, at)) return false;
    this.bySeq.set(q.seq, key);
    while (this.bySeq.size > 128) this.bySeq.delete(this.bySeq.keys().next().value!);
    return true;
  }

  /**
   * A historicoGlobal reply. `unknown` = not a question of this module (legacy path decides); `refused` = it was ours
   * but from another socket generation or past the wait: drop it, never attribute it.
   */
  take(seq: number, generation: number, at: number): ReplyVerdict {
    const key = this.bySeq.get(seq);
    if (!key) return { kind: 'unknown' };
    this.bySeq.delete(seq);
    if (key.generation !== generation || !this.cache.accept(key, at)) return { kind: 'refused' };
    if (key.type !== 'average') this.support.probe(key.type, key.currency)?.supported();
    return { kind: 'accepted', key };
  }

  /** Socket replaced: questions of older generations are forgotten. */
  dropGeneration(generation: number): void {
    this.cache.dropGeneration(generation);
    for (const [seq, k] of this.bySeq) if (k.generation !== generation) this.bySeq.delete(seq);
  }

  /** Item history in Gems is only priced when the server answered such a question; never assumed. */
  currencies(): Currency[] {
    return this.support.state('item', 'orb') === 'yes' ? ['gold', 'orb'] : ['gold'];
  }

  rules(catalogMercado: unknown): VerifiedMarketRules {
    return resolveMarketRules(catalogMercado, this.support.support());
  }
}

export interface RuntimePriceSources {
  radars: CurrencyRadars;
  pokemon?: { sales(sp: number, currency: Currency): readonly SaleDetail[]; observedAt(sp: number, currency: Currency): number | undefined };
  answeredAt?(type: QueryType, itemId: number | null, currency: Currency): number | null;
}

/** F4 PriceBook over the runtime's radars and Pokémon book. Read-only; nothing is copied or mutated. */
export function runtimePriceBook(src: RuntimePriceSources): PriceBook {
  return {
    item: (itemId, currency) => {
      const radar = src.radars.radar(currency);
      if (!radar) return null;
      const rows = radar.salesOf(itemId);
      const cov = radar.coverageOf(itemId);
      if (!rows.length && !cov) return null;
      return { rows, from: cov?.from ?? null, through: cov?.through ?? null, queriedAt: src.answeredAt?.('item', itemId, currency) ?? cov?.through ?? null };
    },
    pokemon: src.pokemon ? (sp, currency) => {
      const at = src.pokemon!.observedAt(sp, currency);
      return at === undefined ? null : { rows: src.pokemon!.sales(sp, currency), queriedAt: at };
    } : undefined,
  };
}
