import type { MarketItemReply } from './planner';

/** Total of the cheapest available units. Ignore own or unidentified listings. */
export function goldLotQuote(reply: MarketItemReply, quantity: number, ownNick?: string): number | null {
  if (reply.currency !== 'gold' || !ownNick || !Number.isSafeInteger(quantity) || quantity < 1) return null;
  const me = ownNick.trim().toLowerCase();
  const seen = new Set<number>();
  let remaining = quantity;
  let total = 0;
  for (const ask of [...reply.asks].sort((a, b) => a.unitPrice - b.unitPrice)) {
    if (ask.id === null || seen.has(ask.id) || !ask.seller.trim() || ask.seller.trim().toLowerCase() === me) continue;
    if (!Number.isSafeInteger(ask.unitPrice) || ask.unitPrice <= 0 || !Number.isSafeInteger(ask.qty) || ask.qty <= 0) continue;
    seen.add(ask.id);
    const count = Math.min(remaining, ask.qty);
    total += count * ask.unitPrice;
    remaining -= count;
    if (!remaining) return Number.isSafeInteger(total) ? total : null;
  }
  return null;
}
