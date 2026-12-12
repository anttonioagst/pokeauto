// F4 · Radar de liquidez por item E moeda. Um LiquidityRadar por moeda: Gemas nunca contaminam Coins.
// O radar de Coins do runtime pode ser reaproveitado (mesma instância), então a API anterior segue intacta.
import type { Currency, GapCode, RadarReadInput } from '../../shared/farm';
import { type ConfirmedSale, LiquidityRadar, backtestItemPrice } from './liquidity';

export type RadarCurrency = 'gold' | 'orb';
const RADAR_CURRENCIES: readonly RadarCurrency[] = ['gold', 'orb'];

export interface RadarReading {
  itemId: number;
  currency: Currency;
  status: 'ready' | 'warming' | 'empty' | 'unsupported';
  report: ReturnType<LiquidityRadar['report']> | null;
  backtest: ReturnType<typeof backtestItemPrice> | null;
  gap?: GapCode;
}

export class CurrencyRadars {
  private radars = new Map<RadarCurrency, LiquidityRadar>();

  /** `gold` aceita o radar já existente do runtime (mesma memória, mesmo comportamento). */
  constructor(gold?: LiquidityRadar) {
    if (gold && gold.currency !== 'gold') throw new Error('gold radar must accept gold');
    this.radars.set('gold', gold ?? new LiquidityRadar('gold'));
    this.radars.set('orb', new LiquidityRadar('orb'));
  }

  radar(currency: Currency): LiquidityRadar | null {
    return currency === 'gold' || currency === 'orb' ? this.radars.get(currency)! : null;
  }

  /** Encaminha cada venda ao radar da sua moeda. Moeda sem radar (Diamantes) é descartada. */
  ingest(rows: readonly ConfirmedSale[], observedAt?: number): Record<RadarCurrency, number> {
    const out = { gold: 0, orb: 0 } as Record<RadarCurrency, number>;
    for (const c of RADAR_CURRENCIES) {
      const mine = rows.filter((r) => r.currency === c);
      if (mine.length) out[c] = this.radars.get(c)!.ingest(mine, observedAt);
    }
    return out;
  }

  /** Leitura por item e moeda. Sem dados: 'empty'; moeda sem radar: 'unsupported'. Só leitura (expira o vencido, como report). */
  read(input: RadarReadInput, now: number): RadarReading {
    const radar = this.radar(input.currency);
    if (!radar) return { itemId: input.itemId, currency: input.currency, status: 'unsupported', report: null, backtest: null, gap: 'unsupported-query' };
    const report = radar.report(input.itemId, now);
    const week = radar.salesOf(input.itemId).filter((s) => s.ts > now - 7 * 86_400_000 && s.ts <= now);
    if (!week.length && report.coverageMs === 0) return { itemId: input.itemId, currency: input.currency, status: 'empty', report, backtest: null, gap: 'no-price' };
    const backtest = week.length ? backtestItemPrice(week) : null;
    return {
      itemId: input.itemId, currency: input.currency, status: report.complete ? 'ready' : 'warming', report, backtest,
      ...(report.complete ? {} : { gap: 'ambiguous-interval' as GapCode }),
    };
  }
}
