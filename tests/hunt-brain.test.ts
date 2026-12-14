// Cenários reais (contas do Antonio, 2026-12): Kanto Nv 1–40 do welcome e espécies do creatures.json público.
// trainer_main: treinador Nv 25, Squirtle (inicial) Nv 22; trainer_alt_one: treinador Nv 21, Charmander (inicial) Nv 22.
import { describe, expect, it } from 'vitest';
import species from './fixtures/kanto-species.json';
import huntsRaw from './fixtures/kanto-hunts.json';
import { type BrainInput, HuntBrain, captureChance, emptyMemory, estimateHunt, normalizeMemory, scoreCaptureTargets } from '../electron/autopilot/hunt-brain';
import { buildBrainInput, goldPerHp, huntCache } from '../electron/autopilot/brain-input';
import { TYPE_CHART, ownedFighter } from '../electron/autopilot/combat';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { SpeciesCatalog, parseCreatures } from '../electron/autopilot/species';
import { parseHuntCatalog } from '../electron/automation/pokedex';
import { plannedActive, reviewTeam } from '../electron/automation/team-review';
import type { HuntMemoryData } from '../shared/types';
import { MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';
import type { Dict } from '../electron/pokeidle/protocol';

const cat = new SpeciesCatalog();
cat.setBase(parseCreatures(species));
const HUNTS = parseHuntCatalog(huntsRaw);
const levelOf = (slug: string) => HUNTS.find((h) => h.slug === slug)?.level ?? 0;

const SQUIRTLE = { id: 11, speciesId: 7, nome: 'Squirtle', level: 22, starter: true, slot: 0 };
const CHARMANDER = { id: 21, speciesId: 4, nome: 'Charmander', level: 22, starter: true, slot: 0 };

function input(trainerLevel: number, active: Dict, extra: Partial<BrainInput> = {}): BrainInput {
  return {
    trainerLevel, active, hunts: HUNTS, species: (id, n) => cat.find(id, n), table: TYPE_CHART,
    wildHpMult: 5, wildDmgMult: 1.8, xpMult: { trainer: 1.5, pokemon: 1.5 }, dayType: null, shield: true, goldPerHp: 0.5, ...extra,
  };
}

function brainFor(trainerLevel: number, active: Dict, clock: { now: number } = { now: 1_000_000 }, init: HuntMemoryData = emptyMemory()) {
  let mem: HuntMemoryData = init;
  const brain = new HuntBrain({ input: () => input(trainerLevel, active), memory: () => mem, save: (m) => { mem = m; }, now: () => clock.now });
  return { brain, mem: () => mem, clock };
}

describe('cérebro de hunt: estimativa pelas fórmulas do jogo', () => {
  it('dia de Inseto reduz XP/h contra Venonat; AoE em pares eleva os abates com o mesmo tempo por alvo', () => {
    const hunt = HUNTS.find((h) => h.slug === 'venonat')!;
    const me = ownedFighter(CHARMANDER, cat.get(4)!);
    const base = input(21, CHARMANDER, { shield: false });
    const normal = estimateHunt(hunt, me, base)!;
    const seasonal = estimateHunt(hunt, me, { ...base, dayType: 'BUG' })!;
    const aoe = estimateHunt(hunt, me, base, 1, 2)!;
    expect(normal.viable).toBe(true);
    expect(seasonal.trainerXpPerHour).toBeLessThan(normal.trainerXpPerHour * 0.75);
    expect(seasonal.killSec).toBeGreaterThan(normal.killSec!);
    expect(aoe.killSec).toBe(normal.killSec);
    expect(aoe.killsPerHour).toBeGreaterThan(normal.killsPerHour);
    expect(aoe.trainerXpPerHour).toBeGreaterThan(normal.trainerXpPerHour);
    expect(Math.abs(aoe.trainerXpPerHour - aoe.killsPerHour * aoe.xpPerKill * base.xpMult.trainer))
      .toBeLessThanOrEqual(aoe.xpPerKill * base.xpMult.trainer / 2 + 0.5);
  });

  it('tipo errado não rende: Charmander na hunt de Charmander/Squirtle é inviável, Bulbasaur (Planta) rende', () => {
    const me = ownedFighter(CHARMANDER, cat.get(4)!);
    const i = input(21, CHARMANDER);
    const fire = estimateHunt(HUNTS.find((h) => h.slug === 'squirtle')!, me, i)!;
    const grass = estimateHunt(HUNTS.find((h) => h.slug === 'bulbasaur')!, me, i)!;
    expect(fire.viable).toBe(false);
    expect(fire.netXpPerHour).toBe(0);
    expect(grass.viable).toBe(true);
    expect(grass.eff).toBeGreaterThan(2);
    expect(grass.netXpPerHour).toBeGreaterThan(0);
  });

  it('nível 25 não fica em hunt Nv 10: com o medido na hunt Nv 20, a melhor é Nv 20 e rende bem mais que a Nv 10', () => {
    const { brain } = brainFor(25, SQUIRTLE);
    // Antes de medir, as candidatas já incluem o degrau mais alto que o Squirtle aguenta.
    const cands = brain.candidates(brain.rank());
    expect(cands.some((c) => c.level === 20)).toBe(true);
    // Medido ao vivo: ~150 mil XP/h na hunt do Charmander (Água vs Fogo).
    brain.record('charmander', 150_000, 10, 0);
    const ranked = brain.rank();
    expect(ranked[0].level).toBe(20);
    const best10 = ranked.find((r) => r.level === 10)!;
    expect(ranked[0].value).toBeGreaterThan(best10.value * 1.3);
    const why = brain.explain(ranked[0], ranked);
    expect(why).toMatch(/Nv 20/);
    expect(why).toMatch(/XP\/h/);
    expect(why).toMatch(/menos|não rende/);
  });

  it('time fraco (trainer_alt_one) fica onde aguenta: medido baixo não empurra para Nv 20 de tipo ruim', () => {
    const { brain } = brainFor(21, CHARMANDER);
    brain.record('bulbasaur', 35_000, 10, 0);
    const ranked = brain.rank();
    const charm = ranked.find((r) => r.slug === 'charmander')!;
    const squirt = ranked.find((r) => r.slug === 'squirtle')!;
    expect(charm.viable && squirt.viable).toBe(false);
    expect(ranked[0].viable).toBe(true);
    expect(ranked[0].value).toBeGreaterThan(20_000);
  });

  it('treino do time: a medição vai para quem lutou de fato, não para o inicial planejado', () => {
    let mem: HuntMemoryData = emptyMemory();
    const trainee = { id: 31, speciesId: 1, nome: 'Bulbasaur', level: 14, slot: 1 };
    const brain = new HuntBrain({ input: () => input(25, SQUIRTLE, { inField: trainee }), memory: () => mem, save: (m) => { mem = m; }, now: () => 1_000_000 });
    brain.record('bulbasaur', 40_000, 10, 0);
    const sample = JSON.stringify(mem);
    expect(sample).toContain('"speciesId":1');
    expect(sample).not.toContain('"speciesId":7');
    // Sem treino (em campo = planejado), segue no inicial.
    let mem2: HuntMemoryData = emptyMemory();
    const b2 = new HuntBrain({ input: () => input(25, SQUIRTLE, { inField: SQUIRTLE }), memory: () => mem2, save: (m) => { mem2 = m; }, now: () => 1_000_000 });
    b2.record('bulbasaur', 40_000, 10, 0);
    expect(JSON.stringify(mem2)).toContain('"speciesId":7');
  });

  it('nocaute medido marca a hunt como arriscada para aquele pokémon', () => {
    const { brain } = brainFor(25, SQUIRTLE);
    brain.record('charmander', 150_000, 10, 0);
    brain.record('charmander', 0, 1, 2);
    const r = brain.rank().find((x) => x.slug === 'charmander')!;
    expect(r.risk).not.toBe('low');
    expect(brain.metric(r).risk).toBe(r.risk);
  });

  it('memória persistida normaliza lixo e guarda o teto', () => {
    expect(normalizeMemory(null)).toEqual({ samples: [], ceiling: null });
    expect(normalizeMemory({ samples: [{ slug: 'x' }, { slug: 'y', at: 1, minutes: 2, xph: 3, deaths: 0 }], ceiling: 10 }).samples).toHaveLength(1);
    const { brain, mem } = brainFor(25, SQUIRTLE);
    expect(brain.stepDown(20)).toBe(10);
    expect(mem().ceiling).toBe(10);
    expect(brain.rank().every((r) => r.level <= 10)).toBe(true);
    expect(brain.stepUp()).toBeNull(); // 20 é o topo liberado: sem teto
  });
});

describe('cérebro no motor (Meta Rush / Autopilot completo)', () => {
  function setup(trainerLevel: number, active: Dict, opts: { struggling?: () => string | null; memory?: HuntMemoryData } = {}) {
    const clock = { now: 10_000_000 };
    const { brain, mem } = brainFor(trainerLevel, active, clock, opts.memory);
    const sent: Dict[] = [];
    const logs: string[] = [];
    const metrics = new MetricsTracker(clock.now);
    const estado = mergeEstado(emptyEstado(), { cheio: true, level: trainerLevel, pokemons: [] });
    const engine = new AutopilotEngine({
      send: (m) => { sent.push(m); return true; },
      now: () => clock.now,
      getEstado: () => estado,
      getCatalogs: () => ({ hunts: huntsRaw }),
      metrics,
      log: (d) => logs.push(d.message),
      struggling: opts.struggling,
      brain: () => brain,
    }, { ...DEFAULT_AUTOPILOT, mode: 'meta-rush' });
    const lastSlug = () => String(sent.filter((m) => m.t === 'hunt.select').at(-1)?.slug ?? '');
    /** Fica na hunt pedida por `sec` segundos ganhando XP no ritmo dado. */
    const stay = (xph: (slug: string) => number, sec: number) => {
      const slug = lastSlug();
      engine.onHuntChanged(slug);
      for (let t = 0; t < sec; t += 10) { clock.now += 10_000; metrics.addXp(clock.now, Math.round(xph(slug) / 360)); engine.tick(); }
    };
    /** Benchmark até travar (cada candidata ~100 s). */
    const benchToLock = (xph: (slug: string) => number) => {
      for (let i = 0; i < 8 && engine.status().phase !== 'locked'; i++) { stay(xph, 100); clock.now += 11_000; engine.tick(); }
    };
    return { engine, brain, mem, sent, logs, clock, lastSlug, stay, estado: estado as Dict, metrics, benchToLock };
  }
  // Ritmo "real" do Squirtle Nv 22: hunt Nv 20 de tipo bom ~150 mil/h, Nv 10 ~60 mil/h.
  const realXp = (slug: string) => (levelOf(slug) >= 20 ? 150_000 : levelOf(slug) >= 10 ? 60_000 : 10_000);

  it('Squirtle Nv 22 (treinador 25): mede as candidatas do cérebro e trava numa hunt Nv 20, com explicação', () => {
    const s = setup(25, SQUIRTLE);
    s.engine.tick();
    expect(s.logs.some((l) => l.startsWith('Cérebro (Squirtle Nv 22'))).toBe(true);
    for (let i = 0; i < 6 && s.engine.status().phase !== 'locked'; i++) { s.stay(realXp, 100); s.clock.now += 11_000; s.engine.tick(); }
    const st = s.engine.status();
    expect(st.phase).toBe('locked');
    expect(levelOf(s.lastSlug())).toBe(20);
    expect(s.logs.some((l) => /^Cérebro: .*Nv 20.*XP\/h/.test(l))).toBe(true);
    expect(st.brain?.why).toMatch(/Nv 20/);
    expect(s.mem().samples.length).toBeGreaterThan(0); // benchmark guardado em disco (record.huntMemory)
  });

  it('time fraco desce: caindo no Centro, o teto vai para o degrau abaixo da hunt atual', () => {
    let hard: string | null = null;
    const s = setup(25, SQUIRTLE, { struggling: () => hard });
    s.engine.tick();
    s.engine.onHuntChanged('charmander');
    hard = 'Time caindo no Centro (3 nocautes em 30 min).';
    s.clock.now += 11_000;
    s.engine.tick();
    expect(s.brain.ceiling).toBe(10);
    expect(s.logs.some((l) => /Teto das hunts desce para Nv 10/.test(l))).toBe(true);
    expect(levelOf(s.lastSlug())).toBeLessThanOrEqual(10);
  });

  it('time forte sobe: bloco inteiro sem nocaute tira o teto um degrau por vez', () => {
    const s = setup(25, SQUIRTLE);
    s.brain.ceiling = 10;
    s.engine.tick();
    for (let i = 0; i < 6 && s.engine.status().phase !== 'locked'; i++) { s.stay(realXp, 100); s.clock.now += 11_000; s.engine.tick(); }
    expect(s.engine.status().phase).toBe('locked');
    expect(levelOf(s.lastSlug())).toBeLessThanOrEqual(10);
    s.stay(realXp, 10 * 60 + 30); // lock de 10 min sem nocaute
    expect(s.brain.ceiling).toBeNull();
    expect(s.logs.some((l) => /sem nocaute.*teto removido/.test(l))).toBe(true);
  });

  it('nocaute durante o bloco vira medição com morte (risco) e não sobe o teto', () => {
    const s = setup(25, SQUIRTLE);
    s.brain.ceiling = 10;
    s.engine.tick();
    for (let i = 0; i < 6 && s.engine.status().phase !== 'locked'; i++) { s.stay(realXp, 100); s.clock.now += 11_000; s.engine.tick(); }
    const slug = s.lastSlug();
    s.stay(realXp, 120);
    s.engine.onWipe();
    expect(s.mem().samples.some((x) => x.slug === slug && x.deaths > 0)).toBe(true);
    s.stay(realXp, 9 * 60);
    expect(s.brain.ceiling).toBe(10);
  });
});

describe('teto das hunts: trainer_main (Squirtle Nv 32, treinador 32) preso em Nv 10', () => {
  const SQ32 = { ...SQUIRTLE, level: 32 };
  // Medido ao vivo em 2026-12-11: Rhyhorn Nv 30 ~281 mil XP/h, Vulpix Nv 20 ~209 mil, Diglett Nv 10 ~133 mil.
  const live = (slug: string) => (levelOf(slug) >= 30 ? 280_000 : levelOf(slug) >= 20 ? 200_000 : levelOf(slug) >= 10 ? 130_000 : 20_000);
  const clock0 = 10_000_000;

  function setup(memory: HuntMemoryData, opts: { struggling?: () => string | null; active?: Dict } = {}) {
    const clock = { now: clock0 };
    const { brain, mem } = brainFor(32, opts.active ?? SQ32, clock, memory);
    const sent: Dict[] = [];
    const logs: string[] = [];
    const metrics = new MetricsTracker(clock.now);
    const estado = mergeEstado(emptyEstado(), { cheio: true, level: 32, pokemons: [] });
    const engine = new AutopilotEngine({
      send: (m) => { sent.push(m); return true; }, now: () => clock.now, getEstado: () => estado, getCatalogs: () => ({ hunts: huntsRaw }),
      metrics, log: (d) => logs.push(d.message), struggling: opts.struggling, brain: () => brain,
    }, { ...DEFAULT_AUTOPILOT, mode: 'meta-rush' });
    const lastSlug = () => String(sent.filter((m) => m.t === 'hunt.select').at(-1)?.slug ?? '');
    const stay = (sec: number) => {
      engine.onHuntChanged(lastSlug());
      for (let t = 0; t < sec; t += 10) { clock.now += 10_000; metrics.addXp(clock.now, Math.round(live(lastSlug()) / 360)); engine.tick(); }
    };
    const benchToLock = () => { for (let i = 0; i < 8 && engine.status().phase !== 'locked'; i++) { stay(100); clock.now += 11_000; engine.tick(); } };
    return { engine, brain, mem, sent, logs, clock, estado: estado as Dict, lastSlug, stay, benchToLock };
  }

  it('dois nocautes em slugs distintos invalidam a rodada e respeitam exclusão total', () => {
    const s = setup({ samples: [], ceiling: 20, ceilingAt: clock0 }, { struggling: () => 'Time caindo' });
    s.engine.tick();
    const top = s.brain.rank().filter(r => r.level === 20);
    for (const h of top.slice(0, 2)) {
      s.engine.onHuntChanged(h.slug);
      s.clock.now += 21_000;
      s.engine.onWipe();
    }
    expect(s.brain.ceiling).toBe(10);
    expect(s.engine.status().targetSlug).toBeNull();
    s.engine.tick();
    expect(levelOf(s.lastSlug())).toBeLessThanOrEqual(10);
    for (const h of s.brain.rank()) s.engine.onStall(h.slug, 120_000, 5);
    const count = s.sent.length;
    s.clock.now += 21_000;
    s.engine.tick();
    expect(s.sent).toHaveLength(count);
    expect(s.engine.status()).toMatchObject({ targetSlug: null, lockUntil: null });
  });

  it('teto Nv 10 antigo (sem origem, gravado no tempo do bug do Centro) vence e o benchmark volta a medir Nv 30', () => {
    const s = setup({ samples: [], ceiling: 10 }); // exatamente o que está no accounts.json da conta
    s.engine.tick();
    expect(s.brain.ceiling).toBeNull();
    expect(s.logs.some((l) => /^Teto Nv 10 venceu \(sem origem registrada/.test(l))).toBe(true);
    s.benchToLock();
    expect(levelOf(s.lastSlug())).toBe(30);
  });

  it('teto vence com o tempo (2 h) e quando o ativo sobe 3 níveis desde que foi definido', () => {
    const old = setup({ samples: [], ceiling: 10, ceilingAt: clock0 - 2 * 3_600_000, ceilingWhy: 'nocaute em vulpix', ceilingBy: { speciesId: 7, level: 31 } });
    old.engine.tick();
    expect(old.brain.ceiling).toBeNull();
    expect(old.logs.some((l) => /Teto Nv 10 venceu \(definido há 120 min \(nocaute em vulpix\)\)/.test(l))).toBe(true);
    const grown = setup({ samples: [], ceiling: 20, ceilingAt: clock0 - 30 * 60_000, ceilingWhy: 'x', ceilingBy: { speciesId: 7, level: 29 } });
    grown.engine.tick();
    expect(grown.brain.ceiling).toBeNull();
    expect(grown.logs.some((l) => /ativo Nv 29; agora Squirtle Nv 32/.test(l))).toBe(true);
    const fresh = setup({ samples: [], ceiling: 20, ceilingAt: clock0 - 30 * 60_000, ceilingWhy: 'x', ceilingBy: { speciesId: 7, level: 31 } });
    fresh.engine.tick();
    expect(fresh.brain.ceiling).toBe(20);
  });

  it('teto recupera: um lock de combate sem nocaute sobe Nv 10 → Nv 20 e o log diz o motivo e quanto falta', () => {
    const s = setup({ samples: [], ceiling: 10, ceilingAt: clock0, ceilingWhy: 'time caindo no Centro (hunt Nv 20)', ceilingBy: { speciesId: 7, level: 32 } });
    s.engine.tick();
    expect(s.logs.some((l) => /^Cérebro \(Squirtle Nv 32, teto Nv 10: time caindo no Centro \(hunt Nv 20\), há 0 min; sobe com mais 10 min sem nocaute\)/.test(l))).toBe(true);
    s.benchToLock();
    expect(levelOf(s.lastSlug())).toBeLessThanOrEqual(10);
    s.stay(10 * 60);
    expect(s.brain.ceiling).toBe(20);
    expect(s.logs.some((l) => /min de combate sem nocaute: teto sobe de Nv 10 para Nv 20/.test(l))).toBe(true);
    // Mais um lock limpo: 30 é o topo liberado (treinador 32), então o teto sai.
    s.stay(11 * 60);
    s.benchToLock();
    s.stay(11 * 60);
    expect(s.brain.ceiling).toBeNull();
  });

  it('com o time "caindo" (Economia lembra 2 h de nocautes) o teto também recupera, com o dobro de tempo limpo', () => {
    const s = setup({ samples: [], ceiling: 10, ceilingAt: clock0, ceilingWhy: 'x', ceilingBy: { speciesId: 7, level: 32 } }, { struggling: () => 'Time caindo no Centro a cada ~10 min.' });
    s.engine.tick();
    s.benchToLock();
    s.stay(10 * 60);
    expect(s.brain.ceiling).toBe(10);
    s.stay(11 * 60);
    s.benchToLock();
    s.stay(5 * 60);
    expect(s.brain.ceiling).toBe(20);
  });

  it('um nocaute chega em dobro (evento do jogo + chegada no Centro) e conta uma vez: sem quarentena, uma morte', () => {
    const s = setup({ samples: [], ceiling: null });
    s.engine.tick();
    s.benchToLock();
    const slug = s.lastSlug();
    s.stay(120);
    s.engine.onWipe(); // morte com wipe
    s.engine.onWipe(); // evento wipe
    s.estado.noCentro = true;
    s.clock.now += 1000;
    s.engine.tick(); // chegada no Centro
    expect(s.engine.isQuarantined(slug)).toBe(false);
    expect(s.mem().samples.filter((x) => x.slug === slug && x.deaths > 0)).toHaveLength(1);
  });

  it('ida ao Centro sem combate real não é nocaute', () => {
    const s = setup({ samples: [], ceiling: null });
    s.engine.tick();
    s.engine.onHuntChanged('vulpix');
    s.clock.now += 5 * 60_000; // parado, sem XP nem abate
    s.estado.noCentro = true;
    s.engine.tick();
    expect(s.mem().samples.some((x) => x.deaths > 0)).toBe(false);
  });

  it('time caindo: um nocaute em Vulpix Nv 20 não derruba o teto para Nv 10; o segundo em 30 min derruba', () => {
    let hard: string | null = null;
    const s = setup({ samples: [], ceiling: null }, { struggling: () => hard });
    s.engine.tick();
    s.engine.onHuntChanged('rhyhorn');
    hard = 'Time caindo no Centro a cada ~10 min: a hunt está forte demais para o time.';
    s.clock.now += 11_000;
    s.engine.tick();
    expect(s.brain.ceiling).toBe(20); // desce um degrau abaixo da Nv 30 onde caiu
    expect(s.brain.ceilingInfo()?.why).toMatch(/hunt Nv 30/);
    s.engine.onHuntChanged('vulpix');
    s.clock.now += 5 * 60_000;
    s.engine.onWipe();
    expect(s.brain.ceiling).toBe(20);
    expect(s.logs.some((l) => /Nocaute em vulpix \(Nv 20\) com o time caindo: 1\/2/.test(l))).toBe(true);
    s.clock.now += 10 * 60_000;
    s.engine.onWipe();
    expect(s.brain.ceiling).toBe(10);
    expect(s.logs.some((l) => /2 nocautes em hunt Nv 20\+ .*teto das hunts desce para Nv 10/.test(l))).toBe(true);
  });
});

describe('captura pelo cérebro', () => {
  it('captura prefere a hunt certa: fora a hunt onde o ativo não mata, na frente a de melhor chance × XP/h', () => {
    const { brain } = brainFor(21, CHARMANDER);
    brain.record('bulbasaur', 35_000, 10, 0);
    const ranked = brain.rank({ ignoreCeiling: true });
    const est = (slug: string) => ranked.find((r) => r.slug === slug) ?? null;
    const scores = scoreCaptureTargets([
      { pokeId: 7, slug: 'squirtle', preferred: false }, // Fogo vs Água: inviável
      { pokeId: 1, slug: 'bulbasaur', preferred: false },
      { pokeId: 13, slug: 'weedle', preferred: false },
    ], est, (id) => captureChance(1, id === 7 ? 20 : 20), 20);
    const by = new Map(scores.map((s) => [s.pokeId, s]));
    expect(by.get(7)!.viable).toBe(false);
    expect(by.get(7)!.score).toBe(0);
    expect(by.get(1)!.score).toBeGreaterThan(0);
    expect(captureChance(1, 20)).toBeGreaterThan(captureChance(1, 100));
  });
});

describe('revisor de time', () => {
  const stones = { FIRE: { itemId: 9001, nome: 'Fire Stone' }, WATER: { itemId: 9002, nome: 'Water Stone' } };
  const team = (extra: Dict = {}) => ({
    level: 21, activeId: 31,
    pokemons: [
      { ...CHARMANDER, ivs: { hp: 27, atk: 27, def: 27, spAtk: 27, spDef: 27, speed: 27 }, quality: 1.6, potencia: 1, ...extra },
      { id: 31, speciesId: 69, nome: 'Bellsprout', level: 9, slot: 1, ivs: { hp: 5, atk: 8, def: 3, spAtk: 10, spDef: 4, speed: 6 }, potencia: 1 },
      { id: 32, speciesId: 11, nome: 'Metapod', level: 18, slot: 2, ivs: { hp: 25, atk: 25, def: 25, spAtk: 25, spDef: 25, speed: 25 }, potencia: 3 },
    ],
  });

  it('inicial primeiro: o Charmander é o foco mesmo com outro em campo', () => {
    expect(Number(plannedActive(team(), true)?.id)).toBe(21);
    expect(Number(plannedActive({ ...team(), pokemons: team().pokemons.slice(1) }, true)?.id)).toBe(32);
  });

  it('evolução sugerida: Charmander pede Nv 40 e Fire Stone; com os dois, sugere evoluir (não evolui sozinho)', () => {
    const r = reviewTeam({ estado: team(), trainerLevel: 21, starterFirst: true, species: (id, n) => cat.find(id, n), stones });
    const ch = r!.members.find((m) => m.id === 21)!;
    expect(ch.role).toBe('foco');
    expect(ch.evolve).toMatch(/Charmeleon no Nv 40 com Fire Stone \(0 na bolsa\)/);
    expect(ch.evolveReady).toBe(false);
    const ready = reviewTeam({ estado: { ...team({ level: 40 }), items: { 9001: 1 } }, trainerLevel: 40, starterFirst: true, species: (id, n) => cat.find(id, n), stones });
    expect(ready!.members.find((m) => m.id === 21)!.evolveReady).toBe(true);
    expect(ready!.suggestions.some((s) => /pode evoluir para Charmeleon.*não volta/.test(s))).toBe(true);
  });

  it('papéis: Bellsprout Nv 9 de IV baixo é peso morto, Metapod bom atrás do foco vai para treino', () => {
    const r = reviewTeam({ estado: team(), trainerLevel: 21, starterFirst: true, species: (id, n) => cat.find(id, n), stones })!;
    expect(r.members.find((m) => m.id === 31)!.role).toBe('peso-morto');
    expect(r.members.find((m) => m.id === 31)!.inField).toBe(true);
    expect(r.members.find((m) => m.id === 32)!.role).toBe('reserva');
    expect(r.suggestions.some((s) => /Peso morto.*Bellsprout/.test(s))).toBe(true);
  });

  it('compara o time na hunt atual (tipo vs mobs) e sugere a troca sem fazer', () => {
    const { brain } = brainFor(21, CHARMANDER);
    const r = reviewTeam({
      estado: team(), trainerLevel: 21, starterFirst: true, species: (id, n) => cat.find(id, n), stones,
      huntSlug: 'squirtle', huntName: 'Squirtle', estimate: (pk, slug) => brain.estimateFor(pk, slug),
    })!;
    expect(r.members.find((m) => m.id === 21)!.hereXph).toBe(0);
    expect(r.suggestions.some((s) => /Charmander não rende em Squirtle/.test(s))).toBe(true);
  });
});

describe('entrada do cérebro pelo estado', () => {
  it('VIP, boost de XP, escudo do novato, custo de poção e inicial primeiro', () => {
    const estado = {
      level: 25, activeId: 99,
      loja: { vip: true, vipAte: 0, boosts: { xp: 2_000_000 }, medianaServidor: 1605 },
      diaSazonal: { tipo: 'FIRE' },
      pokemons: [{ ...SQUIRTLE, maxHp: 400 }, { id: 99, speciesId: 4, nome: 'Charmander', level: 24, slot: 1, maxHp: 400 }],
    };
    const i = buildBrainInput({
      estado, catalogs: { hunts: huntsRaw, multHpSelvagem: 5, multDanoSelvagem: 1.8 }, species: cat, serverNow: 1_000_000, starterFirst: true,
      shop: [{ kind: 'item', id: 1, name: 'Potion', category: 'heal', price: 100, buyable: true, healAmount: 200 }], hunts: huntCache(),
    })!;
    expect(Number(i.active?.id)).toBe(11);
    expect(i.xpMult.trainer).toBeCloseTo(2.25);
    expect(i.xpMult.pokemon).toBeCloseTo(1.5);
    expect(i.shield).toBe(true);
    expect(i.dayType).toBe('FIRE');
    expect(i.goldPerHp).toBeCloseTo(0.5);
    expect(goldPerHp([], 100)).toBeNull();
  });
});

it('reprojeta abates com bônus vigente, isolando indivíduos e condições de combate', () => {
  let memory = emptyMemory();
  const i = input(25, { ...SQUIRTLE });
  const brain = new HuntBrain({ input: () => i, now: () => 1, memory: () => memory, save: m => { memory = m; } });
  brain.record('charmander', 100000, 5, 0, 300);
  i.xpMult.trainer = 1;
  brain.record('charmander', 90000, 5, 0, 400);
  const route = brain.estimate('charmander')!;
  expect(route.measured).toMatchObject({ minutes: 10, kph: 350, xph: 350 * route.xpPerKill });
  i.active = { ...SQUIRTLE, id: 42 };
  expect(brain.fresh('charmander')).toBe(false);
  i.active = SQUIRTLE;
  i.dayType = 'BUG';
  expect(brain.estimate('charmander')?.measured).toBeNull();
});

it('interrompe a amostra ao mudar o ativo, vencer o bônus ou desconectar', () => {
  let memory = emptyMemory();
  const i = input(25, SQUIRTLE);
  let now = 1_000_000;
  const brain = new HuntBrain({ input: () => i, now: () => now, memory: () => memory, save: m => { memory = m; } });
  const metrics = new MetricsTracker(now);
  const engine = new AutopilotEngine({
    now: () => now, send: () => true, brain: () => brain, metrics, log: () => {},
    getEstado: () => mergeEstado(emptyEstado(), { level: 25 }), getCatalogs: () => ({ hunts: huntsRaw }),
  }, { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', benchmarkSec: 30 });
  engine.tick();
  engine.onHuntChanged(engine.status().targetSlug!);
  const advance = () => { now += 20_000; metrics.addXp(now, 200); engine.tick(); };
  advance();
  i.inField = CHARMANDER;
  advance();
  i.xpMult.trainer = 1;
  advance();
  advance();
  engine.onDisconnect();
  advance();
  expect(memory.samples).toHaveLength(0);
  expect(engine.status().lockUntil).toBeNull();
  engine.onHuntChanged(engine.status().targetSlug!);
  advance(); advance();
  expect(memory.samples[0]).toMatchObject({ speciesId: 4, mult: 1, xph: 36000 });
});

it('level-up do ativo não descarta a medição nem reinicia a janela do motor', () => {
  let memory = emptyMemory();
  const i = input(25, { ...SQUIRTLE });
  const brain = new HuntBrain({ input: () => i, now: () => 1, memory: () => memory, save: m => { memory = m; } });
  brain.record('charmander', 100000, 5, 0, 300);
  const key = brain.measurementKey();
  i.active = { ...SQUIRTLE, level: SQUIRTLE.level + 2 };
  expect(brain.measurementKey()).toBe(key);
  expect(brain.estimate('charmander')?.measured).toMatchObject({ minutes: 5, kph: 300 });
});

it('rounding noise in XP does not reset the benchmark, but a real boost does', () => {
  const i = input(189, { ...SQUIRTLE });
  const brain = new HuntBrain({ input: () => i, now: () => 1, memory: emptyMemory, save: () => {} });
  i.xpMult.trainer = 2.38045738;
  const key = brain.measurementKey();
  i.xpMult.trainer = 2.38049267;
  expect(brain.measurementKey()).toBe(key);
  i.xpMult.trainer = 2.5;
  expect(brain.measurementKey()).not.toBe(key);
});
