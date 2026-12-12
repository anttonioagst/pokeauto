// Ajudas dos testes de F5. Tudo fictício e offline.
import type { NetForLot, PriceEvidence } from '../shared/farm';
import { FX_ITEM, HOUR, T0, makePrices } from './farm-f1-fixtures';

/**
 * Substituto de F4 só para teste: taxa uma vez por lote, em inteiros. Coins com floor, item em Gemas com ceil.
 * Diamantes sem regra (null). Registra cada chamada para provar que só lotes declarados são taxados.
 */
export function makeFakeNetForLot() {
  const calls: { currency: string; unitPrice: number; qty: number }[] = [];
  const fn: NetForLot = ({ currency, unitPrice, qty, rules }) => {
    calls.push({ currency, unitPrice, qty });
    const gross = unitPrice * qty;
    if (currency === 'gold') {
      if (rules.gold.feePct === null) return null;
      return gross - Math.floor((gross * rules.gold.feePct) / 100);
    }
    if (currency === 'orb') {
      if (rules.orb.itemFeePct === null) return null;
      return gross - Math.ceil((gross * rules.orb.itemFeePct) / 100);
    }
    return null;
  };
  return { fn, calls };
}

/** Preço de item sólido (n ≥ 3, qualidade média, recente) em uma moeda. */
export function itemPrice(itemId: number, currency: PriceEvidence['currency'], median: number, over: Partial<PriceEvidence> = {}): PriceEvidence {
  const base = makePrices()[0];
  return {
    ...base, asset: { kind: 'item', id: itemId }, currency, median, quartiles: { q1: median, median, q3: median },
    sales: { n: 6, windowDays: 7, coverage: 0.8, lastSaleAt: T0 - HOUR, lastPrice: median }, ageMs: HOUR,
    uncertainty: { low: median, high: median, quality: 'medium' }, status: 'measured', ...over,
  };
}

export const TOKEN = FX_ITEM.bossToken;

export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}
