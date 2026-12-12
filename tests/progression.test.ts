import { describe, expect, it } from 'vitest';
import {
  CorpseTracker, captured, dexProgress, fallbackBall, missingTargets, parseBalls, parseHuntCatalog, readPokedex, sameSpecies, vipActive,
} from '../electron/automation/pokedex';
import {
  HuntStats, MIN_SAMPLE_MS, ProgressionRunner, autoColecaoFix, decideObjective, nextGoal, pickActive, pickGoldHunt, pickPreySpecies,
  planBike, planXpShare, preyCards,
} from '../electron/automation/progression';
import { chaveDoDiaSazonal } from '../electron/automation/game-rules';
import { DEFAULT_PROGRESSION, type ProgressionConfig, type ProgressionEconomy, type ProgressionPurchaseRequest } from '../shared/types';
import { type Dict, MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';

// Mesmo formato do welcome.hunts público (scratchpad/hunts/welcome.json).
const RAW_HUNTS = [
  { slug: 'caterpie', nome: 'Caterpie', area: 'kanto', nivel: 1, especies: [{ pokeId: 10, nome: 'Caterpie', pontos: 15 }], totalSpawns: 15 },
  { slug: 'pidgey', nome: 'Pidgey', area: 'kanto', nivel: 1, especies: [{ pokeId: 16, nome: 'Pidgey', pontos: 15 }] },
  { slug: 'zubat', nome: 'Zubat', area: 'kanto', nivel: 10, especies: [{ pokeId: 41, nome: 'Zubat', pontos: 15 }] },
  { slug: 'abra', nome: 'Abra', area: 'kanto', nivel: 10, especies: [{ pokeId: 63, nome: 'Abra', pontos: 15 }] },
  { slug: 'vulpix', nome: 'Vulpix', area: 'kanto', nivel: 20, especies: [{ pokeId: 37, nome: 'Vulpix', pontos: 15 }] },
  { slug: 'pidgeotto', nome: 'Pidgeotto', area: 'kanto', nivel: 25, especies: [{ pokeId: 17, nome: 'Pidgeotto', pontos: 15 }] },
  { slug: 'machoke', nome: 'Machoke', area: 'kanto', nivel: 25, especies: [{ pokeId: 67, nome: 'Machoke', pontos: 15 }] },
  { slug: 'out-1', nome: 'Outland 1', area: 'outland', nivel: 150, especies: [{ pokeId: 2001, nome: 'Bulbasaur Outland', pontos: 1 }] },
];
const HUNTS = parseHuntCatalog(RAW_HUNTS);
const BALLS_RAW = [
  { id: 1, nome: 'Poke Ball', catchRate: 1, priceGold: 5, compravel: true },
  { id: 2, nome: 'Great Ball', catchRate: 2, priceGold: 20, compravel: true },
  { id: 5, nome: 'Beast Ball', catchRate: 8, compravel: false },
];

describe('pokédex', () => {
  it('lê estado.pokedex e o que chegou depois em dexMud (estado.dex)', () => {
    const dex = readPokedex({ pokedex: { 10: { k: 30, c: 2 }, 16: { k: 5, c: 0 } }, dex: { 16: { k: 9, c: 1 } } });
    expect(captured(dex, 10)).toBe(true);
    expect(captured(dex, 16)).toBe(true);
    expect(captured(dex, 41)).toBe(false);
  });

  it('lista o que falta só em hunts liberadas, fora da Outland, das arriscadas e das puladas; nível mais alto primeiro', () => {
    const dex = readPokedex({ pokedex: { 10: { c: 1 } } });
    const all = missingTargets(dex, HUNTS, 20);
    expect(all.map((t) => t.name)).toEqual(['Vulpix', 'Zubat', 'Abra', 'Pidgey']);
    expect(missingTargets(dex, HUNTS, 20, { risky: new Set(['vulpix']), skip: new Set([41]) }).map((t) => t.slug)).toEqual(['abra', 'pidgey']);
    expect(missingTargets(dex, HUNTS, 500).some((t) => t.slug === 'out-1')).toBe(false);
    // Espécie do Prey de captura vai para a frente.
    expect(missingTargets(dex, HUNTS, 20, { prefer: new Set([16]) })[0].name).toBe('Pidgey');
  });

  it('conta o progresso da Pokédex das hunts comuns', () => {
    expect(dexProgress(readPokedex({ pokedex: { 10: { c: 1 }, 41: { c: 3 }, 2001: { c: 1 } } }), HUNTS)).toEqual({ caught: 2, total: 7 });
  });

  it('VIP pelo estado da loja (vipAte no passado = vencido)', () => {
    expect(vipActive({}, 0)).toBeNull();
    expect(vipActive({ loja: { vip: true } }, 1000)).toBe(true);
    expect(vipActive({ loja: { vip: true, vipAte: 500 } }, 1000)).toBe(false);
    expect(vipActive({ loja: { vip: false } }, 1000)).toBe(false);
  });

  it('recuo da bola: a mais barata em alvo fácil, a melhor em alvo perto do nível; Beast Ball nunca', () => {
    const balls = parseBalls(BALLS_RAW);
    const estado = { balls: { 1: 50, 2: 10, 5: 3 } };
    expect(fallbackBall(estado, balls, { huntLevel: 1 }, 30)).toBe(1);
    expect(fallbackBall(estado, balls, { huntLevel: 25 }, 30)).toBe(2);
    expect(fallbackBall({ balls: { 5: 3 } }, balls, { huntLevel: 25 }, 30)).toBeNull();
  });

  it('acompanha os corpos no chão pelo campo (relógio do servidor)', () => {
    const c = new CorpseTracker();
    c.ingest({ t: 'campo.init', huntSlug: 'zubat' });
    c.ingest({ t: 'campo', mobs: [{ s: 1, nome: 'Zubat', level: 10 }, { s: 2, nome: 'Zubat', level: 11 }] });
    expect(c.corpses(0)).toEqual([]);
    c.ingest({ t: 'campo', mobs: [{ s: 1, morto: true, expiraEm: 30_000 }, { s: 2, morto: true, expiraEm: 10_000 }] });
    expect(c.corpses(5_000).map((x) => x.slot)).toEqual([1, 2]);
    expect(c.corpses(20_000).map((x) => x.slot)).toEqual([1]);
    c.ingest({ t: 'campo', fora: [1] });
    expect(c.corpses(20_000)).toEqual([]);
    expect(sameSpecies('Nidoran♀', 'nidoran♀')).toBe(true);
  });
});

describe('decisões puras', () => {
  it('objetivo alterna e não repete o bloco anterior', () => {
    expect(decideObjective({ canCapture: true, needGold: false, prev: null })).toBe('capture');
    expect(decideObjective({ canCapture: true, needGold: false, prev: 'capture' })).toBe('xp');
    expect(decideObjective({ canCapture: true, needGold: false, prev: 'xp' })).toBe('capture');
    expect(decideObjective({ canCapture: true, needGold: true, prev: 'capture' })).toBe('gold');
    expect(decideObjective({ canCapture: false, needGold: true, prev: 'gold' })).toBe('gold');
    expect(decideObjective({ canCapture: false, needGold: false, prev: 'xp' })).toBe('xp');
  });

  it('gold: mede primeiro a hunt alta sem medida; depois fica com o maior gold/h; pula a arriscada', () => {
    const none = () => null;
    expect(pickGoldHunt(HUNTS, 25, none, () => false)).toMatch(/pidgeotto|machoke/);
    const gph: Record<string, number> = { pidgeotto: 9000, machoke: 12000, vulpix: 4000, zubat: 1000, abra: 1000 };
    expect(pickGoldHunt(HUNTS, 25, (s) => gph[s] ?? null, () => false)).toBe('machoke');
    expect(pickGoldHunt(HUNTS, 25, (s) => gph[s] ?? null, (s) => s === 'machoke')).toBe('pidgeotto');
    expect(pickGoldHunt(HUNTS, 0, none, () => false)).toBeNull();
  });

  it('Prey Picker: captura → espécie que falta; senão a da hunt do plano; senão a liberada mais alta', () => {
    const byPoke = new Map(HUNTS.flatMap((h) => h.species.map((s) => [s.pokeId, h] as const)));
    const huntOf = (id: number) => byPoke.get(id) ?? null;
    const card = { index: 0, dia: 'd', lista: [10, 41, 37, 67], pk: null, bonus: 'spawn' };
    const ctx = { huntOf, level: 20, planned: 'zubat', current: 'caterpie', missing: new Set<number>([37]) };
    expect(pickPreySpecies(card, ctx)).toBe(41);
    expect(pickPreySpecies({ ...card, bonus: 'captura' }, ctx)).toBe(37);
    expect(pickPreySpecies(card, { ...ctx, planned: null, current: null })).toBe(37); // vulpix (20) é a mais alta liberada; machoke (25) não
    expect(pickPreySpecies({ ...card, pk: 10 }, ctx)).toBeNull();
    expect(pickPreySpecies({ ...card, bonus: null }, ctx)).toBeNull();
  });

  it('lê as cartelas do Prey do dia', () => {
    const automation = { preyCartela2: 1, prey: { dia: 'D', cartelas: [{ lista: [1, 2, 3], pk: 2, bonus: 'dano' }, { lista: [4, 5], pk: null, bonus: 'captura' }] } };
    expect(preyCards(automation, 'D')).toEqual([
      { index: 0, dia: 'D', lista: [1, 2, 3], pk: 2, bonus: 'dano' },
      { index: 1, dia: 'D', lista: [4, 5], pk: null, bonus: 'captura' },
    ]);
    expect(preyCards(automation, 'outro dia')).toEqual([]);
  });

  it('Garagem: equipa a melhor livre, espera a trava de troca, ignora anunciada', () => {
    const lista = [{ id: 1, rar: 'comum' }, { id: 2, rar: 'rara' }, { id: 3, rar: 'lendaria', anunciada: true }];
    expect(planBike({ lista, equipada: 1 }, 0)).toEqual({ action: 'equip', id: 2, rar: 'rara' });
    expect(planBike({ lista, equipada: 1, trocaLiberaEm: 5000 }, 1000)).toEqual({ action: 'wait', until: 5000, id: 2, rar: 'rara' });
    expect(planBike({ lista, equipada: 2 }, 0)).toEqual({ action: 'done', rar: 'rara' });
    expect(planBike({ lista: [] }, 0)).toEqual({ action: 'none' });
    expect(planBike(undefined, 0)).toEqual({ action: 'unknown' });
  });

  it('XP Share: posto vazio recebe o da equipe de menor nível que não luta', () => {
    const estado: Dict = {
      activeId: 1,
      pokemons: {
        1: { id: 1, slot: 0, level: 30 }, 2: { id: 2, slot: 1, level: 12 }, 3: { id: 3, slot: 2, level: 8, heldItemId: 70050 },
        4: { id: 4, slot: null, level: 1 }, 5: { id: 5, slot: 3, level: 20 },
      },
      casa: { lista: [{ id: 9, rar: 'rara', postos: [5, null] }, { id: 10, rar: 'comum', emUso: false, postos: [null] }] },
    };
    expect(planXpShare(estado)).toEqual({ casaId: 9, slot: 1, pokemonId: 2 });
    (estado.casa as Dict).lista = [{ id: 9, rar: 'rara', postos: [5, 2] }];
    expect(planXpShare(estado)).toBeNull();
  });

  it('Auto Coleção: corrige só quando deixa P4/P5, shiny ou lendário escaparem', () => {
    expect(autoColecaoFix({})).toBeNull(); // sem regra salva: padrão do jogo já protege
    expect(autoColecaoFix({ autoColecao: { lendario: { on: true }, shiny: { on: true }, pot: { on: true, min: 4 } } })).toBeNull();
    expect(autoColecaoFix({ autoColecao: { lendario: { on: true }, shiny: { on: false }, pot: { on: true, min: 3 }, nota: { on: true, min: 9 } } }))
      .toEqual({ lendario: { on: true }, shiny: { on: true }, pot: { on: true, min: 3 }, nota: { on: true, min: 9 } });
    expect(autoColecaoFix({ autoColecao: { lendario: { on: true }, shiny: { on: true }, pot: { on: true, min: 5 } } })?.pot).toEqual({ on: true, min: 4 });
  });

  it('equipe: ativo válido não mexe; sem ativo, o primeiro usável (nível ≤ treinador + 5 ou starter)', () => {
    expect(pickActive({ level: 10, activeId: 2, pokemons: { 2: { id: 2, slot: 0, level: 9 } } })).toBeNull();
    expect(pickActive({ level: 10, activeId: null, pokemons: { 2: { id: 2, slot: 1, level: 40 }, 3: { id: 3, slot: 2, level: 12 } } })).toBe(3);
    expect(pickActive({ level: 10, pokemons: { 2: { id: 2, slot: 0, level: 40, starter: true } } })).toBe(2);
    // Ao vivo: Metapod Nv 10 recém-capturado em campo e Charmander Nv 21 parado na equipe → troca.
    expect(pickActive({ level: 21, activeId: 5, pokemons: { 5: { id: 5, slot: 1, level: 10 }, 7: { id: 7, slot: 0, level: 21 } } })).toBe(7);
    // Diferença pequena não troca (evita ficar trocando por 1 nível).
    expect(pickActive({ level: 21, activeId: 7, pokemons: { 5: { id: 5, slot: 1, level: 22 }, 7: { id: 7, slot: 0, level: 21 } } })).toBeNull();
    // Desmaiado não é escolhido (o jogo recusa e já pôs o suplente): fica quem está de pé.
    expect(pickActive({ level: 21, activeId: 5, pokemons: { 5: { id: 5, slot: 1, level: 10 }, 7: { id: 7, slot: 0, level: 21, hp: 0 } } })).toBeNull();
    expect(pickActive({ level: 21, activeId: 5, pokemons: { 5: { id: 5, slot: 1, level: 10 }, 7: { id: 7, slot: 0, level: 21, hp: 0 }, 8: { id: 8, slot: 2, level: 18, hp: 40 } } })).toBe(8);
    // Ao vivo: Charmander Nv 22 desmaiou, o jogo pôs o Squirtle; recolocar o desmaiado só gerava recusa em loop.
    expect(pickActive({ level: 21, activeId: 5, pokemons: { 5: { id: 5, slot: 1, level: 10, hp: 30 }, 7: { id: 7, slot: 0, level: 22, hp: 0 } } })).toBeNull();
    expect(pickActive({ level: 21, activeId: 5, pokemons: { 5: { id: 5, slot: 1, level: 10, hp: 30 }, 7: { id: 7, slot: 0, level: 22, hp: 1 } } })).toBe(7);
  });

  it('próximo marco: hunt nova ou recurso, o que vier antes', () => {
    expect(nextGoal(20, HUNTS)?.text).toBe('Subir ao nível 25 para liberar 2 hunts novas');
    expect(nextGoal(5, HUNTS)?.text).toBe('Subir ao nível 10 para liberar o Passe de Batalha e 2 hunts novas');
    expect(nextGoal(30, HUNTS)?.text).toBe('Subir ao nível 100 para liberar o Showdown');
  });

  it('XP/h e gold/h medidos por hunt (gasto não desconta, troca de hunt recomeça a base)', () => {
    const s = new HuntStats();
    s.sample(0, 'a', 0, 1000);
    s.sample(MIN_SAMPLE_MS / 2, 'a', 500, 1500);
    s.sample(MIN_SAMPLE_MS / 2 + 1000, 'a', 500, 200); // compra: não desconta
    s.sample(MIN_SAMPLE_MS, 'a', 1000, 700);
    const a = s.get('a');
    expect(a.xpPerHour).toBe(Math.round((1000 * 3_600_000) / MIN_SAMPLE_MS));
    expect(a.goldPerHour).toBe(Math.round((1000 * 3_600_000) / MIN_SAMPLE_MS));
    s.sample(MIN_SAMPLE_MS + 1000, 'b', 99_999, 0);
    expect(s.get('b').minutes).toBe(0);
  });
});

// ---------------------------------------------------------------- runner
function harness(opts: { ceiling?: number; estado?: Dict; vip?: boolean; economy?: ProgressionEconomy | null; cfg?: Partial<ProgressionConfig> } = {}) {
  let now = 1_000_000_000_000;
  const sent: Dict[] = [];
  const logs: string[] = [];
  const milestones: { at: number; text: string }[] = [];
  const requests: ProgressionPurchaseRequest[] = [];
  const st = {
    estado: {
      level: 20, gold: 50_000, activeId: 1,
      loja: { vip: opts.vip ?? true },
      automation: { autoBallAteCapturar: false, autoBallSemParar: false, ballIds: [], autoPotion: true, autoRevive: true, autoVoltarHunt: true },
      balls: { 1: 100 },
      pokedex: { 10: { c: 1 }, 16: { c: 1 }, 41: { c: 1 }, 63: { c: 1 } },
      pokemons: { 1: { id: 1, slot: 0, level: 20 } },
      ...opts.estado,
    } as Dict,
    hunt: null as string | null,
    lock: 0, active: true, paused: false,
  };
  const r = new ProgressionRunner({
    now: () => now,
    serverNow: () => now,
    estado: () => st.estado,
    catalogs: () => ({ hunts: RAW_HUNTS, catalogoBolas: BALLS_RAW }),
    level: () => Number(st.estado.level),
    huntSlug: () => st.hunt,
    xpTotal: () => 0,
    active: () => st.active,
    config: () => ({ ...DEFAULT_PROGRESSION, ...opts.cfg }),
    economy: () => (opts.economy === undefined ? null : opts.economy),
    brain: () => opts.ceiling == null ? null : { ceiling: opts.ceiling, ready: () => false } as import('../electron/autopilot/hunt-brain').HuntBrain,
    quarantined: () => false,
    combatLockMs: () => st.lock,
    send: (m) => { sent.push(m); return { ok: true }; },
    blockReason: () => st.paused ? 'pausa' : null,
    noteSuccess: () => undefined,
    milestones: () => milestones,
    addMilestone: (text) => milestones.push({ at: now, text }),
    log: (_k, m) => logs.push(m),
    random: () => 0,
  });
  return { r, st, sent, logs, milestones, requests, advance: (ms: number) => { now += ms; }, get now() { return now; } };
}

describe('ProgressionRunner', () => {
  it('adia até Prey em rota sem wipe acima do teto de segurança', () => {
    const dia = chaveDoDiaSazonal(1_000_000_000_000);
    const h = harness({ ceiling: 10, estado: {
      automation: { prey: { dia, cartelas: [{ lista: [37], pk: 37, bonus: 'captura' }] } },
    } });
    h.r.tick();
    expect(h.r.targets()).toEqual([]);
    expect(h.r.route()?.slug).not.toBe('vulpix');
    expect(h.r.view().blockers.join(' ')).toContain('teto de segurança Nv 10');
  });

  it('VIP: vai para a hunt do alvo, liga Lançar até Capturar com a bola e passa para a próxima ao capturar', () => {
    const h = harness();
    h.r.tick();
    expect(h.r.route()).toEqual({ slug: 'vulpix', reason: 'capturar Vulpix' });
    expect(h.sent.filter((m) => m.t === 'auto.set')).toEqual([]); // ainda não chegou na hunt
    h.st.hunt = 'vulpix';
    h.r.tick();
    const arm = h.sent.find((m) => m.t === 'auto.set')!;
    expect(arm).toMatchObject({ t: 'auto.set', autoBallAteCapturar: true, autoBallSemParar: false, ballIds: [1], autoPotion: true, autoRevive: true });
    // Estado confirma a bola armada: não reenvia.
    h.st.estado = { ...h.st.estado, automation: { ...(h.st.estado.automation as Dict), autoBallAteCapturar: true, ballIds: [1] } };
    h.advance(40_000);
    h.r.tick();
    expect(h.sent.filter((m) => m.t === 'auto.set')).toHaveLength(1);
    expect(h.r.view().capture.method).toBe('vip');
    // Captura confirmada pela Pokédex do estado → marco e próximo alvo (Pidgeotto/Machoke liberam no 25: o próximo é nenhum no 20).
    h.st.estado = { ...h.st.estado, pokedex: { ...(h.st.estado.pokedex as Dict), 37: { c: 1 } }, automation: { ...(h.st.estado.automation as Dict), autoBallAteCapturar: false } };
    h.r.tick();
    expect(h.milestones.some((m) => m.text.startsWith('Capturou Vulpix'))).toBe(true);
    expect(h.r.view().capture.target).toBeNull();
  });

  it('captura confirmada pelo evento troca de alvo na hora', () => {
    const h = harness({ estado: { pokedex: { 10: { c: 1 }, 16: { c: 1 } } } });
    h.r.tick();
    expect(h.r.route()?.slug).toBe('vulpix');
    h.st.hunt = 'vulpix';
    h.r.onMessage({ t: 'batalha', ev: [{ k: 'capturado', pokemon: { speciesId: 37, nome: 'Vulpix' } }] });
    h.r.tick();
    expect(h.r.route()?.slug).toBe('zubat');
  });

  it('preserva o auto-ball que já veio armado', () => {
    const h = harness({ estado: { automation: { autoBallAteCapturar: true, ballIds: [1] } } });
    h.st.hunt = 'vulpix';
    h.r.tick();
    h.st.active = false;
    h.r.tick();
    expect(h.sent.filter(m => m.t === 'auto.set')).toHaveLength(0);
  });

  it('restaura a lista inicial depois de sair pausado e receber a confirmação', () => {
    const h = harness();
    h.st.hunt = 'vulpix';
    const a = h.st.estado.automation as Dict;
    a.ballIds = [2];
    h.r.tick();
    h.st.active = false;
    h.r.tick();
    Object.assign(a, { autoBallAteCapturar: true, ballIds: [1], autoPotion: false });
    h.st.paused = true;
    h.r.tick();
    expect(h.sent.filter(m => m.t === 'auto.set')).toHaveLength(1);
    h.st.paused = false;
    h.r.tick();
    expect(h.sent.at(-1)).toMatchObject({ autoBallAteCapturar: false, ballIds: [2], autoPotion: false });
  });

  it('tempo esgotado no alvo: pula a espécie e desliga o auto-ball que ligou', () => {
    const h = harness({ cfg: { captureMinutes: 5 } });
    h.st.hunt = 'vulpix';
    h.r.tick();
    h.st.estado = { ...h.st.estado, automation: { ...(h.st.estado.automation as Dict), autoBallAteCapturar: true, ballIds: [1] } };
    h.r.tick();
    h.advance(6 * 60_000);
    h.r.tick();
    expect(h.logs.some((l) => l.includes('5 min sem capturar'))).toBe(true);
    expect(h.sent.at(-1)).toMatchObject({ t: 'auto.set', autoBallAteCapturar: false });
    expect(h.r.route()?.slug).not.toBe('vulpix');
  });

  it('nocaute na hunt de captura: hunt fica arriscada e a espécie sai da fila', () => {
    const h = harness();
    h.st.hunt = 'vulpix';
    h.r.tick();
    h.r.onWipe('vulpix');
    h.r.tick();
    expect(h.r.targets().some((t) => t.slug === 'vulpix')).toBe(false);
    expect(h.r.route()?.slug).not.toBe('vulpix');
  });

  it('sem VIP (vencido): arremessa à mão nos corpos da espécie, um por vez', () => {
    const h = harness({ vip: false });
    h.st.hunt = 'vulpix';
    h.r.tick();
    h.r.onMessage({ t: 'campo.init', huntSlug: 'vulpix' });
    h.r.onMessage({ t: 'campo', mobs: [{ s: 4, nome: 'Vulpix', level: 20, morto: true, expiraEm: h.now + 30_000 }, { s: 5, nome: 'Rattata', morto: true, expiraEm: h.now + 30_000 }] });
    h.r.tick();
    expect(h.sent.filter((m) => m.t === 'ball.throw')).toEqual([{ t: 'ball.throw', ballId: 1, slot: 4 }]);
    h.r.tick(); // respeita o intervalo
    expect(h.sent.filter((m) => m.t === 'ball.throw')).toHaveLength(1);
    expect(h.sent.some((m) => m.t === 'auto.set')).toBe(false);
    expect(h.r.view().blockers.join(' ')).toContain('VIP vencido');
  });

  it('bola indicada pela Economia sem estoque: pede e não arma; objetivo sai da captura', () => {
    const requests: ProgressionPurchaseRequest[] = [];
    const economy: ProgressionEconomy = { ballFor: () => 2, request: (q) => requests.push(q) };
    const h = harness({ economy });
    h.st.hunt = 'vulpix';
    h.r.tick();
    expect(h.sent.some((m) => m.t === 'auto.set')).toBe(false);
    expect(requests[0]).toMatchObject({ kind: 'balls', ballId: 2 });
    expect(h.r.view().objective).not.toBe('capture');
    expect(h.r.view().blockers.join(' ')).toContain('Great Ball');
  });

  it('gold abaixo do alvo e nada para capturar: rota de farm de gold', () => {
    const h = harness({ estado: { gold: 100, pokedex: { 10: { c: 1 }, 16: { c: 1 }, 41: { c: 1 }, 63: { c: 1 }, 37: { c: 1 } } } });
    h.r.tick();
    expect(h.r.view().objective).toBe('gold');
    expect(h.r.route()).toEqual({ slug: 'vulpix', reason: 'farm de gold' });
  });

  it('XP sem captura nem falta de gold: sem rota própria (o Autopilot mede o XP/h)', () => {
    const h = harness({ estado: { pokedex: { 10: { c: 1 }, 16: { c: 1 }, 41: { c: 1 }, 63: { c: 1 }, 37: { c: 1 } } } });
    h.r.tick();
    expect(h.r.view().objective).toBe('xp');
    expect(h.r.route()).toBeNull();
  });

  it('build: escolhe o Prey pela hunt e confirma pelo estado', () => {
    const dia = chaveDoDiaSazonal(1_000_000_000_000);
    const h = harness({
      estado: {
        pokedex: { 10: { c: 1 }, 16: { c: 1 }, 41: { c: 1 }, 63: { c: 1 }, 37: { c: 1 } },
        automation: { prey: { dia, cartelas: [{ lista: [10, 41], pk: null, bonus: 'spawn', est: 3 }] } },
      },
    });
    h.st.hunt = 'zubat';
    h.r.tick(); // agenda a primeira ação
    h.advance(60_000);
    h.r.tick();
    const msg = h.sent.find((m) => m.t === 'prey.escolher');
    expect(msg).toEqual({ t: 'prey.escolher', cartela: 0, dia, pk: 41 });
    h.st.estado = { ...h.st.estado, automation: { prey: { dia, cartelas: [{ lista: [10, 41], pk: 41, bonus: 'spawn', est: 3 }] } } };
    h.r.tick();
    expect(h.logs.some((l) => l.startsWith('Feito: escolher Zubat no Prey'))).toBe(true);
    expect(h.r.view().build.find((b) => b.id === 'prey')?.state).toBe('done');
  });

  it('build: recusa do jogo conta tentativa e espera para tentar de novo', () => {
    const h = harness({ estado: { bicicleta: { lista: [{ id: 7, rar: 'rara' }], equipada: null } } });
    h.r.tick();
    h.advance(60_000);
    h.r.tick();
    expect(h.sent.some((m) => m.t === 'bicicleta.equipar' && m.bicicletaId === 7)).toBe(true);
    expect(h.r.onError({ chave: 'bicicleta.trocaEspera', msg: 'espere' })).toBe(true);
    h.advance(30_000);
    h.r.tick();
    expect(h.sent.filter((m) => m.t === 'bicicleta.equipar')).toHaveLength(1);
    expect(h.r.view().build.find((b) => b.id === 'bike')?.state).toBe('waiting');
  });

  it('marcos: subir de nível registra o nível e o que liberou', () => {
    const h = harness({ estado: { level: 24 } });
    h.r.tick();
    h.st.estado = { ...h.st.estado, level: 25 };
    h.r.tick();
    expect(h.milestones.map((m) => m.text)).toEqual(['Subiu para o nível 25', 'Liberou 2 hunts novas no nível 25']);
  });
});

// ---------------------------------------------------------------- equipe ativa (team.active)
// Ao vivo (events.ndjson, 2026-12-11): 28× "Não deu: pôr Charmander Nv 22 em campo: o jogo não confirmou" em 12 h,
// com "Feito" seguido de novo pedido 15–20 s depois e a equipe no Centro a cada 1–2 min: o Charmander desmaiava, o jogo
// punha o suplente e a Progressão pedia o Charmander de volta com HP 0, o que o jogo ignora.
describe('equipe ativa', () => {
  const PREY_OK = { 10: { c: 1 }, 16: { c: 1 }, 41: { c: 1 }, 63: { c: 1 }, 37: { c: 1 } };
  const team = (starter: Dict = {}) => ({
    level: 21, activeId: 1, pokedex: PREY_OK,
    pokemons: {
      1: { id: 1, slot: 1, level: 12, nome: 'Rattata', hp: 30, maxHp: 30 },
      4: { id: 4, slot: 0, level: 22, nome: 'Charmander', starter: true, hp: 50, maxHp: 50, ...starter },
    },
  });
  const sentTeam = (h: ReturnType<typeof harness>) => h.sent.filter((m) => m.t === 'team.active');
  const teamRow = (h: ReturnType<typeof harness>) => h.r.view().build.find((b) => b.id === 'team')!;
  const start = (h: ReturnType<typeof harness>) => { h.r.tick(); h.advance(60_000); h.r.tick(); };

  it('inicial desmaiado: não pede a troca (o jogo já pôs o suplente) e avisa uma vez', () => {
    const h = harness({ estado: team({ hp: 0 }) });
    start(h);
    for (let i = 0; i < 10; i++) { h.advance(60_000); h.r.tick(); }
    expect(sentTeam(h)).toEqual([]);
    expect(teamRow(h)).toMatchObject({ state: 'waiting' });
    expect(teamRow(h).message).toContain('desmaiou');
    expect(h.logs.filter((l) => l.includes('desmaiou'))).toHaveLength(1);
    expect(h.logs.some((l) => l.startsWith('Não deu'))).toBe(false);
  });

  it('no Centro, curado: troca na hora, sem esperar o intervalo entre ações', () => {
    const h = harness({ estado: team({ hp: 0 }) });
    start(h);
    // Chega ao Centro e cura: a cura vem no estado; o Centro dura ~5 s.
    h.st.estado = { ...h.st.estado, noCentro: true, pokemons: { ...(h.st.estado.pokemons as Dict), 4: { ...((h.st.estado.pokemons as Dict)[4] as Dict), hp: 50 } } };
    h.advance(1_000);
    h.r.tick();
    expect(sentTeam(h)).toEqual([{ t: 'team.active', pokemonId: 4 }]);
    h.st.estado = { ...h.st.estado, activeId: 4 };
    h.advance(1_000);
    h.r.tick();
    expect(h.logs.some((l) => l.startsWith('Feito: pôr Charmander Nv 22 em campo'))).toBe(true);
    expect(teamRow(h).state).toBe('done');
  });

  it('em combate: espera a brecha (trava centroLivreEm) e troca assim que ela abre', () => {
    const h = harness({ estado: team() });
    h.st.lock = 2_500;
    start(h);
    expect(sentTeam(h)).toEqual([]);
    expect(teamRow(h).message).toContain('brecha de combate');
    h.st.lock = 0; // brecha (ou logo depois do hunt.select)
    h.advance(1_000);
    h.r.tick();
    expect(sentTeam(h)).toHaveLength(1);
  });

  it('combate sem brecha por 2 min: manda assim mesmo, e após 3 recusas só volta com evento útil', () => {
    const h = harness({ estado: team() });
    h.st.lock = 3_000;
    start(h);
    expect(sentTeam(h)).toEqual([]);
    h.advance(61_000); h.r.tick();
    expect(sentTeam(h)).toEqual([]);
    h.advance(61_000); h.r.tick();
    expect(sentTeam(h)).toHaveLength(1);
    h.advance(16_000); h.r.tick();
    expect(h.logs.find((l) => l.startsWith('Não deu: pôr Charmander'))).toContain('meio do combate');
    for (let i = 0; i < 20; i++) { h.advance(61_000); h.r.tick(); }
    expect(sentTeam(h)).toHaveLength(3);
    for (let i = 0; i < 90; i++) { h.advance(60_000); h.r.tick(); }
    expect(sentTeam(h)).toHaveLength(3); // combate contínuo: sem fim de luta, cura nem troca, não repete
    expect(teamRow(h)).toMatchObject({ state: 'blocked' });
  });

  it('desmaia antes de o jogo confirmar: não conta tentativa nem repete o pedido', () => {
    const h = harness({ estado: team() });
    start(h);
    expect(sentTeam(h)).toHaveLength(1);
    h.st.estado = { ...h.st.estado, pokemons: { ...(h.st.estado.pokemons as Dict), 4: { ...((h.st.estado.pokemons as Dict)[4] as Dict), hp: 0 } } };
    h.advance(16_000); h.r.tick();
    expect(h.logs.find((l) => l.startsWith('Não deu'))).toContain('desmaiou antes de o jogo trocar');
    for (let i = 0; i < 10; i++) { h.advance(60_000); h.r.tick(); }
    expect(sentTeam(h)).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('tentativa'))).toBe(false);
  });

  it('confirmado e depois o jogo tira o inicial desmaiado: não vira ping-pong de pedidos', () => {
    const h = harness({ estado: team() });
    start(h);
    h.st.estado = { ...h.st.estado, activeId: 4 };
    h.advance(1_000); h.r.tick();
    expect(h.logs.some((l) => l.startsWith('Feito'))).toBe(true);
    // Desmaiou na hunt: o jogo põe o Rattata.
    h.st.estado = { ...h.st.estado, activeId: 1, pokemons: { ...(h.st.estado.pokemons as Dict), 4: { ...((h.st.estado.pokemons as Dict)[4] as Dict), hp: 0 } } };
    for (let i = 0; i < 20; i++) { h.advance(30_000); h.r.tick(); }
    expect(sentTeam(h)).toHaveLength(1);
  });

  it('o jogo recusa 3× com ele de pé e fora de combate: só libera após uma mudança útil', () => {
    const h = harness({ estado: team() });
    start(h);
    for (let i = 0; i < 6; i++) { h.advance(61_000); h.r.tick(); }
    // 3 envios (2 min entre eles), nenhum confirmado.
    expect(sentTeam(h)).toHaveLength(3);
    h.advance(16_000); h.r.tick();
    const stop = h.logs.find((l) => l.startsWith('Parei de tentar pôr Charmander Nv 22 em campo'))!;
    expect(stop).toContain('3 vezes seguidas');
    expect(stop).toContain('fim do combate');
    h.r.reset();
    expect(teamRow(h)).toMatchObject({ state: 'blocked' });
    for (let i = 0; i < 50; i++) { h.advance(60_000); h.r.tick(); }
    expect(sentTeam(h)).toHaveLength(3);
    for (let i = 0; i < 12; i++) { h.advance(60_000); h.r.tick(); }
    expect(sentTeam(h)).toHaveLength(3);
    h.st.lock = 1000;
    h.r.tick();
    h.st.lock = 0;
    h.advance(60_000); h.r.tick();
    expect(sentTeam(h)).toHaveLength(4);
  });

  it('sem inicial: não escolhe quem passa do nível do treinador + 5', () => {
    const h = harness({
      estado: { level: 10, activeId: 1, pokedex: PREY_OK, pokemons: { 1: { id: 1, slot: 0, level: 9 }, 2: { id: 2, slot: 1, level: 40, nome: 'Onix' } } },
      cfg: { starterFirst: false },
    });
    start(h);
    for (let i = 0; i < 5; i++) { h.advance(60_000); h.r.tick(); }
    expect(sentTeam(h)).toEqual([]);
    expect(teamRow(h).state).toBe('done');
  });
});

describe('Autopilot completo no motor', () => {
  function engine(route: () => { slug: string; reason: string } | null, level = 20) {
    let now = 9_000_000;
    const sent: Dict[] = [];
    const e = new AutopilotEngine(
      {
        send: (m) => { sent.push(m); return true; },
        now: () => now,
        getEstado: () => mergeEstado(emptyEstado(), { cheio: true, level, nivel: level }),
        getCatalogs: () => ({ hunts: RAW_HUNTS }),
        metrics: new MetricsTracker(now),
        log: () => undefined,
        route,
        planHoldMin: () => 30,
      },
      { ...DEFAULT_AUTOPILOT, mode: 'full', manageAuto: true },
    );
    return { e, sent, advance: (ms: number) => { now += ms; } };
  }

  it('segue a hunt do plano, não reenvia depois de confirmada e não manda auto.set (a Progressão é dona da bola)', () => {
    const r = { slug: 'vulpix', reason: 'capturar Vulpix' };
    const m = engine(() => r);
    m.e.tick();
    expect(m.sent).toEqual([{ t: 'hunt.select', slug: 'vulpix' }]);
    expect(m.e.status().phase).toBe('route');
    m.e.onHuntChanged('vulpix');
    m.advance(60_000);
    m.e.tick();
    expect(m.sent).toHaveLength(1);
  });

  it('sem rota do plano: mede o XP/h das hunts liberadas (benchmark) e trava pelo bloco do plano', () => {
    let route: { slug: string; reason: string } | null = { slug: 'vulpix', reason: 'farm de gold' };
    const m = engine(() => route);
    m.e.tick();
    m.e.onHuntChanged('vulpix');
    route = null;
    m.advance(20_000);
    m.e.tick();
    expect(m.e.status().phase).toBe('benchmarking');
    expect(m.sent.at(-1)?.t).toBe('hunt.select');
  });
});
