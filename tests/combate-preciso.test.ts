// Combate e hunt mais precisos (varredura A, 11/12): ritmo do selvagem, recarga com Speed, custo da morte,
// multiplicador de XP medido, batalha parada e limite central de envio.
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import species from './fixtures/kanto-species.json';
import huntsRaw from './fixtures/kanto-hunts.json';
import {
  type Fighter, TYPE_CHART, WILD_GAP_MS, cooldownFromPower, expectedDps, hitDamage, moveCooldownMs, onServerCycle, ownedFighter,
  speedDiscountPct, wildFighter, wildHitDps,
} from '../electron/autopilot/combat';
import {
  type BrainInput, DEATH_CURVE_EXP, HuntBrain, deathChancePerFight, emptyMemory, estimateHunt, netOfDeaths,
} from '../electron/autopilot/hunt-brain';
import { XP_METER_MAX_AGE_MS, XpMultMeter, buildBrainInput, deathXpCost, huntCache } from '../electron/autopilot/brain-input';
import { STALL_MAX_PER_HOUR, STALL_RECONNECT_MS, STALL_SWITCH_MS, StallGuard } from '../electron/autopilot/stall';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { trainerXpForLevel } from '../electron/autopilot/routes-meta';
import { SpeciesCatalog, parseCreatures, type SpeciesInfo } from '../electron/autopilot/species';
import { parseHuntCatalog } from '../electron/automation/pokedex';
import { MetricsTracker, emptyEstado, type Dict } from '../electron/pokeidle/protocol';
import { RATE_MAX, RATE_MIN, SendThrottle, bucketOf, isFloodWarning } from '../electron/pokeidle/send-throttle';
import type { HuntMemoryData } from '../shared/types';

const cat = new SpeciesCatalog();
cat.setBase(parseCreatures(species));
const HUNTS = parseHuntCatalog(huntsRaw);
const SQUIRTLE = { id: 11, speciesId: 7, nome: 'Squirtle', level: 30, starter: true, slot: 0 };

function input(extra: Partial<BrainInput> = {}): BrainInput {
  return {
    trainerLevel: 40, active: SQUIRTLE, hunts: HUNTS, species: (id, n) => cat.find(id, n), table: TYPE_CHART,
    wildHpMult: 5, wildDmgMult: 1.8, xpMult: { trainer: 1.5, pokemon: 1.5 }, dayType: null, shield: true, goldPerHp: 0.5, ...extra,
  };
}

/** Espécie de teste com os golpes dados (tipo NORMAL, stats 50). */
function sp(attacks: { power: number; cooldownMs: number }[], speed = 50): SpeciesInfo {
  return {
    pokeId: 9000, name: 'Teste', types: ['NORMAL'], base: { hp: 50, atk: 50, def: 50, spAtk: 50, spDef: 50, speed },
    huntLevel: 20, evolvesToId: null, evolveLevel: null,
    attacks: attacks.map((a, i) => ({ name: `g${i}`, power: a.power, type: 'NORMAL', category: 'PHYSICAL' as const, cooldownMs: a.cooldownMs, learnLevel: 1 })),
  };
}

describe('recarga dos golpes (/shared/cooldown-golpes.mjs)', () => {
  it('curva do poder e desconto do Speed batem com o jogo', () => {
    expect(cooldownFromPower(10)).toBe(10_000); // abaixo do mínimo vale 15
    expect(cooldownFromPower(56)).toBe(19_600);
    expect(cooldownFromPower(120)).toBe(31_200);
    expect(cooldownFromPower(600)).toBe(60_000);
    // Squirtle: Speed base 43 → 2,15% no IV 32; IV 27 → 1,814%.
    expect(speedDiscountPct(43, 32)).toBeCloseTo(2.15);
    expect(moveCooldownMs(19_600, 43, 27)).toBe(Math.round(19_600 * (1 - (2.15 * 27 / 32) / 100)));
    // teto de 7% (Speed base ≥ 160) e joelho em 120
    expect(speedDiscountPct(200, 32)).toBe(7);
    expect(speedDiscountPct(140, 32)).toBeCloseTo(6.5);
  });

  it('o nosso pokémon recebe as recargas com desconto e o intervalo de max(400, 900 − 10×IV)', () => {
    const me = ownedFighter(SQUIRTLE, cat.get(7)!);
    const raw = cat.get(7)!.attacks.find((a) => a.learnLevel <= 30)!;
    expect(me.attacks[0].cooldownMs).toBeLessThan(raw.cooldownMs);
    expect(me.gapMs).toBe(900 - 270);
    expect(me.tackleMs).toBe(2000 - 270);
    expect(wildFighter(cat.get(111)!, 30).gapMs).toBe(WILD_GAP_MS);
  });

  it('golpe sem recarga no creatures.json usa a curva do poder', () => {
    const [s] = parseCreatures([{ pokeId: 1, name: 'X', type1: 'NORMAL', attacks: [{ name: 'a', power: 120, type: 'NORMAL' }] }]);
    expect(s.attacks[0].cooldownMs).toBe(31_200);
  });
});

describe('ritmo da luta', () => {
  const me = ownedFighter(SQUIRTLE, cat.get(7)!);
  const ctx = { table: TYPE_CHART, mult: 1.8 };

  it('selvagem com um golpe forte: um golpe a cada 1,4 s no máximo, nunca acima de (maior dano ÷ 1,4 s)', () => {
    const mob = wildFighter(sp([{ power: 200, cooldownMs: 1000 }]), 30);
    const big = hitDamage(mob, me, 200, 'NORMAL', 'PHYSICAL', ctx);
    const dps = wildHitDps(mob, me, ctx);
    expect(dps).toBeLessThanOrEqual(big / (onServerCycle(WILD_GAP_MS) / 1000) + 1e-9);
    expect(dps).toBeCloseTo(big / 1.5, 5);
  });

  it('selvagem só com a Investida: uma a cada 1,835 s (ciclo de 2 s), não soma nada além', () => {
    const mob = wildFighter(sp([]), 30);
    const tackle = hitDamage(mob, me, 30, 'NORMAL', 'PHYSICAL', ctx);
    expect(wildHitDps(mob, me, ctx)).toBeCloseTo(tackle / 2, 5);
  });

  it('muitos golpes: a soma das recargas não passa do ritmo (o modelo antigo somava todos)', () => {
    const many = sp(Array.from({ length: 12 }, () => ({ power: 80, cooldownMs: 2000 })));
    const mob = wildFighter(many, 30);
    const d = hitDamage(mob, me, 80, 'NORMAL', 'PHYSICAL', ctx);
    const oldSum = 12 * d / 2; // um a cada 2 s por golpe, todos juntos
    const dps = wildHitDps(mob, me, ctx);
    expect(dps).toBeCloseTo(d / 1.5, 5);
    expect(dps).toBeLessThan(oldSum / 5);
  });

  it('nosso DPS nunca passa de (maior dano ÷ intervalo entre golpes) e a Investida enche as vagas', () => {
    const mob = wildFighter(cat.get(111)!, 30);
    const r = expectedDps(me, mob, { table: TYPE_CHART });
    const best = Math.max(...me.attacks.map((a) => hitDamage(me, mob, a.power, a.type, a.category, { table: TYPE_CHART })));
    expect(r.dps).toBeLessThanOrEqual(best / (onServerCycle(me.gapMs) / 1000));
    expect(r.bestType).toBe('WATER');
    // Um golpe de 20 s: ele sai a cada recarga e a Investida ocupa toda vaga livre (uma a cada 1,73 s → ciclo de
    // 1,75 s), em vez de sumir na proporção dos golpes em recarga como no modelo antigo.
    const one: Fighter = { ...me, attacks: [{ ...me.attacks[0], power: 80, cooldownMs: 20_000 }] };
    const skill = hitDamage(one, mob, 80, one.attacks[0].type, one.attacks[0].category, { table: TYPE_CHART });
    const tackle = hitDamage(one, mob, 30, 'WATER', 'PHYSICAL', { table: TYPE_CHART });
    expect(expectedDps(one, mob, { table: TYPE_CHART }).dps).toBeCloseTo(skill / 20 + tackle / 1.75, 5);
  });

  it('o selvagem só começa a bater ~250 ms depois de encostar: luta curtíssima não tira HP', () => {
    const fast = estimateHunt(HUNTS.find((h) => h.slug === 'caterpie')!, ownedFighter({ ...SQUIRTLE, level: 60 }, cat.get(7)!), input())!;
    expect(fast.killSec).toBeLessThan(0.25);
    expect(fast.hpLossPerKill).toBe(0);
  });
});

describe('custo e risco da morte', () => {
  it('chance de cair numa luta = L^2,5 (calibrada no rhyhorn real: L 0,25 → ~3%)', () => {
    expect(deathChancePerFight(null)).toBe(0);
    expect(deathChancePerFight(0)).toBe(0);
    expect(deathChancePerFight(0.25)).toBeCloseTo(0.25 ** DEATH_CURVE_EXP);
    expect(deathChancePerFight(0.25)).toBeGreaterThan(0.025);
    expect(deathChancePerFight(0.25)).toBeLessThan(0.035);
    expect(deathChancePerFight(1.4)).toBe(1);
  });

  it('XP/h líquido tira o tempo fora e o XP perdido por desmaio', () => {
    expect(netOfDeaths(100_000, 0, 5000)).toBe(100_000);
    const n = netOfDeaths(100_000, 10, 5000);
    expect(n).toBeLessThan(100_000 - 10 * 5000);
    expect(n).toBeGreaterThan(100_000 - 10 * 5000 - 100_000 * 0.03);
  });

  it('a hunt arriscada vale menos quando morrer custa XP; com os Atrasados não custa', () => {
    const h = HUNTS.find((x) => x.slug === 'rhyhorn')!;
    const me = ownedFighter(SQUIRTLE, cat.get(7)!);
    const cheap = estimateHunt(h, me, input({ deathXpCost: 0 }), 0.45)!;
    const dear = estimateHunt(h, me, input({ deathXpCost: 20_000 }), 0.45)!;
    expect(cheap.deathsPerHour).toBeGreaterThan(1);
    expect(dear.netXpPerHour).toBeLessThan(cheap.netXpPerHour - cheap.deathsPerHour * 15_000);
  });

  it('custo pelo estado: 10% do XP dentro do nível; meio nível sem XP; 0 com os Atrasados', () => {
    const floor = trainerXpForLevel(40);
    expect(deathXpCost({ level: 40, xp: floor + 30_000 })).toBe(3000);
    expect(deathXpCost({ level: 40 })).toBe(Math.floor(((trainerXpForLevel(41) - floor) / 2) * 0.1));
    expect(deathXpCost({ level: 40, xp: floor + 30_000, loja: { atrasados: { alvo: 900 } } })).toBe(0);
    expect(deathXpCost({ level: 40, xp: floor + 30_000, loja: { atrasados: { alvo: 30 } } })).toBe(3000);
  });

  it('morte medida desconta o XP perdido no valor do ranking', () => {
    let mem: HuntMemoryData = emptyMemory();
    const now = 10_000_000;
    const mk = (cost: number) => new HuntBrain({ input: () => input({ deathXpCost: cost }), memory: () => mem, save: (m) => { mem = m; }, now: () => now });
    mk(0).record('rhyhorn', 200_000, 10, 2);
    const free = mk(0).estimate('rhyhorn')!;
    const paid = mk(10_000).estimate('rhyhorn')!;
    expect(free.measured?.deaths).toBe(2);
    // 12 mortes/h × 10 mil de XP, com o peso do medido (10 min → 50%)
    expect(paid.value).toBeLessThan(free.value - 50_000);
  });
});

describe('multiplicador de XP', () => {
  const kill = (base: number, tr: number, pk = tr): Dict => ({ k: 'morte', quem: 'selvagem', xp: base, xpTreinador: tr, xpPokemon: pk });

  it('mediana dos últimos abates (XP com bônus ÷ XP base), com 5 no mínimo', () => {
    const m = new XpMultMeter();
    for (let i = 0; i < 4; i++) m.add(kill(548, 548 * 2.7, 548 * 1.5), 1000 + i);
    expect(m.current(2000)).toBeNull();
    m.add(kill(548, 548 * 50), 1005); // ponto fora (boss, lendário): a mediana ignora
    expect(m.current(2000)!.trainer).toBeCloseTo(2.7);
    expect(m.current(2000)!.pokemon).toBeCloseTo(1.5);
    m.add({ k: 'morte', quem: 'treinador', xp: 10 }, 1006);
    m.add({ k: 'morte', quem: 'selvagem', safari: true, xp: 10, xpTreinador: 1000 }, 1006);
    m.add({ k: 'morte', quem: 'selvagem', xpTreinador: 1000 }, 1006); // sem base: não mede
    expect(m.current(2000)!.trainer).toBeCloseTo(2.7);
    expect(m.current(1005 + XP_METER_MAX_AGE_MS + 1)).toBeNull();
  });

  it('acompanha o bônus que liga no meio (15 abates)', () => {
    const m = new XpMultMeter();
    for (let i = 0; i < 15; i++) m.add(kill(100, 150), i);
    for (let i = 0; i < 9; i++) m.add(kill(100, 180), 100 + i); // Twitch +20% ligou
    expect(m.current(200)!.trainer).toBeCloseTo(1.8);
  });

  const deps = (estado: Dict, measured?: { trainer: number; pokemon: number } | null) => buildBrainInput({
    estado: { level: 30, activeId: 11, pokemons: [SQUIRTLE], ...estado }, catalogs: { hunts: huntsRaw }, species: cat, serverNow: 1_000_000,
    starterFirst: true, shop: [], hunts: huntCache(), measuredXpMult: measured,
  })!;

  it('medido > estado.bonusXp do servidor > VIP e boost da loja', () => {
    const loja = { vip: true, vipAte: 0 };
    expect(deps({ loja }).xpMult.trainer).toBeCloseTo(1.5);
    const bonusXp = { tr: 2.07, pk: 1.725, partes: [{ id: 'vip', tr: 1.5, pk: 1.5 }, { id: 'twitch', tr: 1.15, pk: 1.15, ate: 2_000_000 }, { id: 'boostXp', tr: 1.2, pk: 1, ate: 500 }] };
    // a parte vencida (boostXp, ate 500) sai: 1,5 × 1,15 × (resto 2,07 ÷ (1,5×1,15×1,2) = 1) = 1,725
    expect(deps({ loja, bonusXp }).xpMult.trainer).toBeCloseTo(1.725);
    expect(deps({ loja, bonusXp }, { trainer: 3.1, pokemon: 2 }).xpMult).toEqual({ trainer: 3.1, pokemon: 2 });
  });

  it('a amostra guarda o multiplicador vigente (calibração não mistura bônus)', () => {
    let mem: HuntMemoryData = emptyMemory();
    let mult = 1.5;
    const b = new HuntBrain({ input: () => input({ xpMult: { trainer: mult, pokemon: mult } }), memory: () => mem, save: (m) => { mem = m; }, now: () => 1 });
    b.record('rhyhorn', 300_000, 5, 0);
    mult = 3;
    b.record('rhyhorn', 600_000, 5, 0);
    expect(mem.samples.map((s) => s.mult)).toEqual([1.5, 3]);
    expect(mem.samples[0].xph / mem.samples[0].mult!).toBeCloseTo(mem.samples[1].xph / mem.samples[1].mult!);
  });
});

describe('batalha parada', () => {
  const base = { lastXpAt: 0, onlineSince: 0, fighting: true, canSwitch: true };

  it('3 min sem XP troca de hunt; mais 3 reconecta; mais 3 desiste; XP de volta zera', () => {
    const g = new StallGuard();
    expect(g.tick(STALL_SWITCH_MS - 1, base)).toBeNull();
    expect(g.tick(STALL_SWITCH_MS, base)?.kind).toBe('switch');
    expect(g.tick(STALL_SWITCH_MS + STALL_RECONNECT_MS - 1, base)).toBeNull();
    const t2 = STALL_SWITCH_MS + STALL_RECONNECT_MS;
    expect(g.tick(t2, base)).toEqual({ kind: 'reconnect', idleMs: t2 });
    // reconectou: a contagem começa de novo no online
    expect(g.tick(t2 + STALL_RECONNECT_MS - 1, { ...base, onlineSince: t2 + 5000 })).toBeNull();
    expect(g.tick(t2 + 5000 + STALL_RECONNECT_MS, { ...base, onlineSince: t2 + 5000 })?.kind).toBe('giveup');
    expect(g.tick(t2 + 20 * 60_000, base)).toBeNull(); // desistiu: não insiste
    expect(g.tick(t2 + 21 * 60_000, { ...base, lastXpAt: t2 + 21 * 60_000 })?.kind).toBe('recovered');
    expect(g.stage).toBe(0);
  });

  it('XP depois da troca resolve sem reconectar', () => {
    const g = new StallGuard();
    g.tick(STALL_SWITCH_MS, base);
    expect(g.tick(STALL_SWITCH_MS + 60_000, { ...base, lastXpAt: STALL_SWITCH_MS + 50_000 })?.kind).toBe('recovered');
    expect(g.tick(STALL_SWITCH_MS + 120_000, { ...base, lastXpAt: STALL_SWITCH_MS + 50_000 })).toBeNull();
  });

  it('no Centro ou pausado não conta; sem poder trocar (manual, Outland) vai direto para reconectar', () => {
    const g = new StallGuard();
    expect(g.tick(10 * 60_000, { ...base, fighting: false })).toBeNull();
    expect(g.tick(10 * 60_000 + STALL_SWITCH_MS - 1, base)).toBeNull();
    expect(g.tick(10 * 60_000 + STALL_SWITCH_MS, { ...base, canSwitch: false })?.kind).toBe('reconnect');
  });

  it('no máximo 3 recuperações por hora: depois só alerta', () => {
    const g = new StallGuard();
    let t = 0;
    let last = 0;
    const kinds: string[] = [];
    for (let i = 0; i < 6; i++) {
      t += STALL_SWITCH_MS;
      const a = g.tick(t, { ...base, lastXpAt: last });
      kinds.push(a?.kind ?? '-');
      last = t + 1000; // XP volta logo depois de cada troca
      t += 1000;
      g.tick(t, { ...base, lastXpAt: last });
    }
    expect(kinds.filter((k) => k === 'switch')).toHaveLength(STALL_MAX_PER_HOUR);
    expect(kinds[STALL_MAX_PER_HOUR]).toBe('giveup');
  });

  it('o engine tira a hunt parada do ranking e troca', () => {
    const sent: Dict[] = [];
    const now = { t: 1_000_000 };
    const e = new AutopilotEngine({
      send: (m) => { sent.push(m); return true; }, now: () => now.t, getEstado: () => ({ ...emptyEstado(), level: 30 }), getCatalogs: () => ({ hunts: huntsRaw }),
      metrics: new MetricsTracker(), log: () => undefined,
    }, { ...DEFAULT_AUTOPILOT, mode: 'meta-rush' });
    expect(e.canSwitch).toBe(true);
    e.onStall('rhyhorn', 15 * 60_000, 3);
    expect(e.isQuarantined('rhyhorn')).toBe(true);
    now.t += 15 * 60_000;
    expect(e.isQuarantined('rhyhorn')).toBe(false);
  });

  it('MetricsTracker guarda a hora do último XP', () => {
    const m = new MetricsTracker(0);
    m.ingestBattle({ ev: [{ k: 'morte', quem: 'selvagem', xp: 10, xpTreinador: 15 }] }, 1234);
    expect(m.lastXpAt).toBe(1234);
  });
});

describe('limite central de envio', () => {
  it('classifica leitura, escrita e o que não espera', () => {
    expect(bucketOf('ping')).toBeNull();
    expect(bucketOf('market.item')).toBe('read');
    expect(bucketOf('market.comprarLote')).toBe('write');
    expect(bucketOf('hunt.select')).toBe('write');
    expect(isFloodWarning('Devagar aí — muitas mensagens')).toBe(true);
    expect(isFloodWarning('Calma! Espere um instante entre uma roletada e outra.')).toBe(false);
  });

  it('nenhuma escrita sai acima da taxa vigente; cada aviso corta pela metade e volta 25%/min depois de 3 min', () => {
    const th = new SendThrottle(0);
    let now = 0;
    const sentAt: number[] = [];
    const pump = (until: number) => {
      for (; now <= until; now += 10) if (th.waitMs('write', now) === 0) { th.take('write', now); sentAt.push(now); }
    };
    pump(10_000);
    // rajada de 3 e depois 1/s: em 10 s, 3 + 10
    expect(sentAt.length).toBe(13);
    expect(th.complain(now)).toBe(true);
    expect(th.complain(now + 500)).toBe(false); // mesma rajada
    expect(th.rate('write')).toBe(RATE_MAX.write / 2);
    sentAt.length = 0;
    const from = now;
    pump(from + 20_000);
    expect(sentAt.length).toBeLessThanOrEqual(11); // 0,5/s
    for (let i = 1; i < sentAt.length; i++) expect(sentAt[i] - sentAt[i - 1]).toBeGreaterThanOrEqual(1990);
    for (let i = 0; i < 8; i++) th.complain(now + 10_000 * (i + 1));
    expect(th.rate('write')).toBe(RATE_MIN.write);
    expect(th.rate('read')).toBe(RATE_MIN.read);
    const quiet = now + 80_000 + 3 * 60_000;
    th.waitMs('write', quiet);
    expect(th.rate('write')).toBeCloseTo(RATE_MIN.write * 1.25);
    th.waitMs('write', quiet + 30_000);
    expect(th.rate('write')).toBeCloseTo(RATE_MIN.write * 1.25); // um degrau por minuto
    for (let i = 1; i <= 20; i++) th.waitMs('write', quiet + i * 60_000);
    expect(th.rate('write')).toBe(RATE_MAX.write);
  });

  describe('no socket', () => {
    let wss: WebSocketServer | null = null;
    afterEach(() => { wss?.close(); wss = null; });

    it('escritas acima da rajada esperam na fila, o ping não; o aviso do servidor freia', async () => {
      const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
      wss = new WebSocketServer({ port: 0 });
      const port = (wss.address() as { port: number }).port;
      const got: string[] = [];
      const ready = new Promise<void>((res) => wss!.on('connection', (sock) => {
        sock.on('message', (d) => got.push(JSON.parse(d.toString()).t));
        sock.send('{"t":"vivo"}');
        res();
      }));
      const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}` });
      const vivo = new Promise<void>((res) => c.on('message', (m) => { if (m.t === 'vivo') res(); }));
      c.start();
      await ready;
      await vivo;
      for (let i = 0; i < 5; i++) expect(c.send({ t: 'hunt.select', slug: `h${i}` })).toBe(true);
      expect(c.send({ t: 'ping' })).toBe(true);
      expect(c.queued).toBe(2);
      const throttled = new Promise<{ write: number }>((res) => c.on('throttle', res));
      for (const s of wss.clients) s.send(JSON.stringify({ t: 'erro', msg: 'Devagar aí — muitas mensagens' }));
      expect((await throttled).write).toBe(0.5);
      await new Promise((r) => setTimeout(r, 50));
      expect(got.filter((t) => t === 'hunt.select')).toHaveLength(3);
      expect(got).toContain('ping');
      c.stop();
      expect(c.queued).toBe(0);
    });
  });
});
