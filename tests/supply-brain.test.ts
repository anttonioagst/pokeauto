import { describe, expect, it } from 'vitest';
import { DEFAULT_ECONOMY, type EconomyConfig, type SpendData } from '../shared/types';
import { ActionGate } from '../electron/automation/gate';
import { SpendLedger } from '../electron/automation/ledger';
import { ConsumptionMeter, type EconomyDeps, EconomyManager, restockQty } from '../electron/automation/economy';
import { captureCaps } from '../electron/automation/capture-stage';
import { parseShop } from '../electron/automation/shop';
import {
  assessTeam, chanceIn, damagePerKill, decideBall, decidePotion, decideRevive, readTeamHp, scorePotions, stockTarget, throwsFor,
  type CombatRates, type TeamHp,
} from '../electron/automation/supply-brain';
import { AutopilotEngine, DEFAULT_AUTOPILOT, easierLevel } from '../electron/autopilot/engine';
import { MetricsTracker, type Dict } from '../electron/pokeidle/protocol';

const T0 = Date.UTC(2026, 11, 11, 15, 0);
const MIN = 60_000;

// Catálogo no formato do welcome. Golden Potion (70070) a 2.500 cura 50% — a que a conta fraca comprava.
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
    { id: 70070, name: 'Golden Potion', category: 'heal', npcPrice: 2500, healPct: 0.5 },
    { id: 20, name: 'Revive', category: 'revive', npcPrice: 300, revivePct: 0.1 },
    { id: 21, name: 'Max Revive', category: 'revive', npcPrice: 1000, revivePct: 1 },
  ],
};
const shop = parseShop(CATALOGS);

const team = (maxHp: number, threshold = 0.3): TeamHp => ({ maxHp, name: 'Charmander', avgMaxHp: maxHp, count: 1, threshold });
const rates = (over: Partial<CombatRates> = {}): CombatRates => ({
  killsPerHour: null, faintsPerHour: null, wipesPerHour: null, recentWipes: 0, potionUses: {}, revivesPerHour: null, goldPerHour: null, ...over,
});
const ok = assessTeam(rates({ wipesPerHour: 0, faintsPerHour: 0 }));

describe('poção: custo por HP aproveitado', () => {
  it('HP baixo: a poção barata; a grande jogaria cura fora (overheal)', () => {
    const d = decidePotion(shop, team(100), { dmgPerKill: null, health: ok })!;
    expect(d.entry.name).toBe('Potion'); // 20 HP por 50 = 2,5 gold/HP
    const golden = d.scores.find((s) => s.entry.name === 'Golden Potion')!;
    expect(golden.useful).toBe(50);
    expect(golden.costPerHp).toBe(50); // 2.500 por 50 HP
    expect(d.reason).toContain('2,5 gold/HP');
    expect(d.reason).toContain('Charmander');
  });

  it('o limiar do auto do jogo decide o desperdício: com 80%, só cabem 20% do HP por uso', () => {
    const s = scorePotions(shop, team(1000, 0.8), null);
    expect(s.find((x) => x.entry.name === 'Golden Potion')!.useful).toBeCloseTo(200);
    expect(s.find((x) => x.entry.name === 'Golden Potion')!.waste).toBeCloseTo(0.6);
  });

  it('HP alto e dano alto medido: a poção maior', () => {
    // HP 2.000: Potion/Super/Hyper curam 1%, 3%, 10% (não dão conta); Golden cura 1.000 (1.400 cabem) a 2,5 gold/HP.
    const d = decidePotion(shop, team(2000), { dmgPerKill: 900, health: ok })!;
    expect(d.entry.name).toBe('Golden Potion');
    expect(d.reason).toContain('~900 HP por abate');
  });

  it('logo depois de abrir (sem dano medido) não cai na Golden só porque as baratas curam menos de 15%', () => {
    // HP 500: piso 75. Super (60) não chega; Hyper (6 gold/HP) e Golden (10 gold/HP) passam de 2× o melhor (Potion, 2,5).
    const d = decidePotion(shop, team(500), { dmgPerKill: null, health: ok })!;
    expect(d.entry.name).toBe('Potion');
    expect(d.reason).toContain('ainda sem dano medido: menor custo por HP aproveitado (2,5 gold/HP');
    // Com o dano medido pedindo 150 HP por abate, a Hyper.
    expect(decidePotion(shop, team(500), { dmgPerKill: 150, dmgMeasured: true, health: ok })!.entry.name).toBe('Hyper Potion');
  });

  it('dano só estimado (um desmaio vira HP cheio) não escala para a Golden', () => {
    // Visto ao vivo: depois de uma ida ao Centro, a estimativa deu ~900 HP por abate e a "que mais cura" era a Golden.
    const est = decidePotion(shop, team(500), { dmgPerKill: 900, dmgMeasured: false, health: ok })!;
    expect(est.entry.name).toBe('Potion');
    expect(est.reason).toContain('vem quase todo de desmaios');
    // Medido nos golpes, o mesmo número leva à que mais cura entre as comuns: a Golden curaria 250 contra 200 da
    // Hyper (1,25×, abaixo de 1,5×) pelo dobro do preço, então não tem papel.
    expect(decidePotion(shop, team(500), { dmgPerKill: 900, dmgMeasured: true, health: ok })!.entry.name).toBe('Hyper Potion');
  });

  it('dano medido pede cura maior que 15% do HP: sobe da Super para a Hyper', () => {
    expect(decidePotion(shop, team(300), { dmgPerKill: null, health: ok })!.entry.name).toBe('Super Potion'); // 60 = 20%
    expect(decidePotion(shop, team(300), { dmgPerKill: 150, health: ok })!.entry.name).toBe('Hyper Potion');
  });

  it('time fraco (caindo no Centro): a mais barata que rende, mesmo com HP alto', () => {
    const struggling = assessTeam(rates({ wipesPerHour: 40, recentWipes: 6 }));
    expect(struggling.level).toBe('struggling');
    expect(struggling.text).toContain('a cada ~2 min');
    const d = decidePotion(shop, team(2000), { dmgPerKill: 900, health: struggling })!;
    // Com o time aguentando seria a Golden (2,5 gold/HP com 1.400 HP aproveitados). Caindo, a mais barata por unidade
    // entre as que ficam até 2× o melhor gold/HP: Potion, também 2,5 gold/HP (os 20 HP cabem inteiros).
    expect(d.entry.name).toBe('Potion');
    expect(d.reason).toContain('poção grande não segura a luta');
  });

  it('dano por abate medido: curas aproveitadas mais um HP cheio por desmaio', () => {
    const r = rates({ killsPerHour: 100, faintsPerHour: 2, potionUses: { 11: 50 } });
    // 50 Super × 60 HP + 2 desmaios × 300 HP = 3.600 HP/h em 100 abates.
    expect(damagePerKill(shop, team(300), r)).toBeCloseTo(36);
  });

  it('lê HP do pokémon em campo e o limiar do jogo do estado', () => {
    const estado: Dict = {
      activeId: 7, automation: { hpLimiar: 0.5 },
      pokemons: { a: { id: 7, slot: 0, maxHp: 240, nome: 'Charmander' }, b: { id: 8, slot: 1, maxHp: 60 }, c: { id: 9, slot: null, maxHp: 9000 } },
    };
    expect(readTeamHp(estado)).toMatchObject({ maxHp: 240, name: 'Charmander', avgMaxHp: 150, count: 2, threshold: 0.5 });
    expect(readTeamHp({}).threshold).toBe(0.3);
  });
});

describe('revive pelos desmaios medidos', () => {
  it('time aguentando: menor custo por % revivida; caindo: o mais barato', () => {
    expect(decideRevive(shop, { health: ok, revivesPerHour: 3 })!.entry.name).toBe('Max Revive'); // 1.000/100% contra 300/10%
    const struggling = assessTeam(rates({ recentWipes: 4 }));
    const d = decideRevive(shop, { health: struggling, revivesPerHour: 3 })!;
    expect(d.entry.name).toBe('Revive');
    expect(d.reason).toContain('só adia o nocaute');
  });
});

describe('pokébola: custo por captura esperada', () => {
  it('alvo comum: a mais barata por captura', () => {
    const d = decideBall(shop, {}, { name: 'Rattata', tetoCaptura: 20, value: 'low', corpsesPerHour: 600 })!;
    expect(d.name).toBe('Poke Ball');
    expect(d.reason).toContain('alvo comum para Rattata');
  });

  it('alvo da Pokédex com poucos corpos na janela: a bola melhor', () => {
    // 300 abates/h × 30 min = 150 corpos. Última evolução (degrau 100): Poke 0,30% → 36%; Ultra 0,94% → 76%; nenhuma chega a 80% → Ultra.
    const rare = decideBall(shop, {}, { name: 'Charizard', tetoCaptura: 100, value: 'high', corpsesPerHour: 300, windowMinutes: 30 })!;
    expect(rare.name).toBe('Ultra Ball');
    // 1º de três (degrau 20): Great 0,73% → 67%, Super 1,10% → 81% → Super (a mais barata que chega a 80%).
    const mid = decideBall(shop, {}, { name: 'Charmander', tetoCaptura: 20, value: 'high', corpsesPerHour: 300, windowMinutes: 30 })!;
    expect(mid.name).toBe('Super Ball');
    expect(mid.reason).toMatch(/81% de chance de capturar na janela \(150 corpos em 30 min/);
    // Com muitos corpos (1.200/h → 600 na janela), a Poke Ball já passa de 80%.
    expect(decideBall(shop, {}, { name: 'Charmander', tetoCaptura: 20, value: 'high', corpsesPerHour: 1200, windowMinutes: 30 })!.name).toBe('Poke Ball');
  });

  it('Beast Ball (não se compra) só para alvo valioso; caça de shiny usa a mais barata por arremesso', () => {
    const estado = { balls: { 5: 3 } };
    expect(decideBall(shop, estado, { tetoCaptura: 100, value: 'low' })!.name).toBe('Poke Ball');
    expect(decideBall(shop, estado, { tetoCaptura: 100, value: 'high', corpsesPerHour: 100, windowMinutes: 30 })!.name).toBe('Beast Ball');
    expect(decideBall(shop, {}, { value: 'shiny' })!.reason).toContain('o brilho sai no arremesso');
  });

  it('chance na janela e arremessos para 90%', () => {
    expect(chanceIn(0.01, 100)).toBeCloseTo(0.634, 3);
    expect(throwsFor(0.01)).toBe(230);
  });
});

describe('quantidade em lote', () => {
  it('bola abaixo do mínimo repõe até 2× o mínimo, nunca 1 por vez', () => {
    const entry = shop.find((e) => e.kind === 'ball' && e.id === 1)!;
    const target = stockTarget({ role: 'ball', min: 50, perHour: null, hours: 3, health: 'ok' });
    expect(target).toBe(100);
    expect(restockQty({ role: 'ball', entry, stock: 49, roleStock: 49, min: 50, perHour: null, pick: '', target }, 3)).toBe(51);
    // Alvo da Pokédex: o lote cobre ~90% de chance de captura.
    expect(stockTarget({ role: 'ball', min: 50, perHour: null, hours: 3, health: 'ok', lot: 230 })).toBe(230);
  });

  it('time caindo: poção e revive ficam no mínimo (não estoca numa hunt que derruba o time)', () => {
    expect(stockTarget({ role: 'potion', min: 20, perHour: 300, hours: 3, health: 'ok' })).toBe(900);
    expect(stockTarget({ role: 'potion', min: 20, perHour: 300, hours: 3, health: 'struggling' })).toBe(40);
  });
});

function harness(estado: Dict, over: Partial<EconomyConfig> = {}, deps: Partial<EconomyDeps> = {}) {
  const clock = { now: T0 };
  const sent: Dict[] = [];
  const logs: string[] = [];
  const gate = new ActionGate({
    now: () => clock.now, rawSend: (m) => { sent.push(m); return true; }, accountPaused: () => false, globalPaused: () => false,
    onHaltChange: () => undefined, log: () => undefined,
  });
  let spend: SpendData | undefined;
  const ledger = new SpendLedger(() => spend, (d) => { spend = d; });
  const st = { estado };
  const eco = new EconomyManager({
    now: () => clock.now, estado: () => st.estado, catalogs: () => CATALOGS, config: () => ({ ...DEFAULT_ECONOMY, enabled: true, ...over }),
    send: (m) => gate.send(m), blockReason: () => gate.blockReason(), noteSuccess: () => gate.noteSuccess(), ledger,
    log: (k, m) => logs.push(`${k}:${m}`), random: () => 0, ...deps,
  });
  return { clock, sent, logs, eco, st };
}

describe('EconomyManager com o cérebro', () => {
  const weak = { gold: 400_000, balls: { 1: 49 }, items: { 70070: 19 }, activeId: 1, pokemons: { a: { id: 1, slot: 0, maxHp: 120, nome: 'Charmander' } }, loja: { vip: true }, automation: { autoPotion: true, potionIds: [70070] } };

  it('conta fraca (nível 21, cai no Centro a cada 1–2 min): Potion em vez de Golden, e bola em lote', () => {
    const h = harness(weak, { minRevives: 0 });
    // 10 min de hunt com 6 nocautes (Centro) e uns abates.
    for (let i = 0; i < 6; i++) {
      h.clock.now = T0 + i * 2 * MIN;
      h.eco.onBattle({ t: 'batalha', ev: [{ k: 'morte', quem: 'selvagem', ouro: 50 }, { k: 'morte', quem: 'time', wipe: true }, { k: 'centro', motivo: 'morte' }] });
    }
    h.clock.now = T0 + 11 * MIN;
    expect(h.eco.teamHealth().level).toBe('struggling');
    const needs = h.eco.needs();
    const potion = needs.find((n) => n.role === 'potion')!;
    expect(potion.entry.name).toBe('Potion');
    expect(potion.pick).toContain('Time caindo no Centro');
    expect(h.eco.view().team).toMatchObject({ level: 'struggling' });
    const ball = needs.find((n) => n.role === 'ball')!;
    expect(ball.pick).toContain('sem alvo de captura');
    expect(restockQty(ball, 3)).toBe(51);
  });

  it('o nocaute que chega em dois eventos conta uma vez', () => {
    const m = new ConsumptionMeter();
    m.ingestBattle({ t: 'batalha', ev: [{ k: 'morte', quem: 'time', wipe: true }, { k: 'centro', motivo: 'morte' }] }, T0);
    m.ingestBattle({ t: 'batalha', ev: [{ k: 'centro', motivo: 'chegou' }] }, T0 + 1000);
    expect(m.recent('wipe', T0 + 2000)).toBe(1);
    expect(m.recent('faint', T0 + 2000)).toBe(1);
  });

  it('alvo da Pokédex fixa a bola com lote para ~90% de chance; sem pedido por 45 min, solta', () => {
    const h = harness({ ...weak, balls: {}, items: { 10: 100 } }, { minRevives: 0 });
    for (let i = 0; i < 30; i++) h.eco.onBattle({ t: 'batalha', ev: [{ k: 'morte', quem: 'selvagem', ouro: 50 }] });
    h.clock.now = T0 + 15 * MIN; // 30 abates em 15 min = 120/h → 60 corpos em 30 min
    const pe = h.eco.forProgression();
    expect(pe.ballFor({ pokeId: 6, name: 'Charizard', huntLevel: 36, minutes: 30 })).toBe(4); // nenhuma chega a 80%: a de maior chance
    const ball = h.eco.needs().find((n) => n.role === 'ball')!;
    expect(ball.entry.name).toBe('Ultra Ball');
    expect(ball.pick).toContain('alvo da Pokédex para Charizard');
    expect(ball.target).toBe(100); // lote: min(arremessos p/ 90%, corpos na janela)=60 → vale o mínimo em lote (100)
    h.clock.now += 46 * MIN;
    expect(h.eco.needs().find((n) => n.role === 'ball')!.entry.name).toBe('Poke Ball'); // voltou ao estoque mínimo barato
  });

  it('dano medido nos golpes do selvagem decide a poção (e o golpe do nosso pokémon não conta)', () => {
    const mid = { ...weak, items: { 10: 50 }, pokemons: { a: { id: 1, slot: 0, maxHp: 300, nome: 'Charmeleon' } } };
    const h = harness(mid, { minRevives: 0 });
    for (let i = 0; i < 20; i++) {
      h.clock.now = T0 + i * 45_000;
      h.eco.onBattle({ t: 'batalha', ev: [
        { k: 'ataque', por: 'jogador', dano: 999, slot: 1 },
        { k: 'ataque', por: 'selvagem', dano: 90, slot: 1 }, { k: 'ataque', por: 'selvagem', dano: 60, slot: 1 },
        { k: 'morte', quem: 'selvagem', ouro: 50 },
      ] });
    }
    h.clock.now = T0 + 15 * MIN;
    // 150 HP por abate num HP 300 com limiar 30%: Hyper (200 de cura, 6 gold/HP) cobre; Super (60) não; Golden custa 16,7 gold/HP.
    const potion = h.eco.needs().find((n) => n.role === 'potion')!;
    expect(potion.entry.name).toBe('Hyper Potion');
    expect(potion.pick).toContain('o dano medido nos golpes (~150 HP por abate)');
  });

  it('degrau de captura do catálogo: primeiro estágio pede bola mais barata que o último', () => {
    const estado = { ...weak, balls: {}, items: { 10: 100 } };
    const caps = captureCaps({ creatures: [{ pokeId: 4, evolvesToId: 5 }, { pokeId: 5, evolvesToId: 6 }, { pokeId: 6 }] });
    const run = (captureCap?: EconomyDeps['captureCap']) => {
      const h = harness(estado, { minRevives: 0 }, captureCap ? { captureCap } : {});
      for (let i = 0; i < 150; i++) h.eco.onBattle({ t: 'batalha', ev: [{ k: 'morte', quem: 'selvagem', ouro: 50 }] });
      h.clock.now = T0 + 15 * MIN; // 600 abates/h → 300 corpos em 30 min
      h.eco.forProgression().ballFor({ pokeId: 4, name: 'Charmander', huntLevel: 20, minutes: 30 });
      return h.eco.needs().find((n) => n.role === 'ball')!;
    };
    // Sem catálogo vale o pior caso (degrau 100): Great 0,47% → 76% na janela, então Super.
    expect(run().entry.name).toBe('Super Ball');
    // Charmander é o 1º de três (degrau 20): Great 0,73% → 89% na janela.
    const known = run((id) => caps.get(id) ?? null);
    expect(known.entry.name).toBe('Great Ball');
    expect(known.pick).toContain('para Charmander (degrau 20)');
  });

  it('o aviso de compra que não coube não se repete a cada rodada', () => {
    const h = harness({ ...weak, gold: 1050, items: {} }, { minReserve: 1000, minBalls: 0, minRevives: 0 });
    h.eco.tick();
    for (let i = 0; i < 120; i++) { h.clock.now += 1000; h.st.estado = { ...h.st.estado, gold: 1050 + (i % 3) * 10 }; h.eco.tick(); }
    expect(h.logs.filter((l) => l.startsWith('warn:economia: não comprei')).length).toBe(1);
  });

  it('itens pulados que se alternam entre rodadas avisam uma vez cada', () => {
    // Visto ao vivo: "Great Potion, Revive" ↔ "Revive" a cada poucos segundos repetia o aviso.
    const h = harness({ ...weak, gold: 1020, items: {} }, { minReserve: 1000, minBalls: 0, minRevives: 5 });
    for (let i = 0; i < 60; i++) {
      h.clock.now += 1000;
      h.st.estado = { ...h.st.estado, items: i % 2 ? {} : { 10: 100 } };
      h.eco.tick();
    }
    const warns = h.logs.filter((l) => l.startsWith('warn:economia: não comprei'));
    const all = warns.join(' ');
    expect(all.match(/Revive \(/g)).toHaveLength(1);
    expect(all.match(/Potion \(/g)).toHaveLength(1);
  });
});

describe('Autopilot com o time caindo', () => {
  it('benchmark passa para hunts mais fáceis e explica', () => {
    const sent: Dict[] = [];
    const logs: string[] = [];
    let hard: string | null = null;
    const hunts = [
      { slug: 'easy', nivel: 5 }, { slug: 'mid', nivel: 12 }, { slug: 'charmander', nivel: 18 }, { slug: 'bulbasaur', nivel: 19 }, { slug: 'squirtle', nivel: 20 },
    ];
    const engine = new AutopilotEngine({
      send: (m) => { sent.push(m); return true; }, now: () => T0, getEstado: () => ({ pokemons: {}, dex: {}, level: 21 }),
      getCatalogs: () => ({ hunts }), metrics: new MetricsTracker(), log: (d) => logs.push(d.message), struggling: () => hard,
    }, { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', cooldownSec: 0 });
    engine.tick();
    const first = sent.find((m) => m.t === 'hunt.select')!.slug as string;
    expect(['charmander', 'bulbasaur', 'squirtle']).toContain(first);
    hard = 'Time caindo no Centro a cada ~2 min: a hunt está forte demais para o time.';
    sent.length = 0;
    engine.tick();
    expect(easierLevel(21)).toBe(12);
    const next = sent.find((m) => m.t === 'hunt.select')!.slug as string;
    expect(['easy', 'mid']).toContain(next);
    expect(logs.some((l) => l.includes('Benchmark só em hunts até o nível 12'))).toBe(true);
    expect(engine.status().fallback).toContain('hunts mais fáceis');
  });
});
