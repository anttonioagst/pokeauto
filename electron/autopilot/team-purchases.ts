import type { Currency, PriceEvidence, VerifiedMarketRules } from '../../shared/farm';
import type { PurchaseGoalView, TeamFundingTrade, TeamPurchaseOption, TeamPurchasePlan } from '../../shared/purchase-goal';
import { feeForSale, listingUnitPrice } from '../market/farm-rules';

interface TeamAccount {
  id: string;
  nick: string | null | undefined;
  gold: number | null;
  availableGold: number | null;
  purchase?: PurchaseGoalView;
  prices: readonly PriceEvidence[];
  market: (ids: ReadonlySet<number>) => {
    stock: ReadonlyMap<number, { quantity: number; name: string }>;
    minGold: number | null;
    rules: VerifiedMarketRules;
  } | null;
}

const FRESH_QUOTE_MS = 30 * 60_000;
const gold: Currency = 'gold';

function purchaseOption(
  buyer: TeamAccount,
  source: TeamPurchaseOption['source'],
  cost: number,
  details: Pick<TeamPurchaseOption, 'seller' | 'manualQuote'> = {},
): TeamPurchaseOption {
  const budget = buyer.availableGold;
  const rate = buyer.purchase?.goldPerHour;
  const missingGold = budget == null ? null : Math.max(0, cost - budget);
  const minutes = missingGold != null && rate != null && rate > 0 ? Math.ceil(missingGold * 60 / rate) : null;
  return {
    source, cost, ...details, missingGold,
    buyerGoldAfter: missingGold === 0 && buyer.gold !== null ? buyer.gold - cost : null,
    farmMinutes: missingGold === 0 ? 0 : Number.isSafeInteger(minutes) ? minutes : null,
  };
}

function comparePurchases(a: TeamPurchaseOption, b: TeamPurchaseOption): number {
  return Number(!!a.manualQuote) - Number(!!b.manualQuote)
    || (a.missingGold ?? Infinity) - (b.missingGold ?? Infinity)
    || a.cost - b.cost
    || Number(a.source === 'team') - Number(b.source === 'team');
}

function confirmedGoldPrice(price: PriceEvidence, now: number): number | null {
  if (price.asset.kind !== 'item' || price.currency !== gold || price.queriedAt === null
    || now < price.queriedAt || now - price.queriedAt > FRESH_QUOTE_MS
    || price.status === 'unavailable' || price.gap === 'stale-price'
    || (price.uncertainty.quality !== 'high' && price.uncertainty.quality !== 'medium')
    || price.sales.n < 3 || price.median === null) return null;
  return listingUnitPrice(price.median);
}

function simulateFunding(
  buyer: TeamAccount, peers: TeamAccount[], cost: TeamPurchaseOption, now: number,
): TeamPurchasePlan['funding'] {
  if (buyer.gold === null || cost.missingGold === null || cost.missingGold <= 0 || cost.manualQuote) return null;
  const prices = new Map<number, number>();
  for (const evidence of buyer.prices) {
    const unit = confirmedGoldPrice(evidence, now);
    if (unit !== null) prices.set(evidence.asset.id, unit);
  }
  if (!prices.size) return null;
  const market = buyer.market(new Set(prices.keys()));
  if (!market || market.minGold === null) return null;

  let missing = cost.missingGold;
  let received = 0;
  const trades: TeamFundingTrade[] = [];
  const goal = buyer.purchase?.goal;
  const donors = peers
    .flatMap(peer => {
      const available = peer.availableGold;
      if (peer.gold === null || available == null || available <= 0) return [];
      const currentGoalCost = peer.purchase?.goal?.state === 'active' ? peer.purchase.cost ?? Infinity : 0;
      return [{ peer, gold: peer.gold, surplus: Math.max(0, available - currentGoalCost) }];
    })
    .sort((a, b) => b.surplus - a.surplus);
  for (const donor of donors) {
    let best: TeamFundingTrade | undefined;
    const protectedItem = donor.peer.purchase?.goal?.state === 'active' ? donor.peer.purchase.goal.itemId : null;
    for (const [itemId, stock] of market.stock) {
      if (itemId === goal?.itemId || itemId === protectedItem || trades.some(trade => trade.itemId === itemId)) continue;
      const unitPrice = prices.get(itemId);
      if (!unitPrice || unitPrice < market.minGold) continue;
      const maxQuantity = Math.min(stock.quantity, Math.floor(donor.surplus / unitPrice), 9999);
      if (maxQuantity < 1) continue;
      const percent = market.rules.gold.feePct;
      if (percent === null) continue;
      const quantity = Math.min(maxQuantity, Math.ceil(missing / (unitPrice * (1 - percent / 100))));
      const cost = quantity * unitPrice;
      const fee = feeForSale(cost, gold, 'item', market.rules);
      if (fee === null || fee >= cost) continue;
      const benefits = Math.min(missing, cost - fee);
      if (best) {
        const prior = Math.min(missing, best.cost - best.fee);
        if (benefits < prior || (benefits === prior && cost >= best.cost)) continue;
      }
      best = { buyerId: donor.peer.id, itemId, name: stock.name, quantity, cost, fee, buyerGoldAfter: donor.gold - cost };
    }
    if (!best) continue;
    trades.push(best);
    received += best.cost - best.fee;
    missing = Math.max(0, cost.missingGold - received);
    if (!missing) break;
  }
  const goldAfter = buyer.gold + received;
  return trades.length && Number.isSafeInteger(goldAfter) ? { trades, goldAfter, missingGold: missing } : null;
}

/** Independent what-if plans for each active goal. This module has no command or mutation interface. */
export function simulateTeamPurchase(buyer: TeamAccount, accounts: readonly TeamAccount[], now: number): TeamPurchasePlan | undefined {
  const view = buyer.purchase;
  const goal = view?.goal;
  const nick = buyer.nick?.trim().toLowerCase();
  if (!nick || !goal || goal.state !== 'active') return;
  const seen = new Set([nick]);
  const peers = accounts.filter(other => {
    const otherNick = other.nick?.trim().toLowerCase();
    if (other.id === buyer.id || !otherNick || seen.has(otherNick)) return false;
    seen.add(otherNick);
    return true;
  });
  if (!peers.length) return;

  const options: TeamPurchaseOption[] = [];
  const stockAccounts: string[] = [];
  const npc = view.options.find(entry => entry.kind === goal.kind && entry.id === goal.itemId);
  const npcCost = npc ? npc.price * goal.quantity : null;
  if (npcCost !== null && Number.isSafeInteger(npcCost) && npcCost > 0 && npcCost <= goal.maxGold) {
    options.push(purchaseOption(buyer, 'npc', npcCost));
  }

  const marketCost = goal.source === 'market' && view.cost !== null && view.cost <= goal.maxGold ? view.cost : null;
  if (marketCost !== null) options.push(purchaseOption(buyer, 'market', marketCost, { manualQuote: view.quoteSource === 'manual' }));

  if (goal.kind === 'item' && view.marketOptions.some(entry => entry.id === goal.itemId)) {
    const ids = new Set([goal.itemId]);
    const offer = view.quoteSource === 'market' && view.cost !== null ? listingUnitPrice(view.cost / goal.quantity) : null;
    for (const peer of peers) {
      const peerGoal = peer.purchase?.goal;
      if (peerGoal?.kind === 'item' && peerGoal.itemId === goal.itemId && (peerGoal.state === 'active' || peerGoal.state === 'pending')) continue;
      const market = peer.market(ids);
      if (!market || (market.stock.get(goal.itemId)?.quantity ?? 0) < goal.quantity) continue;
      stockAccounts.push(peer.id);
      const confirmed = [...buyer.prices, ...peer.prices]
        .filter(price => price.asset.id === goal.itemId)
        .map(price => confirmedGoldPrice(price, now))
        .find(unit => unit !== null) ?? null;
      const unit = confirmed === null ? offer : Math.min(confirmed, offer ?? Infinity);
      if (unit === null || market.minGold === null || unit < market.minGold) continue;
      const cost = unit * goal.quantity;
      if (cost > goal.maxGold) continue;
      const fee = feeForSale(cost, gold, 'item', market.rules);
      if (fee === null || fee >= cost) continue;
      const goldAfter = peer.gold === null ? null : peer.gold + cost - fee;
      options.push(purchaseOption(buyer, 'team', cost, {
        seller: { id: peer.id, fee, goldAfter: Number.isSafeInteger(goldAfter) ? goldAfter : null },
      }));
    }
  }
  options.sort(comparePurchases);
  const best = options[0];
  const donors = peers.filter(peer => peer.id !== best?.seller?.id && peer.purchase?.goal?.state !== 'pending' && peer.purchase?.goal?.state !== 'review');
  const funding = best ? simulateFunding(buyer, donors, best, now) : null;
  return { options, stockAccounts, funding };
}
