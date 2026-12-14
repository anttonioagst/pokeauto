import { describe, expect, it } from 'vitest';
import { upgradeGoals } from '../electron/autopilot/upgrade-goals';
import { parsePurchaseGoal, readPurchaseGoal } from '../shared/purchase-goal';

describe('Upgrade eligibility and authorization', () => {
  const ids = new Set(['70011', '70013']);
  const data = { items: { 70013: 7 }, bicicleta: { lista: [] }, casa: { lista: [] }, pokemons: [{ slot: 0 }, { slot: 1 }] };
  it('does not replace existing equipment or infer missing inventory', () => {
    expect(upgradeGoals({}, 175, ids)).toEqual([]);
    expect(upgradeGoals(data, 149, ids)).toEqual([]);
    expect(upgradeGoals(data, 175, null)).toEqual([]);
    expect(upgradeGoals({ ...data, bicicleta: { lista: [{ anunciada: true }] }, casa: { lista: [{}] } }, 175, ids)).toEqual([]);
    expect(upgradeGoals({ ...data, items: { 70013: 10, 70011: 10 } }, 175, ids)).toEqual([]);
    expect(upgradeGoals({ ...data, items: { 70013: -2 }, pokemons: [{ slot: 0 }] }, 175, ids)).toEqual([]);
  });
  it('counts owned fragments once and respects the live tradable list', () => {
    const result = upgradeGoals({ ...data, automation: { itensPresos: { 70013: 2 } } }, 175, new Set(['70013']));
    expect(result.map(x => x.goal)).toMatchObject([{ action: 'preview', quantity: 3, itemId: 70013 }]);
  });
  it('restricts lot orders and preserves pending state across restarts', () => {
    const input = { action: 'lot', source: 'market', kind: 'item', itemId: 70013, quantity: 3, maxGold: 100 };
    expect(parsePurchaseGoal({ ...input, marketQuote: 25 })).toBeNull();
    expect(parsePurchaseGoal({ ...input, quantity: 11 })).toBeNull();
    expect(parsePurchaseGoal({ ...input, source: 'npc' })).toBeNull();
    expect(parsePurchaseGoal({ ...input, itemId: 123 })).toBeNull();
    expect(readPurchaseGoal({ ...input, id: 'saved', state: 'pending' })).toMatchObject({ ...input, state: 'pending' });
  });
});
