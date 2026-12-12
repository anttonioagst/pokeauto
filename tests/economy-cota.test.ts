// Teto diário, prioridade e Golden Potion com números vistos ao vivo em 11/12/2026 (events.ndjson):
// - treinador-beta: ~300 mil parados, teto de 40% batido, 6 Small Potion por minuto e Revive em 3/5 esperando lote;
// - treinador-demo: Golden Potion (2.500) escolhida para time fraco, Revive zerado antes da queda em Vulpix Nv 20;
// - avisos "teto do dia atingido" repetidos a cada rodada (59× Golden, 27× Revive em 12 h).
import { describe, expect, it } from 'vitest';
import { DEFAULT_ECONOMY, type EconomyConfig, type SpendData } from '../shared/types';
import { ActionGate } from '../electron/automation/gate';
import { SpendLedger, nextSpendDayAt } from '../electron/automation/ledger';
import { EconomyManager, type SupplyNeed, essentialCap, dailyCap, planEssentials } from '../electron/automation/economy';
import { type ShopEntry, parseShop } from '../electron/automation/shop';
import { assessTeam, decidePotion, type TeamHp } from '../electron/automation/supply-brain';
import type { Dict } from '../electron/pokeidle/protocol';

const T0 = Date.UTC(2026, 11, 11, 15, 0); // 12:00 em Brasília
const MIN = 60_000;

// Catálogo real da loja (items-base.json) + a Golden do welcome.
const CATALOGS = {
  catalogoBolas: [{ id: 1, nome: 'Poke Ball', catchRate: 1, priceGold: 5, compravel: true }],
  itensNossos: [
    { id: 200, name: 'Small Potion', category: 'heal', npcPrice: 50, healAmount: 60 },
    { id: 201, name: 'Great Potion', category: 'heal', npcPrice: 150, healAmount: 150 },
    { id: 202, name: 'Ultra Potion', category: 'heal', npcPrice: 400, healAmount: 400 },
    { id: 203, name: 'Hyper Potion', category: 'heal', npcPrice: 800, healAmount: 1000 },
    { id: 204, name: 'Ultimate Potion', category: 'heal', npcPrice: 1500, healAmount: 3000 },
    { id: 70070, name: 'Golden Potion', category: 'heal', npcPrice: 2500, healPct: 1 },
    { id: 205, name: 'Revive', category: 'revive', npcPrice: 600, revivePct: 0.5 },
    { id: 206, name: 'Max Revive', category: 'revive', npcPrice: 2500, revivePct: 1 },
  ],
};
const shop = parseShop(CATALOGS);
const item = (id: number) => shop.find((e) => e.kind === 'item' && e.id === id)!;
const team = (maxHp: number): TeamHp => ({ maxHp, name: 'Squirtle', avgMaxHp: maxHp, count: 1, threshold: 0.3 });
const okHealth = assessTeam({ wipesPerHour: 0, faintsPerHour: 0, recentWipes: 0 });

const need = (over: Partial<SupplyNeed>): SupplyNeed => ({
  role: 'potion', entry: item(201), stock: 0, roleStock: 0, min: 20, perHour: null, pick: 'teste', fallback: item(200), ...over,
});

describe('Golden Potion: só com papel claro e se couber', () => {
  it('time fraco com dano medido alto: fica na comum (a Golden não cura mais que o HP que falta)', () => {
    // HP 400, limiar 30%: cabem 280 por uso. Ultra/Hyper/Ultimate/Golden todas aproveitam 280; a Golden custa 6× a Ultra.
    const d = decidePotion(shop, team(400), { dmgPerKill: 900, dmgMeasured: true, health: okHealth, premiumBudget: 1e9, premiumLot: 40 })!;
    expect(d.entry.name).not.toBe('Golden Potion');
    expect(d.fallback?.name).toBe('Small Potion');
  });

  it('time forte com dano acima de qualquer comum: Golden só se o lote couber', () => {
    // HP 10.000: Ultimate cura 3.000; Golden aproveita 7.000 (2,3×). Lote de 40 = 100 mil.
    const rich = decidePotion(shop, team(10_000), { dmgPerKill: 8000, dmgMeasured: true, health: okHealth, premiumBudget: 150_000, premiumLot: 40 })!;
    expect(rich.entry.name).toBe('Golden Potion');
    expect(rich.reason).toContain('o lote cabe no orçamento');
    const poor = decidePotion(shop, team(10_000), { dmgPerKill: 8000, dmgMeasured: true, health: okHealth, premiumBudget: 50_000, premiumLot: 40 })!;
    expect(poor.entry.name).toBe('Ultimate Potion');
    expect(poor.reason).toContain('Golden Potion curaria mais, mas o lote (100.000 gold) não cabe no orçamento');
  });

  it('sem dano medido nunca vai para a Golden', () => {
    expect(decidePotion(shop, team(10_000), { dmgPerKill: null, health: okHealth })!.entry.name).not.toBe('Golden Potion');
  });
});

describe('teto do dia contra o ouro/h real', () => {
  it('fôlego da cura e do revive: teto + 30 pontos; teto 0 continua desligado', () => {
    expect(dailyCap(300_000, 200_000, 40)).toBe(200_000);
    expect(essentialCap(300_000, 200_000, 40)).toBe(350_000);
    expect(essentialCap(300_000, 200_000, 0)).toBe(0);
    expect(essentialCap(300_000, 200_000, 90)).toBe(500_000);
  });

  it('conta presa no teto (treinador-beta): revive primeiro, poção pelo fôlego em lote, bola espera', () => {
    // gold 300 mil, gasto hoje 201 mil → teto 200,4 mil (batido), fôlego até 350,7 mil. Consumo ~290 poções/h.
    const ball: ShopEntry = { kind: 'ball', id: 1, name: 'Poke Ball', category: 'ball', price: 5, buyable: true, catchRate: 1 };
    const budget = { gold: 300_000, reserve: 1000, capToday: dailyCap(300_000, 201_000, 40), spentToday: 201_000, essentialCap: essentialCap(300_000, 201_000, 40) };
    const { orders, skipped } = planEssentials([
      need({ roleStock: 92, perHour: 290 }),
      need({ role: 'revive', entry: item(205), roleStock: 3, min: 5, perHour: 2, fallback: null }),
      need({ role: 'ball', entry: ball, roleStock: 10, min: 50, perHour: 100, fallback: null }),
    ], budget, { hours: 3, lowMinutes: 30 });
    expect(orders.map((o) => o.entry.name)).toEqual(['Revive', 'Great Potion']);
    // Revive até o mínimo; poção até meia hora de consumo (145), não as 3 h (870): 53 Great de uma vez, não 6 Small/min.
    expect(orders[0].qty).toBe(2);
    expect(orders[1].qty).toBe(145 - 92);
    expect(orders[1].why).toContain('cura e revive mínimos seguem até 350.700');
    expect(skipped).toEqual([{ name: 'Poke Ball', why: 'teto do dia (200.400) atingido', cap: true }]);
  });

  it('conta pobre (pouco ouro): revive abaixo do mínimo compra mesmo sem lote, antes de poção cara', () => {
    // gold 2.300, reserva 1.000: 1.300 livres. Revive 3/5 (antes: "espero juntar para um lote").
    const budget = { gold: 2300, reserve: 1000, capToday: 5000, spentToday: 0, essentialCap: 8000 };
    const { orders } = planEssentials([
      need({ entry: item(202), roleStock: 15, perHour: 40, fallback: item(200) }),
      need({ role: 'revive', entry: item(205), roleStock: 3, min: 5, perHour: 1, fallback: null }),
    ], budget, { hours: 3, lowMinutes: 30 });
    // A fatia de 20% por pedido (460 gold) não barra o revive até o mínimo.
    expect(orders[0]).toMatchObject({ entry: { name: 'Revive' }, qty: 2, cost: 1200 });
    expect(orders.reduce((s, o) => s + o.cost, 0)).toBeLessThanOrEqual(1300);
  });

  it('conta rica: compra o lote de 3 h normalmente, sem fôlego', () => {
    const budget = { gold: 2_000_000, reserve: 1000, capToday: 800_000, spentToday: 50_000, essentialCap: 1_400_000 };
    const { orders } = planEssentials([need({ roleStock: 10, perHour: 60 })], budget, { hours: 3, lowMinutes: 30 });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ entry: { name: 'Great Potion' }, qty: 170 });
    expect(orders[0].why).not.toContain('teto do dia');
  });
});

function harness(over: Partial<EconomyConfig>, estadoInit: Dict, spendInit?: SpendData) {
  const clock = { now: T0 };
  const sent: Dict[] = [];
  const logs: string[] = [];
  const gate = new ActionGate({
    now: () => clock.now, rawSend: (m) => { sent.push(m); return true; }, accountPaused: () => false, globalPaused: () => false,
    onHaltChange: () => undefined, log: () => undefined,
  });
  let spend: SpendData | undefined = spendInit;
  const ledger = new SpendLedger(() => spend, (d) => { spend = d; });
  const st = { estado: { gold: 50_000, balls: {}, items: {}, pokemons: { a: { id: 1, slot: 0, maxHp: 150 } }, loja: { vip: true }, automation: { autoPotion: true, potionIds: [201] }, ...estadoInit } as Dict };
  const cfg: EconomyConfig = { ...DEFAULT_ECONOMY, enabled: true, ...over };
  const eco = new EconomyManager({
    now: () => clock.now, estado: () => st.estado, catalogs: () => CATALOGS, config: () => cfg,
    send: (m) => gate.send(m), blockReason: () => gate.blockReason(), noteSuccess: () => gate.noteSuccess(), ledger,
    log: (k, m) => logs.push(`${k}:${m}`), random: () => 0,
  });
  return { clock, sent, logs, st, eco, ledger, advance: (ms: number) => { clock.now += ms; eco.tick(); } };
}

describe('aviso do teto: uma vez por item por dia, e a UI mostra quando renova', () => {
  it('teto e fôlego batidos: um aviso só em 3 h de rodadas; volta no dia seguinte', () => {
    // gold 50 mil, gasto hoje 200 mil → teto 100 mil e fôlego 175 mil, os dois batidos.
    const h = harness({ minBalls: 0 }, { items: {} }, {
      day: '2026-12-11', sniperGold: 0, restockGold: 0, marketGold: 0, listings: 0, raidId: '', raidTokens: 0, economyGold: 200_000,
    });
    h.eco.tick();
    for (let i = 0; i < 180; i++) h.advance(MIN);
    const capLogs = h.logs.filter((l) => l.includes('teto do dia'));
    expect(capLogs).toHaveLength(1);
    expect(capLogs[0]).toContain('não compro Revive, Small Potion até a virada do dia (00:00 de Brasília');
    expect(h.sent.filter((m) => m.t === 'shop.buy')).toHaveLength(0);
    const v = h.eco.view();
    expect(v.capResetsAt).toBe(Date.UTC(2026, 11, 12, 3, 0));
    expect(v.capHeld).toEqual(['Revive', 'Small Potion']);
    expect(v.essentialCapToday).toBe(175_000);
    expect(v.status).toContain('teto do dia atingido (200.000 de 100.000)');
    // Virou o dia: gasto zera, teto volta e a compra sai.
    h.clock.now = Date.UTC(2026, 11, 12, 3, 1);
    h.advance(MIN);
    expect(h.sent.some((m) => m.t === 'shop.buy')).toBe(true);
  });

  it('virada do dia de gasto é a meia-noite de Brasília', () => {
    expect(nextSpendDayAt(T0)).toBe(Date.UTC(2026, 11, 12, 3, 0));
    expect(nextSpendDayAt(Date.UTC(2026, 11, 12, 2, 59))).toBe(Date.UTC(2026, 11, 12, 3, 0));
    expect(nextSpendDayAt(Date.UTC(2026, 11, 12, 3, 0))).toBe(Date.UTC(2026, 11, 13, 3, 0));
  });
});

describe('lista de poções do jogo não fica trocando', () => {
  it('alternativa barata comprada entra na lista atrás da escolhida, sem auto.set a cada minuto', () => {
    // HP 500: a Great (150 HP a 1 gold/HP) é a escolhida. 1.100 de gold, reserva 1.000: só paga Small Potion.
    // A Great ainda tem 5 na mochila. O jogo aplica cada auto.set no estado, como no app real.
    const h = harness({ minRevives: 0, minBalls: 0 }, {
      gold: 1100, items: { 201: 5 }, pokemons: { a: { id: 1, slot: 0, maxHp: 500 } }, automation: { autoPotion: true, potionIds: [201] },
    });
    const apply = () => {
      const set = [...h.sent].reverse().find((m) => m.t === 'auto.set');
      if (set) h.st.estado = { ...h.st.estado, automation: { ...(h.st.estado.automation as Dict), potionIds: set.potionIds } };
    };
    h.eco.tick();
    h.advance(20_000);
    expect(h.sent.find((m) => m.t === 'shop.buy')).toMatchObject({ id: 200, qty: 2 });
    h.st.estado = { ...h.st.estado, gold: 1000, items: { 200: 2, 201: 5 } };
    for (let i = 0; i < 10; i++) { h.advance(MIN); apply(); }
    const sets = h.sent.filter((m) => m.t === 'auto.set');
    expect(sets).toHaveLength(1);
    expect(sets[0].potionIds).toEqual([201, 200]);
  });
});

describe('alerta "time caindo" decai com blocos limpos', () => {
  it('um nocaute seguido de 10+ min e 10+ abates limpos volta para apertado', () => {
    const base = { wipesPerHour: 2, faintsPerHour: 0, recentWipes: 1 };
    expect(assessTeam({ ...base, minutesSinceWipe: 4, killsSinceWipe: 20 }).level).toBe('struggling');
    expect(assessTeam({ ...base, minutesSinceWipe: 12, killsSinceWipe: 3 }).level).toBe('struggling');
    const back = assessTeam({ ...base, minutesSinceWipe: 12, killsSinceWipe: 25 });
    expect(back.level).toBe('pressed');
    expect(back.text).toContain('25 abates em 12 min sem ir ao Centro');
  });

  it('pelo medidor: nocaute, depois abates limpos', () => {
    const h = harness({}, {});
    const kill = () => h.eco.onBattle({ ev: [{ k: 'morte', quem: 'selvagem', ouro: 10 }] });
    for (let i = 0; i < 15; i++) { kill(); h.clock.now += MIN; }
    h.eco.onBattle({ ev: [{ k: 'centro', motivo: 'morte' }] });
    h.clock.now += 2 * MIN;
    expect(h.eco.teamHealth().level).toBe('struggling');
    for (let i = 0; i < 12; i++) { h.clock.now += MIN; kill(); }
    expect(h.eco.teamHealth().level).toBe('pressed');
  });
});
