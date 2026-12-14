// F3 · engine: a mesma política no tick (modo × objetivo × Outland), sem envio fora da regra. Só mocks offline.
import { describe, expect, it } from 'vitest';
import species from './fixtures/kanto-species.json';
import huntsRaw from './fixtures/kanto-hunts.json';
import type { FarmCurrent, FarmReadingsForEngine } from '../shared/farm';
import type { AutopilotConfig } from '../shared/types';
import { buildBrainInput, huntCache } from '../electron/autopilot/brain-input';
import { AutopilotEngine, DEFAULT_AUTOPILOT, HUNT_OBJECTIVES, normalizeObjective } from '../electron/autopilot/engine';
import { HuntBrain, emptyMemory } from '../electron/autopilot/hunt-brain';
import { SpeciesCatalog, parseCreatures } from '../electron/autopilot/species';
import type { Dict } from '../electron/pokeidle/protocol';
import { MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';
import { measured } from '../shared/farm';
import { makeFarmView } from './farm-f1-fixtures';

type Sent = Dict[];
const OUT_TIERS = [{ tier: 1, nivelMin: 150 }, { tier: 2, nivelMin: 300 }, { tier: 3, nivelMin: 600 }];
const HUNTS = [{ slug: 'a', nome: 'A', nivelMin: 1 }, { slug: 'b', nome: 'B', nivelMin: 10 }];
const OUTLAND = 'outland_fixture';
const WITH_OUTLAND = { hunts: [...HUNTS, { slug: OUTLAND, nome: 'Outland', regiao: 'outland', nivelMin: 150 }], outlandTiers: OUT_TIERS };

function make(cfg: Partial<AutopilotConfig>, estado: Dict, over: Partial<ConstructorParameters<typeof AutopilotEngine>[0]> = {}, catalogs: Dict = { hunts: HUNTS, outlandTiers: OUT_TIERS }) {
  let now = 50_000_000;
  const sent: Sent = [];
  const logs: string[] = [];
  const state = mergeEstado(emptyEstado(), estado);
  const engine = new AutopilotEngine({
    send: (m) => { sent.push(m); return true; }, now: () => now, getEstado: () => state, getCatalogs: () => catalogs,
    metrics: new MetricsTracker(now), log: (d) => logs.push(d.message), ...over,
  }, { ...DEFAULT_AUTOPILOT, cooldownSec: 0, ...cfg });
  const run = (ticks: number, stepMs = 5_000) => { for (let i = 0; i < ticks; i++) { engine.tick(); now += stepMs; } };
  return { engine, sent, logs, state, run, setNow: (v: number) => { now = v; }, now: () => now };
}

describe('objetivo no engine', () => {
  it('aceita drops e mantém o normalizador antigo', () => {
    expect(HUNT_OBJECTIVES).toEqual(['xp', 'gold', 'shiny', 'drops']);
    expect(normalizeObjective('drops')).toBe('drops');
    expect(normalizeObjective('lixo')).toBe('xp');
  });

  it('Manual só recomenda: nenhum envio em nenhum objetivo, inclusive drops com Outland liberada', () => {
    for (const objective of HUNT_OBJECTIVES) {
      const t = make({ mode: 'manual', objective }, { nivel: 700 });
      t.run(20);
      expect(t.sent).toEqual([]);
      expect(t.engine.decision().precedence).toBe('manual-recommends');
    }
  });

  it('trocar o objetivo não liga automação nem manda auto.set', () => {
    const t = make({ mode: 'manual', objective: 'xp' }, { nivel: 700 });
    t.engine.setConfig({ ...DEFAULT_AUTOPILOT, mode: 'manual', objective: 'drops' });
    t.engine.setConfig({ ...DEFAULT_AUTOPILOT, mode: 'manual', objective: 'shiny', shinyTargetId: 25 });
    t.run(5);
    expect(t.sent).toEqual([]);
    expect(t.engine.status().mode).toBe('manual');
  });
});

describe('Outland por modo e objetivo', () => {
  it('Completo em XP não impõe Outland mesmo com tier liberado; drops vai à maior tier liberada', () => {
    const xp = make({ mode: 'full', objective: 'xp' }, { nivel: 700 });
    xp.run(10);
    expect(xp.sent.some((m) => m.t === 'outland.tier')).toBe(false);
    expect(xp.sent.some((m) => m.t === 'hunt.select')).toBe(true);
    const drops = make({ mode: 'full', objective: 'drops' }, { nivel: 700 }, {}, WITH_OUTLAND);
    drops.run(1);
    expect(drops.sent).toEqual([{ t: 'hunt.select', slug: OUTLAND }]);
    drops.engine.onHuntChanged(OUTLAND);
    drops.run(3);
    expect(drops.sent.filter((m) => m.t === 'outland.tier')).toEqual([{ t: 'outland.tier', tier: 3 }]);
    expect(drops.engine.decision()).toMatchObject({ effectiveObjective: 'drops', precedence: 'full-progression' });
  });

  it('tier máximo limitado pelo estado e troca sem eco: enviado não vira aplicado', () => {
    const t = make({ mode: 'meta-rush', objective: 'drops' }, { nivel: 700, outlandMax: 2 }, {}, WITH_OUTLAND);
    t.engine.onHuntChanged(OUTLAND);
    t.run(5);
    expect(t.sent.filter((m) => m.t === 'outland.tier')).toEqual([{ t: 'outland.tier', tier: 2 }]); // sem reenvio sem eco
    expect(t.engine.tierEvidence()).toMatchObject({ current: null, requested: 2, allowedMax: 2, nextLevel: null }); // acima de 2 só o estado libera
    t.engine.onOutlandTier(2);
    expect(t.engine.tierEvidence()).toMatchObject({ current: 2, requested: 2, source: 'state' });
  });

  it('drops abaixo de 150 espera em hunt normal e explica (149/150)', () => {
    const low = make({ mode: 'meta-rush', objective: 'drops' }, { nivel: 149 });
    low.run(5);
    expect(low.sent.some((m) => m.t === 'outland.tier')).toBe(false);
    expect(low.sent.some((m) => m.t === 'hunt.select')).toBe(true);
    expect(low.engine.status().fallback).toMatch(/nível 150 \(faltam 1\)/);
    expect(low.logs.filter((l) => l.includes('faltam 1'))).toHaveLength(1);
    expect(low.engine.decision()).toMatchObject({ requestedObjective: 'drops', effectiveObjective: 'xp', precedence: 'below-150' });
    const ok = make({ mode: 'meta-rush', objective: 'drops' }, { nivel: 150 }, {}, WITH_OUTLAND);
    ok.engine.onHuntChanged(OUTLAND);
    ok.run(2);
    expect(ok.sent).toContainEqual({ t: 'outland.tier', tier: 1 });
  });

  it('Outland legado + shiny: suspende a seleção e pede ajuste, sem envio nem mudança de permissão', () => {
    const t = make({ mode: 'outland-farm', objective: 'shiny', manageAuto: false }, { nivel: 700 }, {}, WITH_OUTLAND);
    t.run(20);
    expect(t.sent).toEqual([]);
    const st = t.engine.status();
    expect(st).toMatchObject({ mode: 'outland-farm', phase: 'idle', targetSlug: null });
    expect(st.warning).toMatch(/Ajuste o modo/);
    expect(t.logs.filter((l) => l.includes('Ajuste o modo'))).toHaveLength(1);
    expect(t.engine.decision()).toMatchObject({ precedence: 'objective-conflict', winner: null });
    // Ajustado o objetivo, volta à Outland legada.
    t.engine.setConfig({ ...DEFAULT_AUTOPILOT, mode: 'outland-farm', objective: 'xp', cooldownSec: 0 });
    t.engine.onHuntChanged(OUTLAND);
    t.run(2);
    expect(t.sent).toContainEqual({ t: 'outland.tier', tier: 3 });
    expect(t.engine.status().warning).toBeNull();
  });

  it('Outland legado conserva a área e o fallback seguro em hunt normal', () => {
    const t = make({ mode: 'outland-farm', objective: 'gold' }, { nivel: 20 });
    t.run(10);
    expect(t.sent.some((m) => m.t === 'outland.tier')).toBe(false);
    expect(t.engine.status().fallback).toMatch(/Outland ainda não liberada no nível 20/);
    const hi = make({ mode: 'outland-farm', objective: 'gold' }, { nivel: 700 }, {}, WITH_OUTLAND);
    hi.engine.onHuntChanged(OUTLAND);
    hi.run(10);
    expect(hi.sent).toEqual([{ t: 'outland.tier', tier: 3 }]);
  });

  it('plano do Completo nunca leva shiny à Outland nem a slug fora do catálogo', () => {
    const catalogs = { hunts: [...HUNTS, { slug: 'out-1', nome: 'O', area: 'outland', nivelMin: 150 }], outlandTiers: OUT_TIERS };
    const t = make({ mode: 'full', objective: 'shiny' }, { nivel: 700 }, { route: () => ({ slug: 'out-1', reason: 'plano' }) }, catalogs);
    t.run(10);
    expect(t.sent.some((m) => m.slug === 'out-1' || m.t === 'outland.tier')).toBe(false);
    expect(t.logs.some((l) => l.includes('incompatível com o objetivo shiny'))).toBe(true);
    const ghost = make({ mode: 'full', objective: 'xp' }, { nivel: 700 }, { route: () => ({ slug: 'fantasma', reason: 'plano' }) });
    ghost.run(10);
    expect(ghost.sent.some((m) => m.slug === 'fantasma')).toBe(false);
    const fine = make({ mode: 'full', objective: 'gold' }, { nivel: 700 }, { route: () => ({ slug: 'a', reason: 'farm de gold' }) });
    fine.run(2);
    expect(fine.sent).toContainEqual({ t: 'hunt.select', slug: 'a' });
    expect(fine.logs.some((l) => l.includes('precedência sobre o objetivo ouro'))).toBe(true);
  });
});

describe('destino pendente, catálogo e leituras da visita', () => {
  it('objetivo novo reavalia o destino pendente; trava válida fica', () => {
    const t = make({ mode: 'meta-rush', objective: 'xp', benchmarkSec: 10 }, { nivel: 20 });
    t.run(1);
    const first = t.engine.status().targetSlug;
    expect(first).not.toBeNull();
    t.engine.setConfig({ ...DEFAULT_AUTOPILOT, mode: 'meta-rush', objective: 'gold', cooldownSec: 0, benchmarkSec: 10 });
    expect(t.engine.status().targetSlug).toBeNull();
    expect(t.logs.some((l) => l.includes('destino pendente') && l.includes('ouro'))).toBe(true);
  });

  it('catálogo novo sem o destino pendente: nunca reenvia slug desconhecido', () => {
    let catalogs: Dict = { hunts: HUNTS };
    const t = make({ mode: 'meta-rush', objective: 'xp' }, { nivel: 20 }, { getCatalogs: () => catalogs });
    t.run(1);
    const pending = t.engine.status().targetSlug!;
    catalogs = { hunts: HUNTS.filter((h) => h.slug !== pending) };
    t.sent.length = 0;
    t.run(60);
    expect(t.sent.some((m) => m.slug === pending)).toBe(false);
    expect(t.logs.some((l) => /atálogo de hunts mudou/.test(l))).toBe(true);
  });

  it('0 candidatas: aviso, sem envio', () => {
    const t = make({ mode: 'meta-rush', objective: 'gold' }, { nivel: 20 }, {}, { hunts: [] });
    t.run(5);
    expect(t.sent).toEqual([]);
  });

  it('leitura da visita (F6) manda sobre o acumulado global e o custo desconhecido não vence', () => {
    const reads: Record<string, ReturnType<FarmReadingsForEngine['current']>> = {
      a: { xpPerHour: measured(100_000, 'xp/h'), netXpPerHour: measured(90_000, 'xp/h'), goldPerHour: measured(80_000, 'gold/h'),
        netGoldPerHour: { value: null, unit: 'gold/h', source: 'none', status: 'unavailable', gap: 'unknown-cost' }, killsPerHour: measured(500, 'kills/h'), shortSample: false },
      b: { xpPerHour: measured(60_000, 'xp/h'), netXpPerHour: measured(60_000, 'xp/h'), goldPerHour: measured(30_000, 'gold/h'),
        netGoldPerHour: measured(25_000, 'gold/h'), killsPerHour: measured(300, 'kills/h'), shortSample: false },
      c: { xpPerHour: measured(999_999, 'xp/h'), netXpPerHour: measured(999_999, 'xp/h'), goldPerHour: measured(1, 'gold/h'),
        netGoldPerHour: measured(1, 'gold/h'), killsPerHour: measured(1, 'kills/h'), shortSample: true },
    };
    const readings: FarmReadingsForEngine = { current: (slug) => reads[slug] ?? null };
    const t = make({ mode: 'manual', objective: 'gold' }, { nivel: 20 }, { readings: () => readings },
      { hunts: [...HUNTS, { slug: 'c', nome: 'C', nivelMin: 5 }] });
    for (const s of ['a', 'b', 'c']) { t.engine.onHuntChanged(s); t.run(2, 30_000); }
    const gold = t.engine.decision();
    expect(gold.winner?.slug).toBe('b');
    expect(gold.winner?.basis).toBe('visit');
    expect(gold.rows.find((r) => r.slug === 'a')?.netGoldPerHour.status).toBe('unavailable');
    expect(gold.rows.find((r) => r.slug === 'c')?.basis).not.toBe('visit'); // amostra curta não entra
    t.engine.setConfig({ ...DEFAULT_AUTOPILOT, mode: 'manual', objective: 'xp' });
    expect(t.engine.decision().winner?.slug).toBe('a');
  });
});

describe('cérebro: candidatas e escolha pelo objetivo (catálogo real de Kanto)', () => {
  const catalog = new SpeciesCatalog();
  catalog.setBase(parseCreatures(species));
  const SQUIRTLE = { id: 11, speciesId: 7, nome: 'Squirtle', level: 30, starter: true, slot: 0, hp: 300, maxHp: 300, atk: 60, def: 60, spAtk: 60, spDef: 60, speed: 60 };
  const hunts = huntCache();

  function smart(cfg: Partial<AutopilotConfig>, level = 30, active = SQUIRTLE) {
    let now = 60_000_000;
    let mem = emptyMemory();
    const estado = mergeEstado(emptyEstado(), { level, nivel: level, activeId: 11, pokemons: { 11: active } });
    const brain = new HuntBrain({
      input: () => buildBrainInput({ estado, catalogs: { hunts: huntsRaw }, species: catalog, serverNow: now, starterFirst: true, shop: [], hunts }),
      memory: () => mem, save: (m) => { mem = m; }, now: () => now,
    });
    const sent: Dict[] = [];
    const logs: string[] = [];
    const engine = new AutopilotEngine({
      send: (m) => { sent.push(m); return true; }, now: () => now, getEstado: () => estado, getCatalogs: () => ({ hunts: huntsRaw }),
      metrics: new MetricsTracker(now), log: (d) => logs.push(d.message), brain: () => brain,
    }, { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', cooldownSec: 0, ...cfg });
    return { engine, sent, logs, brain, tick: () => { engine.tick(); now += 1000; } };
  }

  it('Squirtle: candidatas do starter vêm do catálogo pelas espécies e nunca são desconhecidas', () => {
    const t = smart({ starter: 'squirtle' }, 9);
    t.tick();
    const known = new Set((huntsRaw as { slug: string }[]).map((h) => h.slug));
    const first = t.sent.find((m) => m.t === 'hunt.select');
    expect(first && known.has(String(first.slug))).toBe(true);
    expect(['geodude', 'diglett', 'rhyhorn']).toContain(first!.slug);
  });

  it('Blastoise 189: sair de Geodude sem testar rotas iniciais outra vez', () => {
    const t = smart({ starter: 'squirtle', mode: 'full', objective: 'xp' }, 189,
      { ...SQUIRTLE, speciesId: 9, nome: 'Blastoise', level: 189, hp: 900, maxHp: 900, atk: 390, spAtk: 430, def: 400, spDef: 400 });
    t.brain.record('graveler', 10607705, 30, 0);
    t.engine.onHuntChanged('geodude');
    t.tick();
    expect(t.logs.find(l => l.includes('candidatas'))).toContain('Graveler');
    expect(t.logs.find(l => l.includes('candidatas'))).not.toMatch(/Geodude|Diglett/);
    expect(t.sent.find(m => m.t === 'hunt.select')?.slug).toBe('graveler');
    t.engine.onHuntChanged('graveler');
    expect(t.engine.status().lockUntil).not.toBeNull();
  });

  it('shiny com alvo ausente avisa e cai para o volume; alvo presente restringe às hunts dele', () => {
    const absent = smart({ objective: 'shiny', shinyTargetId: 151 });
    absent.tick();
    expect(absent.logs.some((l) => l.includes('Alvo shiny #151 não aparece'))).toBe(true);
    const present = smart({ objective: 'shiny', shinyTargetId: 74 }); // Geodude
    present.tick();
    expect(present.sent.find((m) => m.t === 'hunt.select')?.slug).toBe('geodude');
    expect(present.brain.targetShare('geodude', 74)).toBe(1);
    expect(present.brain.targetShare('paras', 74)).toBe(0);
  });

  it('queda de teto revalida o destino pendente acima dele, sem reenviar', () => {
    const t = smart({});
    t.tick();
    const first = t.sent.find((m) => m.t === 'hunt.select')!.slug as string;
    const lvl = t.brain.estimate(first)!.level;
    const lower = t.brain.tiers().filter((l) => l < lvl).at(-1)!;
    t.brain.setCeiling(lower, 'teste: time caindo');
    t.sent.length = 0;
    for (let i = 0; i < 30; i++) t.tick();
    expect(t.sent.some((m) => m.slug === first)).toBe(false);
    expect(t.engine.status().targetSlug).not.toBe(first);
    for (const m of t.sent) expect(t.brain.estimate(String(m.slug))!.level).toBeLessThanOrEqual(lower);
  });

  it('ouro: métrica do cérebro sem preço de cura fica com líquido desconhecido', () => {
    const t = smart({ objective: 'gold' });
    const r = t.brain.rank()[0];
    expect(t.brain.metric(r).netGoldPerHour).toBeNull();
    expect(t.brain.metric(r).netXpPerHour).toBe(r.value);
  });
});


function trialVisit(slug: string, rate: number, minutes = 30, pokemonId = 10): FarmCurrent {
  const sample = makeFarmView('ready').current!;
  return {
    ...sample, slug, activeMs: minutes * 60_000, netXpPerHour: measured(rate, 'xp/h', 'event'),
    netGoldPerHour: measured(100, 'gold/h', 'event'), killsPerHour: measured(200, 'kills/h', 'event'),
    deathsPerHour: measured(0, 'deaths/h', 'event'),
    context: { ...sample.context, slug, area: slug === OUTLAND ? 'outland' : 'hunt',
      active: { ...sample.context.active!, pokemonId, speciesId: 9 }, team: [], boosts: [], automation: [] },
  };
}

describe('Comparação automática de XP', () => {
  it('aguarda 30 minutos comparáveis, mantém a melhor e reavalia no desbloqueio de Johto', () => {
    let visit = trialVisit('b', 100);
    const t = make({ mode: 'meta-rush', objective: 'xp' }, { level: 163 }, {
      readings: () => ({ current: () => null, liveVisit: () => visit }),
    }, WITH_OUTLAND);
    t.engine.onHuntChanged('b');
    t.run(1);
    expect(t.sent).toEqual([{ t: 'hunt.select', slug: OUTLAND }]);
    t.engine.onHuntChanged(OUTLAND);
    visit = trialVisit(OUTLAND, 130, 29);
    t.run(1);
    expect(t.logs.some(l => l.includes('Outland escolhida'))).toBe(false);
    visit = trialVisit(OUTLAND, 130);
    t.run(2);
    expect(t.logs.filter(l => l.includes('Outland escolhida'))).toHaveLength(1);
    t.state.level = 200;
    t.run(1);
    expect(t.logs.some(l => l.includes('desbloqueio alcançado'))).toBe(true);
  });

  it('retorna à hunt de referência se a comparação for incompatível', () => {
    let visit = trialVisit('b', 100);
    const t = make({ mode: 'meta-rush', objective: 'xp' }, { level: 163 }, {
      readings: () => ({ current: () => null, liveVisit: () => visit }),
    }, WITH_OUTLAND);
    t.engine.onHuntChanged('b');
    t.run(1);
    t.engine.onHuntChanged(OUTLAND);
    visit = trialVisit(OUTLAND, 130, 30, 11);
    t.run(1);
    expect(t.sent).toContainEqual({ t: 'hunt.select', slug: 'b' });
    expect(t.logs.some(l => l.includes('Outland escolhida'))).toBe(false);
  });
});
