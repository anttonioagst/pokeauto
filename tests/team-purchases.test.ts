import { describe, expect, it } from 'vitest';
import { simulateTeamPurchase } from '../electron/autopilot/team-purchases';
import { AUDIT_RULES_2026_12_11 as rules } from '../electron/market/farm-rules';
import type { PriceEvidence } from '../shared/farm';
import type { PurchaseGoalView } from '../shared/purchase-goal';
import { makePrices, T0 } from './farm-f1-fixtures';

const purchase = (patch: Partial<PurchaseGoalView> = {}): PurchaseGoalView => ({
  goal: { id: 'goal', state: 'active', source: 'market', kind: 'item', itemId: 123, quantity: 2, maxGold: 3_000, action: 'preview' },
  itemName: 'Pedra', cost: 2_400, quoteSource: 'market', options: [], marketOptions: [{ id: 123, name: 'Pedra' }],
  status: 'Simulação.', missingGold: 0, minutes: 0, goldPerHour: 3_600, route: 'test',
  ...patch,
});

function account(
  id: string, partial: Partial<Parameters<typeof simulateTeamPurchase>[0]> = {}, stock: Record<number, number> = {},
): Parameters<typeof simulateTeamPurchase>[0] {
  return {
    id, nick: id, gold: 5_000, availableGold: 4_000, prices: [],
    market: ids => ({
      rules, minGold: 10,
      stock: new Map([...ids].filter(item => stock[item] > 0).map(item => [item, { quantity: stock[item], name: `Drop ${item}` }])),
    }),
    ...partial,
  };
}

const recentPrice = (id: number, median: number, patch: Partial<PriceEvidence> = {}): PriceEvidence => ({
  ...makePrices()[0], asset: { kind: 'item', id }, median, queriedAt: T0, ...patch,
});

describe('Simulação conjunta de metas', () => {
  it('compara compra NPC, oferta pública e estoque do grupo e calcula saldos sem somar contas', () => {
    const buyer = account('main', { purchase: purchase({ options: [{ id: 123, kind: 'item', name: 'Pedra', price: 1_300 }] }) });
    const peer = account('alt', { prices: [recentPrice(123, 1_100)] }, { 123: 3 });
    const plan = simulateTeamPurchase(buyer, [buyer, peer], T0)!;

    expect(plan.options.map(option => option.source)).toEqual(['team', 'market', 'npc']);
    expect(plan.options[0]).toMatchObject({
      cost: 2_200, buyerGoldAfter: 2_800, missingGold: 0, seller: { id: 'alt', fee: 330, goldAfter: 6_870 },
    });
    expect(plan.funding).toBeNull();
  });

  it('mantém saldo reservado e simula duas vendas reais para financiar o que falta', () => {
    const buyer = account('main', { gold: 1_900, availableGold: 900, purchase: purchase(), prices: [
      recentPrice(301, 1_000), recentPrice(302, 1_000), recentPrice(303, 20_000, { currency: 'orb' }),
    ] }, { 301: 1, 302: 4, 303: 5 });
    const first = account('alt1', {
      gold: 4_000, availableGold: 3_000, purchase: purchase({ cost: 2_000 }),
    });
    const second = account('alt2', { gold: 2_100, availableGold: 1_100 });
    const plan = simulateTeamPurchase(buyer, [buyer, first, second], T0)!;

    expect(plan.options[0]).toMatchObject({ missingGold: 1_500, farmMinutes: 25, buyerGoldAfter: null });
    expect(plan.funding).toEqual({
      goldAfter: 3_600, missingGold: 0, trades: [
        { buyerId: 'alt2', itemId: 301, name: 'Drop 301', quantity: 1, cost: 1_000, fee: 150, buyerGoldAfter: 1_100 },
        { buyerId: 'alt1', itemId: 302, name: 'Drop 302', quantity: 1, cost: 1_000, fee: 150, buyerGoldAfter: 3_000 },
      ],
    });
  });

  it('não replica a mesma conta, não usa estoque reservado e não usa cotação manual como preço entre contas', () => {
    const buyer = account('main', { purchase: purchase({ quoteSource: 'manual' }) });
    const duplicate = account('duplicate', { nick: ' MAIN ' }, { 123: 9 });
    const needed = account('needed', { purchase: purchase() }, { 123: 9 });
    const seller = account('seller', {}, { 123: 3 });
    const plan = simulateTeamPurchase(buyer, [duplicate, needed, seller], T0)!;
    expect(plan.stockAccounts).toEqual(['seller']);
    expect(plan.options).toEqual([expect.objectContaining({ source: 'market', manualQuote: true })]);
  });

  it('mantém a estimativa indisponível sem saldo e ignora preços antigos ou só anúncios', () => {
    const buyer = account('main', {
      purchase: purchase(), availableGold: 100,
      prices: [
        recentPrice(301, 600, { queriedAt: T0 - 31 * 60_000 }),
        recentPrice(302, 600, { status: 'unavailable', gap: 'no-price' }),
      ],
    }, { 301: 20, 302: 20 });
    const peer = account('alt');
    expect(simulateTeamPurchase(buyer, [peer], T0)?.funding).toBeNull();
    expect(simulateTeamPurchase({ ...buyer, availableGold: null }, [peer], T0)?.options[0])
      .toMatchObject({ missingGold: null, farmMinutes: null, buyerGoldAfter: null });
  });
});
