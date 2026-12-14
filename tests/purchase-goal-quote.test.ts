import { expect, it } from 'vitest';
import { goldLotQuote } from '../electron/market/goal-quote';
import type { MarketItemReply } from '../electron/market/planner';
import { parsePurchaseGoal } from '../shared/purchase-goal';

it('cota o lote completo com as ofertas mais baratas de outros vendedores em Gold', () => {
  const reply: MarketItemReply = { currency: 'gold', itemId: '42', asks: [
    { id: 1, seller: 'Eu', unitPrice: 1, qty: 999 },
    { id: 2, seller: 'A', unitPrice: 15, qty: 2 },
    { id: 3, seller: 'B', unitPrice: 10, qty: 1 },
    { id: 3, seller: 'B', unitPrice: 10, qty: 1 },
  ] };
  expect(goldLotQuote(reply, 2, 'eu')).toBe(25);
  expect(goldLotQuote(reply, 4, 'eu')).toBeNull();
  expect(goldLotQuote({ ...reply, currency: 'orb' }, 2, 'eu')).toBeNull();
});

it('recusa compra automática no Mercado e cotação manual para NPC', () => {
  const goal = { kind: 'item', itemId: 42, quantity: 2, maxGold: 100, action: 'buy' };
  expect(parsePurchaseGoal({ ...goal, source: 'market' })).toBeNull();
  expect(parsePurchaseGoal({ ...goal, source: 'npc', marketQuote: 50 })).toBeNull();
  expect(parsePurchaseGoal({ ...goal, source: 'npc', quantity: 10_000 })).toBeNull();
});
