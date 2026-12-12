import { describe, expect, it } from 'vitest';
import {
  DROP_MERGE_MS, GEM_WITHDRAW_USD, PokemonPriceBook, RECENT_LIMIT, captureFromEvent, captureView, capturesToPrice, dropView, dropWorth,
  dropsFromEvent, enrichCaptures, gradeBand, gradeLabel, itemIndex, marketBlock, normalizeCaptures, normalizeDrops, npcPokemonPrice,
  pushCapture, pushDrops, readTrainerProfile, readWallet, regionFor,
} from '../electron/pokeidle/central';
import { emptyEstado, mergeEstado, type Dict } from '../electron/pokeidle/protocol';
import type { SpeciesInfo } from '../electron/autopilot/species';
import type { CaptureRecord, DropRecord } from '../shared/types';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const species = (over: Partial<SpeciesInfo> = {}): SpeciesInfo => ({
  pokeId: 4, name: 'Charmander', types: ['FIRE'], base: { hp: 39, atk: 52, def: 43, spAtk: 60, spDef: 50, speed: 65 },
  huntLevel: 10, evolvesToId: 5, evolveLevel: 40, attacks: [], sellValue: 3000, rarity: 'RARE', ...over,
});
const catalog = new Map<number, SpeciesInfo>([[4, species()], [150, species({ pokeId: 150, name: 'Mewtwo', rarity: 'LEGENDARY', sellValue: 200000 })]]);
const find = (id: unknown, name: unknown) => catalog.get(Number(id)) ?? [...catalog.values()].find((s) => s.name === name) ?? null;
const get = (id: number) => catalog.get(id) ?? null;

const items = itemIndex([
  { id: 70000, name: 'Bronze Boss Token', icon: 'boss_token.png', category: 'stone' },
  { id: 70012, name: 'Shiny Stone Fragment', icon: 'ssf.png' },
  { id: 81000, name: 'Shiny Egg Fragment', icon: 'egg.png' },
  { id: 12, name: 'Fire Stone', icon: 'fire.png', category: 'stone', rare: true, npcPrice: 0 },
  { id: 13, name: 'Old Loot', category: 'loot', npcPrice: 40 },
]);

describe('nota: rótulos do app e faixas do jogo', () => {
  it('6 rótulos, com o Mercado começando em "bom" (3,5)', () => {
    expect(gradeLabel(0.5)).toBe('ruim');
    expect(gradeLabel(1.99)).toBe('ruim');
    expect(gradeLabel(2)).toBe('comum');
    expect(gradeLabel(3.49)).toBe('comum');
    expect(gradeLabel(3.5)).toBe('bom');
    expect(gradeLabel(4.6)).toBe('ótimo');
    expect(gradeLabel(6.2)).toBe('excelente');
    expect(gradeLabel(7)).toBe('magnífico');
    expect(gradeLabel(10)).toBe('magnífico');
    expect(gradeLabel(null)).toBe('comum');
    expect(gradeLabel(null, true)).toBe('magnífico');
  });

  it('10 faixas do jogo; a nota no limite fica na faixa de baixo; lendário é Inestimável', () => {
    expect(gradeBand(0)).toBe('Extremamente Fraco');
    expect(gradeBand(4)).toBe('Razoável');
    expect(gradeBand(4.01)).toBe('Bom');
    expect(gradeBand(9.9)).toBe('Divino');
    expect(gradeBand(10)).toBe('Divino');
    expect(gradeBand(null)).toBeUndefined();
    expect(gradeBand(null, true)).toBe('Inestimável');
  });
});

describe('carteira', () => {
  it('lê Coins, Gemas (RMT, com o valor de saque) e Diamantes, e os itens-moeda com estoque', () => {
    const w = readWallet({ gold: 12345, orbs: 2000, diamonds: 7, items: { 70000: 3, 70012: 0, 81000: 2, 12: 50 } }, items, NOW);
    expect(w).toEqual({
      gold: 12345, gems: 2000, gemsUsd: 2000 * GEM_WITHDRAW_USD, diamonds: 7, at: NOW, live: true,
      extra: [
        { key: 'item:70000', label: 'Boss Token', amount: 3, icon: 'boss_token.png' },
        { key: 'item:81000', label: 'Fragmento de Ovo Shiny', amount: 2, icon: 'egg.png' },
      ],
    });
  });

  it('sem ouro no estado não há carteira; o resto é opcional', () => {
    expect(readWallet({}, items, NOW)).toBeNull();
    expect(readWallet({ gold: 5 }, new Map(), NOW)).toEqual({ gold: 5, at: NOW, live: true });
  });
});

describe('ficha do treinador', () => {
  const ctx = { nick: 'ash', level: 512, speciesTotal: 1025, serverNow: NOW, toLocal: (ms: number) => ms + 1000, now: NOW, pvp: { points: 1200, position: 33 } };

  it('espelha a ficha: nível, XP, retrato, região, Pokédex, guild, VIP e PvP', () => {
    const e = mergeEstado(emptyEstado(), {
      cheio: true, nick: 'Ash', level: 512, xp: 1500, xpNivel: 1000, xpProximo: 3000,
      loja: { looktype: 200, visual: [1, 2, 3, 4], vip: true, vipAte: NOW + DAY },
      guild: { tag: 'PKA', nome: 'PokeAuto' },
      pokedex: { 1: { k: 100, c: 2, sv: 1, sc: 0 }, 4: { k: 50, c: 0 }, 2005: { k: 9, c: 1, sv: 2, sc: 1 } },
      dexMud: { 7: { k: 3, c: 1 } },
    });
    const card = readTrainerProfile(e, ctx)!;
    expect(card).toMatchObject({
      name: 'Ash', level: 512, xpPct: 25, xp: { into: 500, span: 2000 }, look: { looktype: 200, visual: [1, 2, 3, 4] },
      region: 'Hoenn', pokedex: { caught: 2, total: 1025 }, outlandCaught: 1, kills: 162, captures: 4, shiny: { seen: 3, caught: 1 },
      guild: { tag: 'PKA', name: 'PokeAuto' }, vip: { active: true, until: NOW + DAY + 1000 }, pvp: { points: 1200, position: 33 }, live: true,
    });
  });

  it('sem estado do jogo não há ficha; sem régua de XP, 0%', () => {
    expect(readTrainerProfile(emptyEstado(), ctx)).toBeNull();
    const card = readTrainerProfile(mergeEstado(emptyEstado(), { level: 3, loja: {} }), { ...ctx, level: 3, pvp: null })!;
    expect(card).toMatchObject({ name: 'ash', xpPct: 0, region: 'Kanto', vip: { active: false, until: null } });
    expect(card.pokedex).toBeUndefined();
  });

  it('região é a maior liberada pelo nível', () => {
    expect(regionFor(1)).toBe('Kanto');
    expect(regionFor(199)).toBe('Kanto');
    expect(regionFor(200)).toBe('Johto');
    expect(regionFor(80_000)).toBe('Paldea');
  });
});

describe('capturas: parsing e persistência', () => {
  const ev = (pk: Dict) => ({ k: 'capturado', paraDepot: true, pokemon: pk });

  it('lê o evento e completa com o pokémon de estado.pokemons', () => {
    const pokemons = { 77: { id: 77, ivs: { hp: 30, atk: 31, def: 28, spAtk: 20, spDef: 10, speed: 32 }, nota: 4.2 } };
    const rec = captureFromEvent(ev({ id: 77, nome: 'Charmander', level: 22, shiny: false, speciesId: 4, quality: 1.4, potencia: 3 }), pokemons, find, NOW);
    expect(rec).toEqual({
      ts: NOW, pokemonId: 77, speciesId: 4, name: 'Charmander', level: 22, shiny: false, quality: 1.4, potencia: 3,
      ivs: { hp: 30, atk: 31, def: 28, spAtk: 20, spDef: 10, speed: 32 }, serverGrade: 4.2,
    });
  });

  it('acha a espécie pelo nome e ignora eventos que não são captura', () => {
    expect(captureFromEvent(ev({ id: 1, nome: 'Mewtwo', level: 70 }), {}, find, NOW)).toMatchObject({ speciesId: 150, shiny: false });
    expect(captureFromEvent({ k: 'morte', pokemon: {} }, {}, find, NOW)).toBeNull();
    expect(captureFromEvent(ev({ id: 2, nome: 'Desconhecido' }), {}, find, NOW)).toBeNull();
  });

  it('mais recente primeiro, sem repetir a mesma captura, com limite', () => {
    let list: CaptureRecord[] = [];
    for (let i = 0; i < RECENT_LIMIT + 5; i++) list = pushCapture(list, { ts: NOW + i, pokemonId: i, speciesId: 4, name: 'C', level: 1, shiny: false });
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0].pokemonId).toBe(RECENT_LIMIT + 4);
    list = pushCapture(list, { ts: NOW + 99, pokemonId: RECENT_LIMIT + 4, speciesId: 4, name: 'C', level: 2, shiny: false });
    expect(list.filter((c) => c.pokemonId === RECENT_LIMIT + 4)).toHaveLength(1);
    expect(list[0].level).toBe(2);
  });

  it('IVs e nota que chegam depois em estado.pokemons completam a captura recente', () => {
    const list: CaptureRecord[] = [{ ts: NOW, pokemonId: 9, speciesId: 4, name: 'C', level: 5, shiny: false }];
    expect(enrichCaptures(list, {}, NOW + 1000)).toBe(false);
    expect(enrichCaptures(list, { 9: { ivs: { hp: 1, atk: 2 }, nota: 3.1, quality: 1.2, potencia: 2 } }, NOW + 1000)).toBe(true);
    expect(list[0]).toMatchObject({ ivs: { hp: 1, atk: 2 }, serverGrade: 3.1, quality: 1.2, potencia: 2 });
    const old: CaptureRecord[] = [{ ts: NOW, pokemonId: 9, speciesId: 4, name: 'C', level: 5, shiny: false }];
    expect(enrichCaptures(old, { 9: { nota: 5 } }, NOW + 60 * 60_000)).toBe(false);
  });

  it('o que vem do disco passa por uma peneira', () => {
    expect(normalizeCaptures([{ ts: 1, speciesId: 4, name: 'C', level: 1, shiny: false }, { ts: 'x' }, null, 5])).toHaveLength(1);
    expect(normalizeDrops([{ ts: 1, itemId: 12, name: 'Fire Stone', qty: 2 }, { ts: 1, itemId: 12 }])).toHaveLength(1);
    expect(normalizeCaptures('lixo')).toEqual([]);
  });
});

describe('capturas: nota, NPC e mercado', () => {
  const rec = (over: Partial<CaptureRecord> = {}): CaptureRecord => ({ ts: NOW, speciesId: 4, name: 'Charmander', level: 60, shiny: false, quality: 1.5, potencia: 3, ...over });
  const sale = (price: number, over: Dict = {}) => ({ tipo: 'pokemon', qtd: 1, bruto: price, em: NOW - DAY, moeda: 'gold', ficha: { speciesId: 4, shiny: false, potencia: 3, level: 60, ...over } });

  it('venda ao NPC pela fórmula do jogo (nível até 100, shiny ×10, potência não entra)', () => {
    expect(npcPokemonPrice({ level: 50, quality: 1.5, shiny: false }, species())).toBe(9000);
    expect(npcPokemonPrice({ level: 200, quality: 1, shiny: true }, species())).toBe(90000);
    expect(npcPokemonPrice({ level: 1, quality: 1, shiny: false }, species({ sellValue: 999_999 }))).toBe(Math.round(64_907 * 1.02));
    expect(npcPokemonPrice({ level: 50, shiny: false }, species())).toBeUndefined();
    expect(npcPokemonPrice({ level: 50, quality: 1, shiny: false }, null)).toBeUndefined();
  });

  it('faixa do Mercado: Nv 50 e nota 3,5; shiny, P5 e lendário passam sempre', () => {
    expect(marketBlock({ level: 60, shiny: false }, 3.6, false)).toBeNull();
    expect(marketBlock({ level: 60, shiny: false }, 3.4, false)).toMatch(/3,5/);
    expect(marketBlock({ level: 20, shiny: false }, 5, false)).toMatch(/Nv 50/);
    expect(marketBlock({ level: 5, shiny: true }, 1, false)).toBeNull();
    expect(marketBlock({ level: 5, shiny: false, potencia: 5 }, 1, false)).toBeNull();
    expect(marketBlock({ level: 5, shiny: false }, null, true)).toBeNull();
  });

  it('nota do servidor vence a fórmula; rótulo e faixa saem dela', () => {
    const prices = new PokemonPriceBook();
    const v = captureView(rec({ serverGrade: 4.2 }), { species: get, prices, now: NOW });
    expect(v).toMatchObject({ grade: 4.2, gradeSource: 'server', gradeLabel: 'bom', gradeBand: 'Bom', npcSell: Math.round(3000 * 2.2 * 1.5) });
    const est = captureView(rec({ ivs: { hp: 32, atk: 32, def: 32, spAtk: 32, spDef: 32, speed: 32 } }), { species: get, prices, now: NOW });
    // fórmula oficial: Charmander IV máx, Q 1,5, P3 = 3,439 (Razoável, mas passa no Mercado: 3,5 é o corte)
    expect(est).toMatchObject({ gradeSource: 'formula', grade: 3.44, gradeLabel: 'comum', gradeBand: 'Razoável', ivPct: 100 });
    expect(est.market).toMatchObject({ worth: false, note: expect.stringMatching(/3,5/) });
    const mix = captureView(rec({ ivs: { hp: 30, atk: 31, def: 28, spAtk: 20, spDef: 10, speed: 32 }, quality: 1.5, potencia: 3, shiny: true }), { species: get, prices, now: NOW });
    expect(mix.grade).toBeGreaterThan(3.5);
  });

  it('faixa e Mercado usam a nota cheia, não a arredondada da tela', () => {
    expect(captureView(rec({ serverGrade: 3.4996 }), { species: get, prices: new PokemonPriceBook(), now: NOW })).toMatchObject({ grade: 3.5, market: { worth: false } });
    expect(captureView(rec({ serverGrade: 4.001 }), { species: get, prices: new PokemonPriceBook(), now: NOW })).toMatchObject({ grade: 4, gradeBand: 'Bom' });
  });

  it('vendas sem nota ganham a nota oficial pela espécie, para comparar na mesma escala', () => {
    const book = new PokemonPriceBook(get);
    book.asked(7, { sp: 4, currency: 'gold' }, NOW);
    const ivs = { hp: 32, atk: 32, def: 32, spAtk: 32, spDef: 32, speed: 32 };
    book.ingest({ t: 'market', aba: 'historicoGlobal', seq: 7, linhas: [sale(1000, { ivs, quality: 1.5 }), sale(2000, { nota: 6.2 }), sale(3000)] }, NOW);
    expect(book.sales(4, 'gold').map((s) => s.grade)).toEqual([3.439, 6.2, null]);
  });

  it('lendário sem nota do servidor: sem número, "Inestimável", e pode anunciar', () => {
    const v = captureView(rec({ speciesId: 150, name: 'Mewtwo', level: 10 }), { species: get, prices: new PokemonPriceBook(), now: NOW });
    expect(v).toMatchObject({ grade: null, gradeLabel: 'magnífico', gradeBand: 'Inestimável', market: { worth: true } });
  });

  it('abaixo da faixa: não vale no Mercado e diz por quê', () => {
    const v = captureView(rec({ serverGrade: 2.1 }), { species: get, prices: new PokemonPriceBook(), now: NOW });
    expect(v.market).toEqual({ worth: false, note: 'nota abaixo de 3,5: o Mercado não aceita; vende ao NPC' });
  });

  it('com vendas parecidas: preço, confiança e liquidez; compara o líquido com o NPC', () => {
    const prices = new PokemonPriceBook();
    prices.asked(1, { sp: 4, currency: 'gold' }, NOW);
    const linhas = [100_000, 110_000, 120_000, 105_000, 115_000, 108_000, 112_000].map((p) => sale(p));
    linhas.push({ ...sale(85_000), em: NOW - 7 * DAY });
    linhas.push(sale(90_000, { speciesId: 5 }) as never); // outra espécie que a busca trouxe
    expect(prices.ingest({ t: 'market', aba: 'historicoGlobal', seq: 1, linhas }, NOW)).toBe(true);
    expect(prices.sales(4, 'gold')).toHaveLength(8);
    const v = captureView(rec({ serverGrade: 4 }), { species: get, prices, now: NOW });
    expect(v.market).toMatchObject({ worth: true, gold: 110_000, coins: 110_000, confidence: 'alta', liquidity: 'média' });

    const cheap = new PokemonPriceBook();
    cheap.asked(2, { sp: 4, currency: 'gold' }, NOW);
    cheap.ingest({ t: 'market', aba: 'historicoGlobal', seq: 2, linhas: [sale(5000), sale(5200), sale(5100)] }, NOW);
    const w = captureView(rec({ serverGrade: 4 }), { species: get, prices: cheap, now: NOW });
    expect(w.market).toMatchObject({ worth: false, gold: 5100, confidence: 'média' });
    expect(w.market?.note).toMatch(/NPC paga/);
  });

  it('página recente não confirma liquidez nem confiança alta e descarta vendas futuras', () => {
    const prices = new PokemonPriceBook();
    prices.asked(1, { sp: 4, currency: 'gold' }, NOW);
    const linhas = [...Array.from({ length: 30 }, () => sale(100_000)), { ...sale(800_000), em: NOW + 1 }];
    prices.ingest({ t: 'market', aba: 'historicoGlobal', seq: 1, linhas }, NOW);
    expect(prices.sales(4, 'gold')).toHaveLength(30);
    const v = captureView(rec({ serverGrade: 4 }), { species: get, prices, now: NOW });
    expect(v.market).toMatchObject({ gold: 100_000, confidence: 'média', note: expect.stringMatching(/aquecimento.*24h.*pelo menos 30/) });
    expect(v.market?.liquidity).toBeUndefined();
  });

  it('shiny se vende em Gemas', () => {
    const prices = new PokemonPriceBook();
    prices.asked(3, { sp: 4, currency: 'orb' }, NOW);
    prices.ingest({ t: 'market', aba: 'historicoGlobal', seq: 3, linhas: [300, 320, 310].map((p) => ({ ...sale(p, { shiny: true }), moeda: 'orb' })) }, NOW);
    const v = captureView(rec({ shiny: true, serverGrade: 6 }), { species: get, prices, now: NOW });
    expect(v.market).toMatchObject({ worth: true, gems: 310 });
    expect(v.market?.gold).toBeUndefined();
  });

  it('fila de preço: só o que pode ir ao Mercado, uma consulta por vez, espaçada, com validade', () => {
    const list: CaptureRecord[] = [rec({ serverGrade: 4 }), rec({ serverGrade: 1 }), rec({ serverGrade: 4.5 }), rec({ shiny: true, level: 3 })];
    const want = capturesToPrice(list, get, NOW);
    expect(want).toEqual([{ sp: 4, name: 'Charmander', currency: 'gold' }, { sp: 4, name: 'Charmander', currency: 'orb' }]);
    const book = new PokemonPriceBook();
    expect(book.next(want, NOW)).toEqual(want[0]);
    book.asked(10, want[0], NOW);
    expect(book.next(want, NOW + 1000)).toBeNull(); // pendente
    book.ingest({ t: 'market', aba: 'historicoGlobal', seq: 10, linhas: [] }, NOW + 2000);
    expect(book.next(want, NOW + 3000)).toBeNull(); // espaço entre consultas
    expect(book.next(want, NOW + PokemonPriceBook.GAP_MS + 1)).toEqual(want[1]);
    expect(book.ingest({ t: 'market', aba: 'historicoGlobal', seq: 999, linhas: [] }, NOW)).toBe(false);
    expect(capturesToPrice([rec({ ts: NOW - 3 * 3_600_000, serverGrade: 5 })], get, NOW)).toEqual([]);
  });
});

describe('drops', () => {
  it('só abate de selvagem e boss; morte do nosso time e safari não contam', () => {
    const drops = [{ itemId: 12, nome: 'Fire Stone', qtd: 2 }, { itemId: 70000 }];
    expect(dropsFromEvent({ k: 'morte', quem: 'selvagem', drops }, items)).toEqual([
      { itemId: 12, name: 'Fire Stone', qty: 2 }, { itemId: 70000, name: 'Bronze Boss Token', qty: 1 },
    ]);
    expect(dropsFromEvent({ k: 'bossMorto', drops }, items)).toHaveLength(2);
    expect(dropsFromEvent({ k: 'morte', quem: 'time', drops }, items)).toEqual([]);
    expect(dropsFromEvent({ k: 'morte', quem: 'selvagem', safari: true, drops }, items)).toEqual([]);
    expect(dropsFromEvent({ k: 'capturado', drops }, items)).toEqual([]);
  });

  it('o mesmo item em 10 min soma e sobe; depois disso vira linha nova; limite', () => {
    let list: DropRecord[] = pushDrops([], [{ itemId: 12, name: 'Fire Stone', qty: 1 }], NOW);
    list = pushDrops(list, [{ itemId: 70000, name: 'Boss', qty: 1 }], NOW + 1000);
    list = pushDrops(list, [{ itemId: 12, name: 'Fire Stone', qty: 2 }], NOW + 2000);
    expect(list.map((d) => [d.itemId, d.qty])).toEqual([[12, 3], [70000, 1]]);
    list = pushDrops(list, [{ itemId: 12, name: 'Fire Stone', qty: 1 }], NOW + 2000 + DROP_MERGE_MS);
    expect(list.map((d) => [d.itemId, d.qty])).toEqual([[12, 1], [12, 3], [70000, 1]]);
    let many: DropRecord[] = [];
    for (let i = 0; i < RECENT_LIMIT + 3; i++) many = pushDrops(many, [{ itemId: i, name: `I${i}`, qty: 1 }], NOW);
    expect(many).toHaveLength(RECENT_LIMIT);
  });

  const ctx = (over: Partial<Parameters<typeof dropWorth>[1]> = {}): Parameters<typeof dropWorth>[1] => ({
    items, tradable: new Set(['12', '70000']), minGold: 100, averages: null,
    report: () => ({ sales7d: 0, median7d: null, liquidity: 'low' }), now: NOW, ...over,
  });
  const drop: DropRecord = { ts: NOW, itemId: 12, name: 'Fire Stone', qty: 3 };

  it('fora do catálogo negociável não vale no Mercado', () => {
    expect(dropWorth({ ...drop, itemId: 13 }, ctx())).toEqual({ worth: false, note: 'não se negocia no Mercado' });
  });

  it('vendas reais (mediana) vêm antes da média do jogo', () => {
    const w = dropWorth(drop, ctx({
      report: () => ({ sales7d: 12, median7d: 4000, liquidity: 'medium', complete: true }),
      averages: { at: NOW, days: 7, items: { 12: { gold: { avg: 9999, units: 50 } } } },
    }));
    expect(w).toMatchObject({ worth: true, gold: 4000, coins: 4000, goldTotal: 12000, confidence: 'alta', liquidity: 'média' });
  });

  it('mostra cobertura parcial sem classificar o drop como pouco líquido', () => {
    const w = dropWorth(drop, ctx({
      report: () => ({ sales7d: 30, median7d: 4000, liquidity: 'low', complete: false, coverageMs: DAY }),
    }));
    expect(w).toMatchObject({ gold: 4000, confidence: 'média', note: expect.stringMatching(/aquecimento.*24h.*pelo menos 30/) });
    expect(w.liquidity).toBeUndefined();
  });

  it('média do jogo quando não há vendas; velha demais não vale; abaixo do mínimo não vale', () => {
    const averages = { at: NOW, days: 7, items: { 12: { gold: { avg: 2500.4, units: 40 }, orb: { avg: 3, units: 2 } } } };
    expect(dropWorth(drop, ctx({ averages }))).toMatchObject({ worth: true, gold: 2500, goldTotal: 7500, gems: 3, confidence: 'alta', liquidity: 'média' });
    expect(dropWorth(drop, ctx({ averages: { ...averages, at: NOW - 7 * 3_600_000 } }))).toEqual({ worth: true, confidence: 'baixa', note: 'negociável; preço ainda não consultado' });
    expect(dropWorth(drop, ctx({ averages, minGold: 3000 }))).toMatchObject({ worth: false });
    expect(dropWorth(drop, ctx({ tradable: null }))).toMatchObject({ worth: false, note: 'sem preço de mercado' });
  });

  it('a view traz raridade, ícone e venda ao NPC só para loot antigo', () => {
    expect(dropView({ ts: NOW, itemId: 70000, name: 'Bronze Boss Token', qty: 1 }, ctx())).toMatchObject({ rarity: 'raro', icon: 'boss_token.png' });
    const stone = dropView(drop, ctx());
    expect(stone).toMatchObject({ rarity: 'incomum', icon: 'fire.png' });
    expect(stone.npcSell).toBeUndefined();
    expect(dropView({ ts: NOW, itemId: 13, name: 'Old Loot', qty: 1 }, ctx())).toMatchObject({ rarity: 'comum', npcSell: 40 });
  });
});

describe('carteira: PvP', () => {
  it('pontos do ranqueado entram como recurso quando há', () => {
    expect(readWallet({ gold: 1, pvp: { pontos: 1450 } }, new Map(), NOW)?.extra).toEqual([{ key: 'pvp', label: 'Pontos PvP (ranqueado)', amount: 1450 }]);
    expect(readWallet({ gold: 1, pvp: { pontos: 0 } }, new Map(), NOW)?.extra).toBeUndefined();
  });
});
