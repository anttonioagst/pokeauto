import { describe, expect, it } from 'vitest';
import { ItemCatalog, mergeItemCatalog, parseBaseItems } from '../electron/pokeidle/item-base';
import { parseShop } from '../electron/automation/shop';
import { decidePotion, readTeamHp } from '../electron/automation/supply-brain';

// Recorte real: /assets/items.json + welcome.itensNossos (só traz a Golden Potion) — 2026-12-11.
const ITEMS_JSON = { items: [
  { id: 200, name: 'Small Potion', category: 'heal', npcPrice: 50, healAmount: 60 },
  { id: 201, name: 'Great Potion', category: 'heal', npcPrice: 150, healAmount: 150 },
  { id: 202, name: 'Ultra Potion', category: 'heal', npcPrice: 400, healAmount: 400 },
  { id: 203, name: 'Hyper Potion', category: 'heal', npcPrice: 800, healAmount: 1000 },
  { id: 204, name: 'Ultimate Potion', category: 'heal', npcPrice: 1500, healAmount: 3000 },
  { id: 205, name: 'Revive', category: 'revive', npcPrice: 600, revivePct: 0.5 },
  { id: 206, name: 'Max Revive', category: 'revive', npcPrice: 2500, revivePct: 1 },
  { id: 207, name: 'Medicine', category: 'heal', npcPrice: 0, healAmount: 20 },
  { id: 59248, name: 'Duplicado', category: 'loot', npcPrice: 10 },
  { id: 9, name: 'Moon Stone', category: 'stone', npcPrice: 500 },
  { id: 10, name: 'Fire Stone', category: 'stone', npcPrice: 500 },
] };
const NOSSOS = [{ id: 70070, name: 'Golden Potion', category: 'heal', rare: true, npcPrice: 2500, healPct: 0.5 }];

describe('catálogo base de itens', () => {
  it('normaliza como o cliente: sem duplicado/morto, pedra de evolução sem preço de NPC', () => {
    const items = parseBaseItems(ITEMS_JSON);
    expect(items.map((i) => i.id)).not.toContain(59248);
    expect(items.map((i) => i.id)).not.toContain(9);
    expect(items.find((i) => i.id === 10)?.npcPrice).toBe(0);
  });

  it('a loja passa a ver as poções do items.json, não só a Golden', () => {
    const cat = new ItemCatalog();
    cat.setBase(parseBaseItems(ITEMS_JSON));
    const shop = parseShop(cat.complete({ itensNossos: NOSSOS }));
    const heals = shop.filter((e) => e.category === 'heal' && e.buyable).map((e) => e.name);
    expect(heals).toEqual(expect.arrayContaining(['Small Potion', 'Great Potion', 'Golden Potion']));
    expect(heals).not.toContain('Medicine');
    expect(shop.filter((e) => e.category === 'revive').map((e) => e.name)).toEqual(['Revive', 'Max Revive']);
  });

  it('o welcome prevalece no mesmo id', () => {
    const merged = mergeItemCatalog([{ id: 1, name: 'velho' }], [{ id: 1, name: 'novo' }]);
    expect(merged).toEqual([{ id: 1, name: 'novo' }]);
  });

  it('Bellsprout HP 108 em campo: compra poção barata, não a Golden', () => {
    const cat = new ItemCatalog();
    cat.setBase(parseBaseItems(ITEMS_JSON));
    const shop = parseShop(cat.complete({ itensNossos: NOSSOS }));
    const estado = {
      activeId: 2,
      automation: { hpLimiar: 0.2 },
      pokemons: { 1: { id: 1, nome: 'Charmander', slot: 0, hp: 408, maxHp: 408 }, 2: { id: 2, nome: 'Bellsprout', slot: 1, hp: 49, maxHp: 108 } },
    };
    const team = readTeamHp(estado);
    expect(team.maxHp).toBe(108);
    const d = decidePotion(shop, team, { dmgPerKill: null, health: { level: 'unknown', minutesBetweenWipes: null, text: '' } });
    expect(d?.entry.name).toBe('Small Potion');
  });
});
