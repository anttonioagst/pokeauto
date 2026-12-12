import { expect, it } from 'vitest';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';

it('espera o combate e suspende apenas o destino sem resposta após 15, 30 e 60 s', () => {
  let now = 0;
  let busy = true;
  const sent: unknown[] = [];
  const logs: string[] = [];
  const engine = new AutopilotEngine({
    now: () => now, send: m => { sent.push(m.slug); return true; },
    huntLock: () => ({ ms: busy ? 1000 : 0, reason: 'combate' }),
    getEstado: () => mergeEstado(emptyEstado(), { nivel: 10 }),
    getCatalogs: () => ({ hunts: [{ slug: 'a', nivel: 10 }, { slug: 'b', nivel: 1 }] }),
    metrics: new MetricsTracker(), log: d => logs.push(d.message),
    route: () => ({ slug: 'a', reason: 'plano' }), planHoldMin: () => 30,
  }, { ...DEFAULT_AUTOPILOT, mode: 'full', benchmarkSec: 10 });
  const advance = (s: number) => { now += s * 1000; engine.tick(); };
  advance(120);
  expect(sent).toEqual([]);
  busy = false;
  advance(1); advance(14); advance(1); advance(29);
  expect(sent).toEqual(['a', 'a']);
  advance(1); advance(59);
  expect(sent).toEqual(['a', 'a', 'a']);
  advance(1); advance(1);
  expect(sent).toEqual(['a', 'a', 'a', 'b']);
  expect(logs.filter(l => l.includes('sem campo.init'))).toHaveLength(1);
  engine.onHuntChanged('b');
  advance(10);
  expect(engine.status().lockUntil).toBe(now + 1_800_000);
  expect(logs.at(-1)).toContain('30 min');
});

it('compara janelas de um minuto sem atribuir venda ou compra ao combate', () => {
  let now = 100_000;
  const metrics = new MetricsTracker(now);
  const state = mergeEstado(emptyEstado(), { gold: 1000, items: { 7: 10 } });
  const engine = new AutopilotEngine({
    now: () => now, send: () => false, getEstado: () => state, metrics, log: () => {},
    getCatalogs: () => ({ itensNossos: [{ id: 7, category: 'heal', npcPrice: 20 }] }),
  }, DEFAULT_AUTOPILOT);
  for (const slug of ['a', 'b']) {
    engine.onHuntChanged(slug);
    const first = slug === 'a';
    now += 60_000;
    const msg = { ev: [
      { k: 'morte', quem: 'selvagem', ouro: first ? 450 : 150, ouroLoot: 50, xpTreinador: first ? 100 : 50 },
      { k: 'cura', itemId: 7 },
      ...first ? [] : [{ k: 'marketVendido', valor: 10000 }],
    ] };
    state.gold = first ? 900 : 11100;
    state.items = { 7: first ? 39 : 38 };
    metrics.ingestBattle(msg, now);
    engine.onBattle(msg);
    engine.tick();
    if (!first) engine.onWipe();
  }
  expect(engine.status().huntRanking).toMatchObject([
    { slug: 'a', netXpPerHour: 6000, deathsPerHour: 0, goldPerHour: 30000, consumablesPerHour: 1200, netGoldPerHour: 28800 },
    { slug: 'b', netXpPerHour: 3000, deathsPerHour: 60, goldPerHour: 12000, consumablesPerHour: 1200, netGoldPerHour: 10800 },
  ]);
});

it('pedido abandonado não consome o orçamento de um pedido futuro ao mesmo destino', () => {
  let now = 0;
  const sent: string[] = [];
  let route = { slug: 'a', reason: 'plano' };
  const engine = new AutopilotEngine({
    now: () => now, send: m => { sent.push(String(m.slug)); return true; },
    getEstado: () => mergeEstado(emptyEstado(), { nivel: 10 }),
    getCatalogs: () => ({ hunts: [{ slug: 'a', nivel: 10 }, { slug: 'b', nivel: 5 }] }),
    metrics: new MetricsTracker(), log: () => {}, route: () => route,
  }, { ...DEFAULT_AUTOPILOT, mode: 'full', cooldownSec: 0 });
  engine.tick();
  route = { slug: 'b', reason: 'plano' };
  now += 1_000; engine.tick();
  engine.onHuntChanged('b');
  now += 600_000;
  route = { slug: 'a', reason: 'plano' };
  engine.tick();
  now += 14_000; engine.tick();
  expect(sent).toEqual(['a', 'b', 'a']);
  now += 1_000; engine.tick();
  expect(sent).toEqual(['a', 'b', 'a', 'a']);
});

it('sem contador de batalha na sessão, o ouro da rota vem só dos ganhos da carteira e fica marcado', () => {
  let now = 100_000;
  const metrics = new MetricsTracker(now);
  const state = mergeEstado(emptyEstado(), { gold: 1000 });
  const engine = new AutopilotEngine({
    now: () => now, send: () => true, getEstado: () => state, metrics, log: () => {}, getCatalogs: () => ({}),
  }, { ...DEFAULT_AUTOPILOT, mode: 'manual' });
  engine.onHuntChanged('a');
  now += 60_000; state.gold = 1500; engine.tick();
  expect(engine.status().huntRanking[0]).toMatchObject({ slug: 'a', goldPerHour: 30000, goldSource: 'wallet' });
});
