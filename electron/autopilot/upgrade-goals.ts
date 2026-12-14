import type { PurchaseGoal } from '../../shared/purchase-goal';
import type { Dict } from '../pokeidle/protocol';

const object = (v: unknown): Dict | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Dict : undefined;

export function upgradeGoals(state: Dict, level: number, tradable: Set<string> | null) {
  const items = object(state.items);
  const result: { goal: PurchaseGoal; reason: string }[] = [];
  if (!items || !tradable || level < 150) return result;
  const locked = object(object(state.automation)?.itensPresos);
  function add(itemId: number, collection: unknown, reason: string) {
    const data = object(collection);
    if (!data || !Array.isArray(data.lista) || data.lista.length || data.equipada || data.equipadaRar || !tradable?.has(String(itemId))) return;
    const stock = Number(items![itemId] ?? 0);
    const held = Number(locked?.[itemId] ?? 0);
    if (![stock, held].every(n => Number.isSafeInteger(n) && n >= 0) || held > stock || stock >= 10) return;
    // Retained fragments also count toward ownership. Never spend to replace them.
    const quantity = 10 - stock;
    result.push({ reason: reason + ' · ' + stock + '/10 fragmentos' + (held ? ' (' + held + ' presos)' : ''),
      goal: { id: 'upgrade-' + itemId + '-' + quantity, state: 'active', source: 'market', kind: 'item',
        itemId, quantity, maxGold: Number.MAX_SAFE_INTEGER, action: 'preview' } });
  }
  add(70013, state.bicicleta, 'Primeira bicicleta para reduzir deslocamento');
  const team = Object.values(object(state.pokemons) ?? (Array.isArray(state.pokemons) ? state.pokemons : []))
    .map(object).filter(p => p?.slot != null);
  if (team.length > 1 && team.some(p => Number(p?.heldItemId) !== 70050))
    add(70011, state.casa, 'Primeira casa para abrir postos de XP Share');
  return result;
}
