import { describe, expect, it } from 'vitest';
import { AntiWipe, AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import {
  META_BRACKETS, OUTLAND_TABLE, STARTER_ROUTES, bracketFor, effectiveTypeMultiplier, goldForMobLevel, goldReward, normalizeHunts, pickMetaCandidates, pickOutlandTier, seasonKey, trainerXpForLevel, typeAdvantage, xpForMobLevel,
} from '../electron/autopilot/routes-meta';
import { MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';

describe('anti-wipe', () => {
  it('2 wipes na mesma hunt → quarentena de 30 min', () => {
    const a = new AntiWipe(2, 30 * 60_000);
    expect(a.record('h1', 0)).toBe(false);
    expect(a.isQuarantined('h1', 1)).toBe(false);
    expect(a.record('h1', 60_000)).toBe(true);
    expect(a.isQuarantined('h1', 60_001)).toBe(true);
    expect(a.isQuarantined('h2', 60_001)).toBe(false);
    expect(a.isQuarantined('h1', 60_000 + 30 * 60_000)).toBe(false);
  });
  it('wipes antigos fora da janela não contam', () => {
    const a = new AntiWipe(2, 30 * 60_000);
    a.record('h1', 0);
    expect(a.record('h1', 31 * 60_000)).toBe(false);
  });
});

const HUNTS = [
  { slug: 'a', nome: 'A', nivelMin: 1 },
  { slug: 'b', nome: 'B', nivelMin: 10 },
  { slug: 'c', nome: 'C', nivelMin: 150 },
  { slug: 'd', nome: 'D', nivelMin: 300 },
  { slug: 'e', nome: 'E', nivelMin: 500 },
];

describe('seleção de rota meta', () => {
  it('só considera hunts liberadas e prioriza as de maior nível', () => {
    const hunts = normalizeHunts(HUNTS);
    expect(pickMetaCandidates(200, hunts, null)).toEqual(['c', 'b', 'a']);
    expect(pickMetaCandidates(1000, hunts, null, 2)).toEqual(['e', 'd']);
    expect(pickMetaCandidates(5, hunts, 'squirtle')).toEqual(['a']);
  });
  it('aceita catálogo como objeto por slug', () => {
    const hunts = normalizeHunts({ x: { nivelMin: 3 }, y: { nome: 'Y', minNivel: 20 } });
    expect(hunts.map((h) => h.slug)).toEqual(['x', 'y']);
  });
});

describe('outland', () => {
  const tiers = [{ tier: 1, nivelMin: 100 }, { tier: 2, nivelMin: 200 }, { tier: 3, nivelMin: 400 }];
  it('escolhe a maior tier liberada', () => {
    expect(pickOutlandTier(50, tiers)).toBeNull();
    expect(pickOutlandTier(250, tiers)).toBe(2);
    expect(pickOutlandTier(999, tiers)).toBe(3);
    expect(pickOutlandTier(999, tiers, 2)).toBe(2);
  });
  it('fallback 1–40 quando o catálogo não informa', () => {
    expect(pickOutlandTier(150, undefined)).toBe(1);
    expect(pickOutlandTier(100_000, undefined)).toBe(40);
  });
});

describe('tipos e sazonal', () => {
  it('multiplicadores da meta', () => {
    expect(effectiveTypeMultiplier(2)).toBe(2.5);
    expect(effectiveTypeMultiplier(4)).toBe(5.5);
    expect(effectiveTypeMultiplier(0.5)).toBeCloseTo(0.333, 3);
    expect(effectiveTypeMultiplier(1)).toBe(1);
    expect(typeAdvantage('agua', ['fogo'], { agua: { fogo: 2 } })).toBe(2.5);
    expect(typeAdvantage('agua', ['fogo', 'pedra'], { agua: { fogo: 2, pedra: 2 } })).toBe(5.5);
  });
  it('dia sazonal vira às 18h BRT (21:00 UTC)', () => {
    const before = Date.UTC(2026, 0, 10, 20, 59);
    const after = Date.UTC(2026, 0, 10, 21, 0);
    expect(seasonKey(before)).not.toBe(seasonKey(after));
  });
});

describe('engine meta-rush', () => {
  it('benchmark 90s → escolhe melhor XP/h → lock; cooldown de 10s entre trocas', () => {
    let now = 1_000_000;
    const sent: Record<string, unknown>[] = [];
    const metrics = new MetricsTracker(now);
    let estado = mergeEstado(emptyEstado(), { cheio: true, nivel: 200, pokemons: [] });
    const logs: string[] = [];
    const engine = new AutopilotEngine(
      {
        send: (m) => { sent.push(m); return true; },
        now: () => now,
        getEstado: () => estado,
        getCatalogs: () => ({ hunts: HUNTS }),
        metrics,
        log: (d) => logs.push(d.message),
      },
      { ...DEFAULT_AUTOPILOT, mode: 'meta-rush' },
    );
    // candidatos esperados para nível 200: c, b, a
    engine.tick();
    expect(sent.at(-1)).toEqual({ t: 'hunt.select', slug: 'c' });
    engine.tick(); // cooldown: nada novo
    expect(sent).toHaveLength(1);

    const step = (slug: string, xpPerKill: number) => {
      engine.onHuntChanged(slug);
      for (let i = 0; i < 9; i++) { now += 10_000; metrics.addXp(now, xpPerKill); engine.tick(); }
      now += 1_000;
      engine.tick();
    };
    step('c', 100);
    now += 10_000; engine.tick();
    expect(sent.at(-1)).toEqual({ t: 'hunt.select', slug: 'b' });
    step('b', 300); // melhor
    now += 10_000; engine.tick();
    expect(sent.at(-1)).toEqual({ t: 'hunt.select', slug: 'a' });
    step('a', 50);
    expect(engine.status().lockUntil).toBeNull();
    now += 12_000;
    engine.tick();
    expect(engine.status().phase).toBe('benchmarking');
    engine.onHuntChanged('b');
    expect(engine.status().lockUntil).toBe(now + 600_000);
    const st = engine.status();
    expect(st.phase).toBe('locked');
    expect(st.benchmarks.b).toBeGreaterThan(st.benchmarks.c);
    expect(st.lockUntil).toBeGreaterThan(now);
    expect(sent.at(-1)).toEqual({ t: 'hunt.select', slug: 'b' });
  });

  it('quarentena tira a hunt atual da rota', () => {
    let now = 5_000_000;
    const sent: Record<string, unknown>[] = [];
    const engine = new AutopilotEngine(
      {
        send: (m) => { sent.push(m); return true; },
        now: () => now,
        getEstado: () => mergeEstado(emptyEstado(), { nivel: 200 }),
        getCatalogs: () => ({ hunts: HUNTS }),
        metrics: new MetricsTracker(now),
        log: () => undefined,
      },
      { ...DEFAULT_AUTOPILOT, mode: 'meta-rush' },
    );
    engine.onHuntChanged('c');
    engine.onWipe();
    now += 1000;
    engine.onWipe(); // mesmo nocaute por outro evento: não conta de novo
    expect(engine.isQuarantined('c')).toBe(false);
    now += 30_000;
    engine.onWipe();
    expect(engine.isQuarantined('c')).toBe(true);
    now += 11_000;
    engine.tick();
    const last = sent.at(-1) as { t: string; slug: string };
    expect(last.t).toBe('hunt.select');
    expect(last.slug).not.toBe('c');
  });
});

describe('fórmulas do REA', () => {
  it('xpForMobLevel', () => {
    expect(xpForMobLevel(10)).toBe(68);
    expect(xpForMobLevel(100)).toBe(6008);
    expect(xpForMobLevel(150)).toBe(13508);
    expect(Math.abs(xpForMobLevel(1000) - 144617)).toBeLessThan(2);
  });
  it.each([
    [100, 6008, 572, 86],
    [5000, 1081265, 6000, 900],
    [25000, 8084343, 15776, 2366],
    [65000, 26690788, 15776, 8389],
  ])('recompensa por abate Nv %i', (level, xp, base, loot) => {
    expect(xpForMobLevel(level)).toBe(xp);
    expect(goldForMobLevel(level)).toBe(base);
    expect(goldReward(level)).toEqual({ base, loot, total: base + loot });
  });
  it('trainerXpForLevel', () => {
    expect(trainerXpForLevel(100)).toBe(15_694_800);
  });
});

describe('outland fallback real', () => {
  it('40 degraus de 150 a 65000', () => {
    expect(OUTLAND_TABLE).toHaveLength(40);
    expect(OUTLAND_TABLE[0].minLevel).toBe(150);
    expect(OUTLAND_TABLE[39].minLevel).toBe(65000);
    expect(OUTLAND_TABLE[0].multiplier).toBe(1);
    expect(OUTLAND_TABLE[39].multiplier).toBe(20);
    expect(pickOutlandTier(149, undefined)).toBeNull();
    expect(pickOutlandTier(150, undefined)).toBe(1);
    expect(pickOutlandTier(65000, undefined)).toBe(40);
  });
});

describe('marcos de região', () => {
  it('gates até Paldea', () => {
    expect(META_BRACKETS.map((b) => [b.id, b.minLevel])).toEqual([
      ['early', 1], ['kanto', 10], ['outland', 150], ['johto', 200], ['hoenn', 500], ['sinnoh', 1000],
      ['unova', 5000], ['kalos', 10000], ['alola', 25000], ['galar', 40000], ['paldea', 75000],
    ]);
    expect(META_BRACKETS.every((b) => b.source.length > 0)).toBe(true);
    expect(bracketFor(75000).id).toBe('paldea');
    expect(bracketFor(4999).id).toBe('sinnoh');
  });
  it('starter bulbasaur', () => {
    expect(STARTER_ROUTES.bulbasaur.label).toBe('Bulbasaur');
    const hunts = normalizeHunts([{ slug: 'rota-1', nivelMin: 1 }, { slug: 'z', nivelMin: 1 }]);
    expect(pickMetaCandidates(5, hunts, 'bulbasaur')[0]).toBe('rota-1');
  });
});
