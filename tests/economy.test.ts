import { describe, expect, it } from 'vitest';
import { DEFAULT_ECONOMY, type EconomyConfig, type SpendData } from '../shared/types';
import { ActionGate } from '../electron/automation/gate';
import { SpendLedger } from '../electron/automation/ledger';
import {
  BUY_CONFIRM_MS, BUY_RECONCILE_MS, BUY_RETRY_MS, ConsumptionMeter, EconomyManager, METER_MIN_MS, budgetLeft, dailyCap, freeGoldForProgress,
  minutesLeft, planEssentials, purchaseText, resolveEconomy, restockDue, restockQty, type SupplyNeed,
} from '../electron/automation/economy';
import {
  captureChance, chooseBall, choosePotion, chooseRevive, parseShop, shopBuyMsg, stockOf, vipStatus, type ShopEntry,
} from '../electron/automation/shop';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { MetricsTracker, type Dict } from '../electron/pokeidle/protocol';

const T0 = Date.UTC(2026, 11, 10, 15, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

// Catálogo no formato do welcome (catalogoBolas do welcome público; itens como welcome.itensNossos).
const CATALOGS = {
  catalogoBolas: [
    { id: 1, nome: 'Poke Ball', catchRate: 1, priceGold: 5, compravel: true },
    { id: 2, nome: 'Great Ball', catchRate: 2, priceGold: 20, compravel: true },
    { id: 3, nome: 'Super Ball', catchRate: 3, priceGold: 50, compravel: true },
    { id: 4, nome: 'Ultra Ball', catchRate: 4, priceGold: 130, compravel: true },
    { id: 5, nome: 'Beast Ball', catchRate: 8, compravel: false },
  ],
  itensNossos: [
    { id: 10, name: 'Potion', category: 'heal', npcPrice: 50, healAmount: 20 },
    { id: 11, name: 'Super Potion', category: 'heal', npcPrice: 200, healAmount: 60 },
    { id: 12, name: 'Hyper Potion', category: 'heal', npcPrice: 1200, healAmount: 200 },
    { id: 13, name: 'Full Restore', category: 'heal', npcPrice: 5000, healPct: 1 },
    { id: 20, name: 'Revive', category: 'revive', npcPrice: 300, revivePct: 0.5 },
    { id: 21, name: 'Max Revive', category: 'revive', npcPrice: 1000, revivePct: 1 },
    { id: 30, name: 'Bug Wing', category: 'loot', npcPrice: 10 },
  ],
};

const team = (maxHp: number) => ({ a: { id: 1, slot: 0, maxHp, hp: maxHp }, b: { id: 2, slot: 1, maxHp, hp: maxHp }, c: { id: 3, slot: null, maxHp: 9999 } });

describe('loja do NPC (shop.ts)', () => {
  it('lê bolas e poções/revives do welcome com o preço certo', () => {
    const shop = parseShop(CATALOGS);
    expect(shop.filter((e) => e.category === 'ball').map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
    expect(shop.find((e) => e.id === 5)!.buyable).toBe(false);
    expect(shop.find((e) => e.kind === 'item' && e.id === 11)).toMatchObject({ category: 'heal', price: 200, healAmount: 60 });
    expect(shop.some((e) => e.id === 30)).toBe(false); // loot não é da loja
  });

  it('monta o shop.buy igual ao cliente e respeita o máximo de 9999', () => {
    expect(shopBuyMsg({ kind: 'ball', id: 1 }, 30)).toEqual({ t: 'shop.buy', kind: 'ball', id: 1, qty: 30 });
    expect(shopBuyMsg({ kind: 'item', id: 11 }, 50_000).qty).toBe(9999);
  });

  it('estoque em estado.balls / estado.items e VIP em estado.loja', () => {
    const estado = { balls: { 1: 7 }, items: { 11: 3 }, loja: { vip: true, vipAte: T0 + HOUR } };
    expect(stockOf(estado, { kind: 'ball', id: 1 })).toBe(7);
    expect(stockOf(estado, { kind: 'item', id: 11 })).toBe(3);
    expect(stockOf(estado, { kind: 'item', id: 1 })).toBe(0);
    expect(vipStatus(estado, T0).vip).toBe(true);
    expect(vipStatus(estado, T0 + 2 * HOUR).vip).toBe(false); // expirou
    expect(vipStatus({ loja: { vip: false } }, T0).vip).toBe(false);
  });

  it('poção certa pelo HP do time: a mais barata por HP entre as que curam ≥ 15%', () => {
    const shop = parseShop(CATALOGS);
    // HP 150: Potion cura 13% (fraca); Super cura 60 (3,3 gold/HP); Hyper 150 (8/HP) → Super.
    expect(choosePotion(shop, { pokemons: team(150) })!.entry.name).toBe('Super Potion');
    // HP 100: Potion já cura 20% e sai a 2,5 gold/HP → Potion.
    expect(choosePotion(shop, { pokemons: team(100) })!.entry.name).toBe('Potion');
    // HP 600: Super cura 10%, Hyper 33% (6/HP), Full Restore 100% (8,3/HP) → Hyper.
    expect(choosePotion(shop, { pokemons: team(600) })!.entry.name).toBe('Hyper Potion');
    // HP 50: Potion cura 40% (2,5/HP) → Potion.
    expect(choosePotion(shop, { pokemons: team(50) })!.entry.name).toBe('Potion');
    // Sem time conhecido: a mais barata.
    expect(choosePotion(shop, {})!.entry.name).toBe('Potion');
  });

  it('revive: menor custo por % revivida', () => {
    expect(chooseRevive(parseShop(CATALOGS))!.entry.name).toBe('Revive'); // 600/100% contra 1000/100%
  });

  it('chance de captura igual ao cliente (degrau 20: 0,0075 × cr / 2,8669 × 1,4)', () => {
    expect(captureChance(1, { tetoCaptura: 20 })).toBeCloseTo(0.0075 / 2.8669 * 1.4, 6);
    expect(captureChance(1, { tetoCaptura: 100 })).toBeCloseTo(0.003, 6); // piso
    expect(captureChance(255, {})).toBe(1);
    expect(captureChance(200, { tetoCaptura: 20 })).toBe(0.1); // teto
  });

  it('bola: barata por captura para a Pokédex, a de maior chance para alvo raro', () => {
    const shop = parseShop(CATALOGS);
    const cheap = chooseBall(shop, {}, { name: 'Pidgey', tetoCaptura: 20, goal: 'cheap' })!;
    expect(cheap.ballId).toBe(1);
    expect(cheap.needsBuy).toBe(true);
    expect(cheap.reason).toContain('menor gold por captura para Pidgey');
    const fast = chooseBall(shop, {}, { tetoCaptura: 20, goal: 'fast' })!;
    expect(fast.ballId).toBe(4); // Beast Ball não se compra e não está na mochila
    expect(chooseBall(shop, { balls: { 5: 2 } }, { tetoCaptura: 20, goal: 'fast' })!.ballId).toBe(5);
  });
});

const need = (over: Partial<SupplyNeed> = {}): SupplyNeed => {
  const entry: ShopEntry = { kind: 'item', id: 11, name: 'Super Potion', category: 'heal', price: 200, buyable: true, healAmount: 60 };
  return { role: 'potion', entry, stock: 0, roleStock: 0, min: 20, perHour: null, pick: '', ...over };
};

describe('planejamento (puro)', () => {
  it('reposição devida: acabou, abaixo do mínimo ou vai acabar logo', () => {
    expect(restockDue(need({ roleStock: 0 }), 30)).toBe('o estoque acabou');
    expect(restockDue(need({ roleStock: 5 }), 30)).toContain('abaixo do mínimo (5/20)');
    expect(restockDue(need({ roleStock: 40, perHour: 60 }), 45)).toBe('o estoque ia acabar em 40 min');
    expect(restockDue(need({ roleStock: 400, perHour: 60 }), 30)).toBeNull();
    expect(minutesLeft(30, 60)).toBe(30);
    expect(minutesLeft(30, null)).toBeNull();
  });

  it('quantidade para N horas pelo consumo medido (ou até o mínimo sem amostra)', () => {
    expect(restockQty(need({ roleStock: 0, perHour: null }), 3)).toBe(20);
    expect(restockQty(need({ roleStock: 10, perHour: 30 }), 3)).toBe(80);
  });

  it('teto do dia é % do gold do dia e o orçamento nunca fura a reserva', () => {
    expect(dailyCap(6000, 4000, 40)).toBe(4000);
    expect(budgetLeft({ gold: 10_000, reserve: 1000, capToday: 4000, spentToday: 1000 })).toBe(3000);
    expect(budgetLeft({ gold: 1500, reserve: 1000, capToday: 4000, spentToday: 0 })).toBe(500);
    expect(budgetLeft({ gold: 500, reserve: 1000, capToday: 4000, spentToday: 0 })).toBe(0);
  });

  it('compra o que cabe e explica o que ficou de fora', () => {
    const b = { gold: 3000, reserve: 1000, capToday: 10_000, spentToday: 0 };
    const { orders } = planEssentials([need({ roleStock: 0, perHour: 30 })], b, { hours: 3, lowMinutes: 30 });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ qty: 3, cost: 600 }); // queria 90; cabem 10, mas uma reposição leva no máximo 20% do gold
    const none = planEssentials([need({ roleStock: 0 })], { ...b, gold: 1100 }, { hours: 3, lowMinutes: 30 });
    expect(none.orders).toHaveLength(0);
    expect(none.skipped[0].why).toContain('reserva');
  });

  it('estoque acima da metade do mínimo não compra pingado: espera juntar para um lote', () => {
    // Teto do dia quase no fim: só cabem 2 (400 gold). Com 19/20 espera; com 9/20 (abaixo da metade) compra o que dá.
    const b = { gold: 1e6, reserve: 0, capToday: 400, spentToday: 0 };
    const wait = planEssentials([need({ roleStock: 19, target: 40 })], b, { hours: 3, lowMinutes: 30 });
    expect(wait.orders).toHaveLength(0);
    expect(wait.skipped[0].why).toBe('o orçamento só paga 2 agora; espero juntar para um lote (estoque 19/20)');
    expect(planEssentials([need({ roleStock: 9, target: 40 })], b, { hours: 3, lowMinutes: 30 }).orders[0]).toMatchObject({ qty: 2, cost: 400 });
  });

  it('cura antes de bola, mesmo com a bola mais urgente', () => {
    const ball: ShopEntry = { kind: 'ball', id: 1, name: 'Poke Ball', category: 'ball', price: 5, buyable: true, catchRate: 1 };
    const { orders } = planEssentials(
      [need({ roleStock: 40, perHour: 30 }), need({ role: 'ball', entry: ball, roleStock: 0, min: 50 })],
      { gold: 1e6, reserve: 0, capToday: 1e6, spentToday: 0 }, { hours: 3, lowMinutes: 90 },
    );
    expect(orders.map((o) => o.entry.name)).toEqual(['Super Potion', 'Poke Ball']);
  });

  it('gold livre para progressão desconta os essenciais das próximas horas', () => {
    const b = { gold: 20_000, reserve: 1000, capToday: 50_000, spentToday: 0 };
    expect(freeGoldForProgress([need({ roleStock: 10, perHour: 30 })], b, 3)).toBe(19_000 - 80 * 200);
  });

  it('decisão legível', () => {
    const p = { entry: need().entry, qty: 30, cost: 6000, why: 'o estoque ia acabar em 40 min' };
    expect(purchaseText(p, true)).toBe('comprei 30 Super Potion por 6.000 gold: o estoque ia acabar em 40 min');
  });

  it('Autopilot completo liga as compras, salvo escolha explícita', () => {
    expect(resolveEconomy(undefined, 'manual').enabled).toBe(false);
    expect(resolveEconomy(undefined, 'full').enabled).toBe(true);
    expect(resolveEconomy({ enabled: false }, 'full').enabled).toBe(false);
    expect(resolveEconomy({ enabled: true }, 'meta-rush').enabled).toBe(true);
  });
});

describe('medição de consumo', () => {
  it('conta bola, cura, revive e gold pelos eventos de batalha (regra do contarNaSessao)', () => {
    const m = new ConsumptionMeter();
    m.ingestBattle({ t: 'batalha', ev: [{ k: 'cura', itemId: 11 }, { k: 'bola', ballId: 1 }, { k: 'morte', quem: 'selvagem', ouro: 80, ouroLoot: 20 }, { k: 'morte', quem: 'meu', ouro: 999 }] }, T0);
    expect(m.perHour('item:11', T0 + MIN)).toBeNull(); // pouca amostra
    m.ingestBattle({ t: 'batalha', ev: [{ k: 'cura', itemId: 11 }, { k: 'revive', itemId: 20 }, { k: 'bossMorto', valor: 500 }] }, T0 + 20 * MIN);
    const at = T0 + 30 * MIN;
    expect(m.perHour('item:11', at)).toBeCloseTo(4);
    expect(m.perHour('item:20', at)).toBeCloseTo(2);
    expect(m.perHour('ball:1', at)).toBeCloseTo(2);
    expect(m.goldPerHour(at)).toBeCloseTo(1200);
    expect(METER_MIN_MS).toBe(10 * MIN);
  });
});

function harness(over: Partial<EconomyConfig> = {}, estadoInit: Dict = {}, catalogs = CATALOGS) {
  const clock = { now: T0 };
  const sent: Dict[] = [];
  const logs: string[] = [];
  const gate = new ActionGate({
    now: () => clock.now, rawSend: (m) => { sent.push(m); return true; }, accountPaused: () => false, globalPaused: () => false,
    onHaltChange: () => undefined, log: () => undefined,
  });
  let spend: SpendData | undefined;
  const ledger = new SpendLedger(() => spend, (d) => { spend = d; });
  const st = { estado: { gold: 50_000, balls: {}, items: {}, pokemons: team(150), loja: { vip: true }, automation: { autoPotion: true, potionIds: [10] }, ...estadoInit } as Dict };
  const cfg: EconomyConfig = { ...DEFAULT_ECONOMY, enabled: true, ...over };
  const restart = () => new EconomyManager({
    now: () => clock.now, estado: () => st.estado, catalogs: () => catalogs, config: () => cfg,
    send: (m) => gate.send(m), blockReason: () => gate.blockReason(), noteSuccess: () => gate.noteSuccess(), ledger,
    log: (k, m) => logs.push(`${k}:${m}`), random: () => 0,
  });
  const eco = restart();
  const advance = (ms: number) => { clock.now += ms; eco.tick(); };
  return { clock, sent, logs, ledger, st, cfg, eco, advance, gate, restart };
}

describe('EconomyManager', () => {
  it('compra a poção certa quando acaba (em lote: 2× o mínimo), confirma pelo estado e registra no ledger', () => {
    const h = harness({ minRevives: 0 });
    h.eco.tick(); // agenda a primeira conferência
    h.advance(20_000);
    const buy = h.sent.find((m) => m.t === 'shop.buy' && m.kind === 'item')!;
    expect(buy).toEqual({ t: 'shop.buy', kind: 'item', id: 11, qty: 40 });
    expect(h.eco.view().purchases[0].state).toBe('pending');
    h.st.estado = { ...h.st.estado, items: { 11: 40 }, gold: 42_000 };
    h.advance(1000);
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(8000);
    expect(h.logs.some((l) => l === 'restock:comprei 40 Super Potion por 8.000 gold: o estoque acabou')).toBe(true);
    expect(h.eco.view().purchases[0].state).toBe('ok');
  });

  it.each([[[10, 11, 12], [11, 10, 12]], [[], [11, 13, 12, 10]]])('prioriza a poção na fila %j', (ids, expected) => {
    const h = harness({ minRevives: 0 }, { automation: { autoPotion: true, potionIds: ids } });
    h.eco.tick();
    h.advance(20_000);
    h.st.estado = { ...h.st.estado, items: { 11: 40 }, gold: 42_000 };
    h.advance(1000);
    h.advance(15_000);
    const fix = h.sent.find((m) => m.t === 'auto.set')!;
    expect(fix.potionIds).toEqual(expected);
    expect(fix.autoPotion).toBe(true); // reenvia o resto como está
  });

  it('corrige poção em estoque sem recompra, no máximo a cada 30 segundos', () => {
    const h = harness({ minRevives: 0, minBalls: 0 }, { items: { 11: 100 } });
    h.eco.tick();
    h.advance(20_000);
    h.advance(29_999);
    expect(h.sent.map(m => m.t)).toEqual(['auto.set']);
    h.advance(1);
    expect(h.sent.map(m => m.t)).toEqual(['auto.set', 'auto.set']);
  });

  it('sem compra no meio, não fica alternando a poção da frente (ao vivo: 200 ↔ 201 a cada 30 s)', () => {
    const h = harness({ minRevives: 0, minBalls: 0 }, { items: { 10: 50, 11: 100 } });
    h.eco.tick();
    h.advance(20_000);
    expect(h.sent.map(m => m.t)).toEqual(['auto.set']);
    h.advance(30_000);
    h.advance(5 * 60_000);
    expect(h.sent.map(m => m.t)).toEqual(['auto.set']); // a da frente ainda tem estoque: segura
    h.advance(5 * 60_000);
    expect(h.sent.map(m => m.t)).toEqual(['auto.set', 'auto.set']);
  });

  it('confirma o recibo uma vez e usa o preço pago na loja', () => {
    const h = harness({ minRevives: 0 });
    h.eco.tick();
    h.advance(20_000);
    const receipt = { ev: [{ k: 'compra', qtd: 40, gasto: 6000 }] };
    h.eco.onBattle(receipt);
    h.eco.onBattle(receipt);
    expect(h.eco.view().purchases[0].state).toBe('pending');
    h.st.estado = { ...h.st.estado, items: { 11: 40 }, gold: 44_000 };
    h.advance(1000);
    expect(h.eco.view().purchases[0]).toMatchObject({ state: 'ok', cost: 6000 });
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(6000);
    expect(h.eco.shop().find(e => e.kind === 'item' && e.id === 11)?.price).toBe(150);
  });

  it.each([[10000, 11, 2], [1, 70070, 99]])('isola o estoque da Golden com preço %i', (price, chosen, stock) => {
    const golden = { id: 70070, name: 'Golden Potion', category: 'heal', npcPrice: price, healPct: 1 };
    const h = harness({}, { items: { 10: 2, 70070: 99 } }, { ...CATALOGS, itensNossos: [...CATALOGS.itensNossos, golden] });
    expect(h.eco.needs().find(n => n.role === 'potion')).toMatchObject({ entry: { id: chosen }, roleStock: stock });
  });

  it('sem confirmação, mantém a reserva no teto e só repete depois da espera', () => {
    const h = harness({ minRevives: 0, minBalls: 0 });
    h.eco.tick();
    h.advance(20_000);
    expect(h.sent.filter((m) => m.t === 'shop.buy')).toHaveLength(1);
    h.advance(BUY_CONFIRM_MS + 1000);
    h.eco.reset();
    expect(h.logs.some((l) => l.startsWith('warn:economia: não comprei 40 Super Potion: o jogo não confirmou'))).toBe(true);
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(8000);
    expect(h.ledger.shopIntent()).toBeUndefined();
    h.advance(60_000);
    expect(h.sent.filter((m) => m.t === 'shop.buy')).toHaveLength(1);
    h.advance(BUY_RETRY_MS);
    expect(h.sent.filter((m) => m.t === 'shop.buy')).toHaveLength(2);
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(16_000);
  });

  it('ouro subindo por abates não impede confirmar pela entrega completa', () => {
    const h = harness({ minRevives: 0, minBalls: 0 });
    h.eco.tick();
    h.advance(20_000);
    h.st.estado = { ...h.st.estado, items: { 11: 38 }, gold: 50_900 };
    h.eco.onBattle({ ev: [{ k: 'cura', itemId: 11 }, { k: 'cura', itemId: 11 }] });
    h.advance(1000);
    expect(h.eco.view().purchases[0].state).toBe('ok');
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(8000);
  });

  it('entrega parcial ou recibo sem estoque seguram a compra até conciliar, sem nova ordem', () => {
    const h = harness({ minRevives: 0, minBalls: 0 });
    h.eco.tick();
    h.advance(20_000);
    h.st.estado = { ...h.st.estado, items: { 11: 3 } };
    h.advance(BUY_CONFIRM_MS + 1000);
    expect(h.eco.view().purchases[0].state).toBe('pending');
    expect(h.eco.view().status).toContain('Compra incerta');
    h.advance(5 * 60_000);
    expect(h.sent.filter((m) => m.t === 'shop.buy')).toHaveLength(1);
    h.advance(BUY_RECONCILE_MS);
    expect(h.eco.view().purchases[0].state).toBe('ok');
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(8000);
  });

  it('recusa explícita do jogo libera a reserva', () => {
    const h = harness({ minRevives: 0, minBalls: 0 });
    h.eco.tick();
    h.advance(20_000);
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(8000);
    expect(h.eco.onError({ chave: 'outro.modulo', msg: 'x' })).toBe(false);
    expect(h.eco.onError({ chave: 'shop.semOuro', msg: 'Ouro insuficiente' })).toBe(true);
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(0);
    expect(h.ledger.shopIntent()).toBeUndefined();
  });

  it('reserva no dia da ordem e reconcilia recibo, consumo e bolsa depois da meia-noite BRT', () => {
    const h = harness({ minRevives: 0 });
    h.clock.now = Date.parse('2026-12-11T02:59:35Z');
    h.eco.tick();
    h.advance(20_000);
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(8000);
    const online = h.restart();
    h.clock.now += 60_000;
    h.st.estado = { ...h.st.estado, gold: 42000, items: { 11: 1 } };
    online.tick();
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(0);
    expect(h.ledger.shopIntent()).toBeDefined();
    online.onBattle({ ev: [{ k: 'compra', qtd: 40, gasto: 8000 }, { k: 'cura', itemId: 11 }] });
    const next = h.restart();
    next.tick();
    expect(h.ledger.shopIntent()).toBeDefined();
    h.st.estado.items = { 11: 39 };
    next.tick();
    expect(h.ledger.shopIntent()).toBeUndefined();
    expect(h.ledger.used('economyGold', h.clock.now)).toBe(0);
    expect(h.sent.filter(m => m.t === 'shop.buy')).toHaveLength(1);
  });

  it('recusa do jogo logo depois do envio vai para a compra pendente', () => {
    const h = harness({ minRevives: 0 });
    h.eco.tick();
    h.advance(20_000);
    expect(h.eco.onError({ chave: 'shop.semOuro', msg: 'Ouro insuficiente' })).toBe(true);
    expect(h.eco.view().purchases[0].state).toBe('failed');
  });

  it('nunca fura a reserva nem o teto do dia; com pouco gold, a poção barata no lugar de ficar sem', () => {
    const h = harness({ minReserve: 1000, dailyCapPct: 40, minBalls: 0 }, { gold: 1040 });
    h.eco.tick();
    h.advance(20_000);
    expect(h.sent.filter((m) => m.t === 'shop.buy')).toHaveLength(0);
    expect(h.eco.view().status).toContain('Sem gold para repor');
    const short = harness({ minReserve: 1000, dailyCapPct: 40, minBalls: 0, minRevives: 0 }, { gold: 1100 });
    short.eco.tick();
    short.advance(20_000);
    // 100 de gold acima da reserva não pagam uma Super Potion (200): 2 Potion (50) para não ficar sem.
    expect(short.sent.find((m) => m.t === 'shop.buy')).toEqual({ t: 'shop.buy', kind: 'item', id: 10, qty: 2 });
    expect(short.eco.view().purchases[0].text).toContain('Potion (mais barata) para não ficar sem');
    const h2 = harness({ minReserve: 0, dailyCapPct: 1, minRevives: 0 }, { gold: 50_000 });
    h2.eco.tick();
    h2.advance(20_000);
    const buy = h2.sent.find((m) => m.t === 'shop.buy')!;
    const price = { 10: 50, 11: 200 }[buy.id as 10 | 11];
    expect((buy.qty as number) * price).toBeLessThanOrEqual(500);
  });

  it('desligada não compra; parada pelo gate (2FA) também não', () => {
    const h = harness({ enabled: false });
    h.eco.tick();
    h.advance(60_000);
    expect(h.sent).toHaveLength(0);
    const h2 = harness();
    h2.gate.halt('o jogo pediu o código 2FA');
    h2.eco.tick();
    h2.advance(60_000);
    expect(h2.sent).toHaveLength(0);
    expect(h2.eco.view().status).toContain('2FA');
  });

  it('repõe a bola do auto-ball do jogo', () => {
    const h = harness({ minPotions: 0, minRevives: 0 }, { automation: { autoBallAteCapturar: true, ballIds: [1] } });
    h.eco.tick();
    h.advance(20_000);
    expect(h.sent.find((m) => m.t === 'shop.buy')).toEqual({ t: 'shop.buy', kind: 'ball', id: 1, qty: 100 }); // lote: 2× o mínimo
  });

  it('API da Progressão: gold livre, pedido com justificativa e captura por VIP ou arremesso', () => {
    const h = harness({ minPotions: 0, minRevives: 0, minBalls: 0 }, { items: {}, automation: { autoPotion: true, autoBallSemParar: false, ballIds: [] } });
    expect(h.eco.freeGold()).toBe(20_000); // teto: 40% de 50.000 (a reserva de 1.000 não aperta)
    const ok = h.eco.requestPurchase({ kind: 'ball', id: 2, qty: 100, reason: 'capturar Pidgey', by: 'Progressão' });
    expect(ok.ok).toBe(true);
    expect(h.eco.requestPurchase({ kind: 'ball', id: 5, qty: 1, reason: 'x' }).ok).toBe(false); // Beast Ball não se compra
    h.eco.tick();
    h.advance(20_000);
    expect(h.sent.find((m) => m.t === 'shop.buy')).toEqual({ t: 'shop.buy', kind: 'ball', id: 2, qty: 100 });

    const vip = h.eco.captureSetup({ name: 'Rattata', tetoCaptura: 20 });
    expect(vip.mode).toBe('auto-ball');
    if (vip.mode === 'auto-ball') expect(vip.msg).toMatchObject({ t: 'auto.set', autoBallAteCapturar: true, autoBallSemParar: false, ballIds: [1], autoPotion: true });

    h.st.estado = { ...h.st.estado, loja: { vip: true, vipAte: T0 - 1 } };
    const manual = h.eco.captureSetup({ name: 'Rattata', tetoCaptura: 20 });
    expect(manual.mode).toBe('throw');
    if (manual.mode === 'throw') expect(manual.msg(3)).toEqual({ t: 'ball.throw', ballId: 1, slot: 3 });
  });

  it('adaptador ProgressionEconomy: bola por alvo e pedidos fora do gold ficam registrados', () => {
    const h = harness();
    const pe = h.eco.forProgression();
    expect(pe.ballFor({ pokeId: 16, name: 'Pidgey', huntLevel: 1 })).toBe(1);
    pe.request({ kind: 'boost', reason: 'XP' });
    pe.request({ kind: 'boost', reason: 'XP' });
    expect(h.logs.filter((l) => l.includes('boost custa diamante'))).toHaveLength(1);
  });
});

describe('engine cede o reestoque à Economia', () => {
  it('Outland Farm não compra quando a Economia está ligada', () => {
    const sent: Dict[] = [];
    const engine = new AutopilotEngine({
      send: (m) => { sent.push(m); return true; }, now: () => T0, getEstado: () => ({ pokemons: {}, dex: {}, level: 50, potion: 0 }),
      getCatalogs: () => ({ outlandTiers: [{ tier: 1, nivel: 1 }], lojaProdutos: [{ id: 1, nome: 'Potion', preco: 10 }] }),
      metrics: new MetricsTracker(), log: () => undefined, economyOwnsRestock: () => true,
    }, { ...DEFAULT_AUTOPILOT, mode: 'outland-farm', autoRestock: { ...DEFAULT_AUTOPILOT.autoRestock, enabled: true } });
    engine.tick();
    expect(sent.some((m) => m.t === 'shop.buy')).toBe(false);
  });
});

describe('limites de reposição (ajuste ao vivo)', () => {
  it('prefere a poção pequena e barata quando ela cura ≥15% do HP do time', async () => {
    const { choosePotion } = await import('../electron/automation/shop');
    const shop = [
      { kind: 'item' as const, id: 1, name: 'Potion', category: 'heal' as const, price: 10, buyable: true, healAmount: 30 },
      { kind: 'item' as const, id: 70070, name: 'Golden Potion', category: 'heal' as const, price: 2500, buyable: true, healPct: 0.5 },
    ];
    const estado = { pokemons: { a: { slot: 0, maxHp: 150 } } };
    expect(choosePotion(shop, estado)?.entry.name).toBe('Potion');
  });

  it('uma reposição sozinha não passa de 20% do gold atual', async () => {
    const { planEssentials, MAX_ORDER_SHARE } = await import('../electron/automation/economy');
    const entry = { kind: 'item' as const, id: 70070, name: 'Golden Potion', category: 'heal' as const, price: 2500, buyable: true, healPct: 0.5 };
    const need = { role: 'potion', entry, stock: 0, roleStock: 0, min: 20, perHour: null, reason: 'teste' } as unknown as Parameters<typeof planEssentials>[0][number];
    const budget = { gold: 125_000, reserve: 1000, capToday: 50_000, spentToday: 0 };
    const { orders } = planEssentials([need], budget, { hours: 3, lowMinutes: 30 });
    expect(orders[0].cost).toBeLessThanOrEqual(budget.gold * MAX_ORDER_SHARE);
    expect(orders[0].qty).toBe(10);
  });
});
