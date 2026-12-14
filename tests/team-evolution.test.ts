// Evoluir sozinho e treinar o time (roadmap item 26), as duas desligadas por padrão.
// Cenário real (accounts.json/events.ndjson, 2026-12-11): trainer_main, treinador Nv 43, Squirtle inicial evoluiu para
// Wartortle no Nv 40–41 (o XP/h medido em Rhyhorn foi de ~360 mil para ~1 milhão) e capturou um Rhyhorn Nv 30.
import { describe, expect, it } from 'vitest';
import species from './fixtures/kanto-species.json';
import { SpeciesCatalog, parseCreatures } from '../electron/autopilot/species';
import type { HuntBrain, HuntEstimate, RankedHunt } from '../electron/autopilot/hunt-brain';
import { MIN_SAMPLE_MS, ProgressionRunner, TRAIN_BAN_MS, TRAIN_MIN_RATIO } from '../electron/automation/progression';
import { BRANCHED_EVOLUTION, evolveHold, evolveInfo, planEvolution, reviewTeam } from '../electron/automation/team-review';
import { DEFAULT_PROGRESSION, type ProgressionConfig, normalizeProgression } from '../shared/types';
import type { Dict } from '../electron/pokeidle/protocol';

const cat = new SpeciesCatalog();
cat.setBase(parseCreatures(species));
const sp = (id: number, n?: string) => cat.find(id, n);
const STONES = { WATER: { itemId: 142, nome: 'Water Stone' }, GROUND: { itemId: 40, nome: 'Earth Stone' }, GRASS: { itemId: 76, nome: 'Leaf Stone' } };
const MIN = 60_000;

const SQUIRTLE = { id: 11, speciesId: 7, nome: 'Squirtle', level: 40, starter: true, slot: 0, hp: 300, maxHp: 300 };
const WARTORTLE = { id: 11, speciesId: 8, nome: 'Wartortle', level: 42, starter: true, slot: 0, hp: 400, maxHp: 400 };
const RHYHORN = { id: 77, speciesId: 111, nome: 'Rhyhorn', level: 30, slot: 1, hp: 200, maxHp: 200, potencia: 1, ivs: { hp: 20, atk: 22, def: 18, spAtk: 10, spDef: 15, speed: 12 } };

describe('evolução: o que falta e quem pode evoluir sozinho', () => {
  const estado = (extra: Dict = {}, items: Dict = { 142: 1 }) => ({ level: 41, activeId: 11, items, pokemons: [{ ...SQUIRTLE, ...extra }, RHYHORN] });
  const plan = (e: Dict, noEvolve: number[] = [], skip: number[] = []) =>
    planEvolution({ estado: e, starterFirst: true, species: sp, stones: STONES, noEvolve: new Set(noEvolve), skip: new Set(skip) });

  it('Squirtle Nv 40 com Water Stone na bolsa: evolui para Wartortle (alvo 8)', () => {
    expect(plan(estado())).toMatchObject({ pokemonId: 11, alvoId: 8, to: 'Wartortle', stone: 'Water Stone', stoneItemId: 142 });
  });

  it('respeita o pedido do jogador, shiny, falta de nível e falta de pedra', () => {
    expect(plan(estado(), [11])).toBeNull();
    expect(plan(estado({ shiny: true }))).toBeNull();
    expect(plan(estado({ level: 38 }))).toBeNull();
    expect(plan(estado({}, {}))).toBeNull();
    const sq = estado({ level: 38 }).pokemons[0];
    const evo = evolveInfo(sq, sp(7), { species: (id) => sp(id), stones: STONES, estado: estado() });
    expect(evo?.levelsLeft).toBe(2);
    expect(evolveHold(sq, sp(7), evo, new Set())).toBe('faltam 2 níveis');
    const noStone = estado({}, {});
    expect(evolveHold(noStone.pokemons[0], sp(7), evolveInfo(noStone.pokemons[0], sp(7), { species: (id) => sp(id), stones: STONES, estado: noStone }), new Set()))
      .toMatch(/sem Water Stone.*não compro/);
  });

  it('evolução com mais de um destino (Gloom) fica com o jogador', () => {
    expect(BRANCHED_EVOLUTION.has(44)).toBe(true);
    const e = { level: 70, activeId: 5, items: { 76: 3 }, pokemons: [{ id: 5, speciesId: 44, nome: 'Gloom', level: 65, slot: 0 }] };
    expect(plan(e)).toBeNull();
  });

  it('pula quem o jogo já recusou e passa para o próximo do time', () => {
    const e = { level: 81, activeId: 11, items: { 142: 1, 40: 1 }, pokemons: [{ ...SQUIRTLE, level: 41 }, { ...RHYHORN, level: 80 }] };
    expect(plan(e)?.pokemonId).toBe(11);
    expect(plan(e, [], [11])).toMatchObject({ pokemonId: 77, alvoId: 112, stone: 'Earth Stone' });
  });

  it('config: as duas opções nascem desligadas e a lista de "não evoluir" é limpa', () => {
    expect(DEFAULT_PROGRESSION.autoEvolve).toBe(false);
    expect(DEFAULT_PROGRESSION.trainTeam).toBe(false);
    expect(normalizeProgression({ noEvolve: [11, 11, -1, 2.5, '7' as unknown as number] }).noEvolve).toEqual([11, 7]);
    expect(normalizeProgression({}).noEvolve).toEqual([]);
  });
});

// ---------------------------------------------------------------- runner
const RAW_HUNTS = [
  { slug: 'rhyhorn', nome: 'Rhyhorn', area: 'kanto', nivel: 30, especies: [{ pokeId: 111, nome: 'Rhyhorn', pontos: 15 }] },
  { slug: 'graveler', nome: 'Graveler', area: 'kanto', nivel: 40, especies: [{ pokeId: 75, nome: 'Graveler', pontos: 15 }] },
  { slug: 'caterpie', nome: 'Caterpie', area: 'kanto', nivel: 1, especies: [{ pokeId: 10, nome: 'Caterpie', pontos: 15 }] },
];

type Est = Partial<HuntEstimate> & { trainerXpPerHour: number };
const est = (e: Est): HuntEstimate => ({
  slug: 'x', name: 'x', level: 30, mobNames: '', mobTypes: [], eff: 2, attackType: 'WATER', killSec: 10, killsPerHour: 360, xpPerKill: 548,
  pokemonXpPerHour: e.trainerXpPerHour, goldPerHour: 0, hpLossPerKill: 0.05, risk: 'low', viable: true, potionGoldPerHour: null,
  deathsPerHour: 0, deathXpCost: 0,
  netXpPerHour: e.trainerXpPerHour, ...e,
});

function harness(opts: { estado?: Dict; cfg?: Partial<ProgressionConfig>; focus?: Est; trainee?: Record<string, Est> } = {}) {
  let now = 1_797_020_000_000;
  const sent: Dict[] = [];
  const logs: string[] = [];
  const milestones: { at: number; text: string }[] = [];
  const st = {
    estado: {
      level: 43, gold: 500_000, activeId: 11, loja: { vip: true }, pokedex: {}, items: {},
      pokemons: { 11: { ...WARTORTLE }, 77: { ...RHYHORN } },
      ...opts.estado,
    } as Dict,
    hunt: 'rhyhorn' as string | null,
    xp: 0,
    // Medido ao vivo: Wartortle Nv 41 ~1 milhão de XP/h em Rhyhorn.
    rate: 1_000_000,
    focus: opts.focus ?? { trainerXpPerHour: 300_000 },
    trainee: opts.trainee ?? { rhyhorn: { trainerXpPerHour: 200_000, pokemonXpPerHour: 200_000 } },
  };
  const brain = {
    ready: () => true,
    activeLabel: () => 'Wartortle Nv 42',
    rank: () => [],
    estimate: (slug: string) => ({ ...est({ ...st.focus, slug }), value: st.focus.trainerXpPerHour * 3, measured: null }) as RankedHunt,
    estimateFor: (pk: Dict, slug: string) => (Number(pk.id) === 77 && st.trainee[slug] ? est({ ...st.trainee[slug], slug }) : null),
  } as unknown as HuntBrain;
  const r = new ProgressionRunner({
    now: () => now,
    serverNow: () => now,
    estado: () => st.estado,
    catalogs: () => ({ hunts: RAW_HUNTS, catalogoBolas: [], pedrasEvolucao: STONES }),
    level: () => Number(st.estado.level),
    huntSlug: () => st.hunt,
    xpTotal: () => st.xp,
    active: () => true,
    config: () => ({ ...DEFAULT_PROGRESSION, capture: false, prey: false, bike: false, xpShare: false, autoColecao: false, ...opts.cfg }),
    economy: () => null,
    quarantined: () => false,
    brain: () => brain,
    species: sp,
    combatLockMs: () => 0,
    send: (m) => { sent.push(m); return { ok: true }; },
    blockReason: () => null,
    noteSuccess: () => undefined,
    milestones: () => milestones,
    addMilestone: (text) => milestones.push({ at: now, text }),
    log: (_k, m) => logs.push(m),
    random: () => 0,
  });
  /** Passa `ms` em passos de 30 s; o jogo confirma o team.active na hora e o XP sobe no ritmo de quem está em campo. */
  let applied = 0;
  const run = (ms: number, rateOf?: (activeId: number) => number) => {
    for (let t = 0; t < ms; t += 30_000) {
      now += 30_000;
      const rate = rateOf ? rateOf(Number(st.estado.activeId)) : st.rate;
      st.xp += Math.round((rate * 30_000) / 3_600_000);
      r.tick();
      for (const m of sent.slice(applied)) if (m.t === 'team.active') st.estado = { ...st.estado, activeId: m.pokemonId };
      applied = sent.length;
    }
  };
  return { r, st, sent, logs, milestones, run, advance: (ms: number) => { now += ms; }, get now() { return now; } };
}

const teamActs = (h: ReturnType<typeof harness>) => h.sent.filter((m) => m.t === 'team.active').map((m) => m.pokemonId);

describe('Evoluir sozinho no runner', () => {
  const ready = { level: 41, activeId: 11, items: { 142: 1 }, pokemons: { 11: { ...SQUIRTLE, level: 41 }, 77: { ...RHYHORN } } };

  it('desligado (padrão): não manda pokemon.evoluir e a parte fica com você', () => {
    const h = harness({ estado: ready });
    h.run(10 * MIN);
    expect(h.sent.some((m) => m.t === 'pokemon.evoluir')).toBe(false);
    const row = h.r.view().build.find((b) => b.id === 'evolve')!;
    expect(row.state).toBe('manual');
    expect(row.message).toContain('"Evoluir sozinho" desligado');
  });

  it('ligado: evolui o Squirtle com a Water Stone, confirma pela espécie nova e marca o marco', () => {
    const h = harness({ estado: ready, cfg: { autoEvolve: true } });
    h.run(MIN);
    expect(h.sent.filter((m) => m.t === 'pokemon.evoluir')).toEqual([{ t: 'pokemon.evoluir', pokemonId: 11, alvoId: 8 }]);
    h.st.estado = { ...h.st.estado, items: {}, pokemons: { ...(h.st.estado.pokemons as Dict), 11: { ...SQUIRTLE, level: 41, speciesId: 8, nome: 'Wartortle' } } };
    h.run(MIN);
    expect(h.milestones.some((m) => /Evoluiu Squirtle Nv 41 para Wartortle \(gastou 1 Water Stone\)/.test(m.text))).toBe(true);
    h.run(20 * MIN);
    expect(h.sent.filter((m) => m.t === 'pokemon.evoluir')).toHaveLength(1);
    // Nunca compra: nenhum shop.buy, e a próxima evolução (Nv 80) só aparece como espera.
    expect(h.sent.some((m) => m.t === 'shop.buy')).toBe(false);
    expect(h.r.view().build.find((b) => b.id === 'evolve')!.state).toBe('waiting');
  });

  it('o jogador pediu para não evoluir: nada sai e o revisor mostra o motivo', () => {
    const h = harness({ estado: ready, cfg: { autoEvolve: true, noEvolve: [11] } });
    h.run(10 * MIN);
    expect(h.sent.some((m) => m.t === 'pokemon.evoluir')).toBe(false);
    const sq = h.r.view().team!.members.find((m) => m.id === 11)!;
    expect(sq).toMatchObject({ noEvolve: true, evolveHold: 'você pediu para não evoluir', evolveReady: true });
  });

  it('sem pedra: espera o drop, sem comprar', () => {
    const h = harness({ estado: { ...ready, items: {} }, cfg: { autoEvolve: true } });
    h.run(10 * MIN);
    expect(h.sent.some((m) => m.t === 'pokemon.evoluir' || m.t === 'shop.buy')).toBe(false);
    expect(h.r.view().build.find((b) => b.id === 'evolve')!.message).toMatch(/sem Water Stone na bolsa.*não compro/);
  });

  it('o jogo recusa 3×: para com ele por 6 h e não trava o resto do build', () => {
    const h = harness({ estado: ready, cfg: { autoEvolve: true } });
    for (let i = 0; i < 6; i++) { h.run(5 * MIN); for (const m of h.sent.splice(0)) if (m.t === 'pokemon.evoluir') h.r.onError({ chave: 'x', msg: 'recusado' }); }
    h.run(60 * MIN);
    expect(h.logs.filter((l) => l.startsWith('Build: evoluir'))).toHaveLength(3);
    expect(h.logs.some((l) => /desisti por hoje/.test(l))).toBe(true);
  });
});

describe('Treinar o time no runner', () => {
  const trainRate = (rate: number) => (id: number) => (id === 77 ? rate : 1_000_000);

  it('desligado (padrão): o Wartortle fica em campo e o revisor sugere ligar', () => {
    const h = harness();
    h.run(40 * MIN);
    expect(teamActs(h)).toEqual([]);
    const team = h.r.view().team!;
    expect(team.members.find((m) => m.id === 77)).toMatchObject({ train: 'vale', trainWhy: '12 níveis atrás do foco' });
    expect(team.suggestions.some((s) => /Vale treinar Rhyhorn Nv 30/.test(s))).toBe(true);
  });

  it('ligado e hunt segura: Rhyhorn luta um bloco, o Wartortle volta e fica um bloco antes do próximo treino', () => {
    const h = harness({ cfg: { trainTeam: true } });
    h.run(6 * MIN); // mede o foco (baseline) e já começa
    expect(teamActs(h)).toEqual([77]);
    expect(h.r.view().team!.training).toMatchObject({ id: 77, slug: 'rhyhorn' });
    expect(h.r.view().build.find((b) => b.id === 'team')!.message).toContain('Treino do time: Rhyhorn Nv 30 em campo');
    h.run(30 * MIN, trainRate(600_000)); // 60% do foco: segue
    expect(teamActs(h)).toEqual([77, 11]);
    expect(h.logs.some((l) => /volta o foco.*fim do bloco de treino/.test(l))).toBe(true);
    h.run(25 * MIN);
    expect(teamActs(h)).toEqual([77, 11]); // descanso: um bloco inteiro com o foco
    h.run(10 * MIN);
    expect(teamActs(h)).toEqual([77, 11, 77]);
  });

  it(`XP/h cai abaixo de ${TRAIN_MIN_RATIO * 100}% do foco: volta o Wartortle antes do fim do bloco`, () => {
    const h = harness({ cfg: { trainTeam: true } });
    h.run(6 * MIN);
    h.run(MIN_SAMPLE_MS + 2 * MIN, trainRate(300_000));
    expect(teamActs(h)).toEqual([77, 11]);
    expect(h.logs.find((l) => l.includes('XP/h caiu demais'))).toBeTruthy();
  });

  it('nocaute com o treinado: volta o foco e ele não treina nessa hunt por 12 h', () => {
    const h = harness({ cfg: { trainTeam: true } });
    h.run(6 * MIN);
    h.run(2 * MIN, trainRate(600_000));
    h.r.onWipe('rhyhorn');
    h.run(MIN);
    expect(teamActs(h)).toEqual([77, 11]);
    expect(h.logs.some((l) => /nocaute em rhyhorn.*não treina em rhyhorn por 12 h/.test(l))).toBe(true);
    h.run(3 * 60 * MIN);
    expect(teamActs(h)).toEqual([77, 11]);
    expect(TRAIN_BAN_MS).toBe(12 * 60 * MIN);
  });

  it('treinado desmaia: volta o foco (sem pedir o desmaiado de volta)', () => {
    const h = harness({ cfg: { trainTeam: true } });
    h.run(6 * MIN);
    h.st.estado = { ...h.st.estado, activeId: 11, pokemons: { ...(h.st.estado.pokemons as Dict), 77: { ...RHYHORN, hp: 0 } } };
    h.run(2 * MIN);
    expect(h.logs.some((l) => /Rhyhorn Nv 30 desmaiou/.test(l))).toBe(true);
    expect(teamActs(h)).toEqual([77]);
  });

  it('hunt não segura para ele (risco médio) ou rende pouco: não treina e diz por quê', () => {
    const risky = harness({ cfg: { trainTeam: true }, trainee: { rhyhorn: { trainerXpPerHour: 250_000, risk: 'medium' } } });
    risky.run(40 * MIN);
    expect(teamActs(risky)).toEqual([]);
    expect(risky.r.view().team!.trainNote).toMatch(/Rhyhorn Nv 30 corre risco em Rhyhorn/);
    const slow = harness({ cfg: { trainTeam: true }, trainee: { rhyhorn: { trainerXpPerHour: 100_000 } } });
    slow.run(40 * MIN);
    expect(teamActs(slow)).toEqual([]);
    expect(slow.r.view().team!.trainNote).toMatch(/renderia 33% do XP\/h do foco/);
  });

  it('a hunt muda para uma que não é segura para ele: volta o foco na hora', () => {
    const h = harness({ cfg: { trainTeam: true } });
    h.run(6 * MIN);
    h.st.hunt = 'graveler';
    h.run(MIN);
    expect(teamActs(h)).toEqual([77, 11]);
    expect(h.logs.some((l) => /a hunt mudou para graveler/.test(l))).toBe(true);
  });

  it('foco só 5 níveis acima: ninguém vale treinar', () => {
    const h = harness({ cfg: { trainTeam: true }, estado: { pokemons: { 11: { ...WARTORTLE, level: 35 }, 77: { ...RHYHORN } } } });
    h.run(40 * MIN);
    expect(teamActs(h)).toEqual([]);
    expect(h.r.view().team!.members.find((m) => m.id === 77)!.train).toBeNull();
  });

  it('revisor: mostra em quantos níveis cada um evolui', () => {
    const r = reviewTeam({ estado: { level: 43, activeId: 11, pokemons: [WARTORTLE, RHYHORN] }, trainerLevel: 43, starterFirst: true, species: sp, stones: STONES })!;
    expect(r.members.find((m) => m.id === 11)!.evolveInLevels).toBe(38); // Blastoise no Nv 80
    expect(r.members.find((m) => m.id === 77)!.evolveInLevels).toBe(50); // Rhydon no Nv 80
  });
});
