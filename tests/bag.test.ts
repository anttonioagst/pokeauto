import { describe, expect, it } from 'vitest';
import { readBag, readXpMult } from '../electron/automation/bag';
import { parseShop } from '../electron/automation/shop';

const shop = parseShop({
  catalogoBolas: [
    { id: 1, nome: 'Poke Ball', catchRate: 1, priceGold: 5, compravel: true },
    { id: 3, nome: 'Super Ball', catchRate: 3, priceGold: 50, compravel: true },
    { id: 4, nome: 'Ultra Ball', catchRate: 4, priceGold: 130, compravel: true },
  ],
  itensNossos: [
    { id: 10, name: 'Potion', category: 'heal', npcPrice: 50, healAmount: 20 },
    { id: 70070, name: 'Golden Potion', category: 'heal', npcPrice: 2500, healPct: 0.5 },
    { id: 20, name: 'Revive', category: 'revive', npcPrice: 300, revivePct: 0.1 },
  ],
});

const SERVER = 1_000_000_000;
const LOCAL = SERVER + 5_000; // relógio local 5 s à frente do servidor

describe('mochila e bônus do Modo Leve', () => {
  const estado = {
    gold: 412_300, diamonds: 12, orbs: 0,
    balls: { 1: 49, 3: 0, 4: 7 },
    items: { 10: 30, 70070: 0, 20: 4 },
    automation: { autoBall: true, ballIds: [3], autoPotion: true, potionIds: [10], reviveIds: [20], sacrificio: { ate: SERVER + 60_000 } },
    activeId: 7,
    pokemons: {
      a: { id: 3, slot: 1, name: 'Pidgey', level: 12, hp: 10, maxHp: 40 },
      b: { id: 7, slot: 0, name: 'Charmander', level: 21, hp: 80, maxHp: 120, looktype: 29, shiny: true },
      c: { id: 9, name: 'Rattata', level: 5 }, // fora do time
    },
    loja: { vip: true, vipAte: SERVER + 3_600_000, boosts: { xp: SERVER + 600_000, loot: SERVER - 1 }, boostsPausados: { captura: 120_000 } },
    twitch: { bonus: { xp: SERVER + 1_800_000, shiny: SERVER - 10 } },
    evento: { xpTreinadorPct: 20, farmPct: 0, terminaEm: SERVER + 7_200_000 },
    bonusXp: { tr: 1.38, pk: 1.15, partes: [{ id: 'vip', tr: 1.15, pk: 1.15 }, { id: 'boostXp', tr: 1.2, pk: 1, ate: SERVER + 600_000 }, { id: 'raid', tr: 2, pk: 2, ate: SERVER - 1 }] },
  };

  it('moedas, bolas e curas com quantidade, marcando o que o auto do jogo usa', () => {
    const bag = readBag(estado, shop, SERVER, LOCAL);
    expect(bag).toMatchObject({ gold: 412_300, diamonds: 12, orbs: 0, autoBall: true });
    expect(bag.balls).toEqual([
      { id: 1, name: 'Poke Ball', qty: 49, inUse: false },
      { id: 3, name: 'Super Ball', qty: 0, inUse: true }, // acabou mas está no auto-ball: aparece (zerada)
      { id: 4, name: 'Ultra Ball', qty: 7, inUse: false },
    ]);
    expect(bag.heals).toEqual([
      { id: 10, name: 'Potion', qty: 30, inUse: true, revive: false },
      { id: 20, name: 'Revive', qty: 4, inUse: true, revive: true },
    ]);
  });

  it('time em campo com HP, o ativo primeiro', () => {
    const bag = readBag(estado, shop, SERVER, LOCAL);
    expect(bag.team.map((p) => [p.name, p.active, p.hp, p.maxHp])).toEqual([['Charmander', true, 80, 120], ['Pidgey', false, 10, 40]]);
    expect(bag.team[0]).toMatchObject({ looktype: 29, shiny: true, level: 21 });
  });

  it('bônus ativos no relógio local; vencidos somem; pausado mostra o que resta', () => {
    const bag = readBag(estado, shop, SERVER, LOCAL);
    expect(bag.boosts.map((b) => [b.key, b.label, b.until, b.pausedMs])).toEqual([
      ['vip', 'VIP', LOCAL + 3_600_000, null],
      ['boost:xp', 'XP do treinador', LOCAL + 600_000, null],
      ['boost:captura', 'Captura', null, 120_000],
      ['twitch:xp', 'XP +15%', LOCAL + 1_800_000, null],
      ['evento', 'Evento: XP +20%', LOCAL + 7_200_000, null],
      ['sacrificio', 'Sacrifício', LOCAL + 60_000, null],
    ]);
    expect(bag.boosts[1].icon).toBe('/img/loja/mini-xp-treinador.png');
  });

  it('multiplicador de XP: só as partes que valem, mais o resto que o total traz', () => {
    const m = readXpMult(estado.bonusXp, SERVER)!;
    // Igual ao bonusXpAgora: partes que valem (vip × boost = 1,38) vezes o resto do total sobre todas as partes enviadas.
    expect(m.sources).toEqual(['vip', 'boostXp']);
    expect(m.trainer).toBeCloseTo(1.38 * (1.38 / (1.15 * 1.2 * 2)));
    expect(readXpMult({ tr: 1.15, pk: 1.15, partes: [{ id: 'vip', tr: 1.15, pk: 1.15 }] }, SERVER)).toEqual({ trainer: 1.15, pokemon: 1.15, sources: ['vip'] });
    expect(readXpMult(undefined, SERVER)).toBeNull();
  });

  it('estado vazio não quebra', () => {
    expect(readBag({}, shop, SERVER, LOCAL)).toEqual({ gold: null, diamonds: null, orbs: null, balls: [], heals: [], autoBall: false, team: [], boosts: [], xpMult: null });
  });
});
