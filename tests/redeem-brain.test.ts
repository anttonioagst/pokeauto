import { describe, expect, it, vi } from 'vitest';
import { LiveFarmer, type LivesHost } from '../electron/lives/farmer';
import { type RedeemGoal, type RedeemOption, REDEEM_AUTO, bonusValue, decideRedeem, parseGameEvent } from '../electron/lives/redeem-brain';
import { DEFAULT_CONFIG } from '../electron/store';
import type { LiveChannel, LivePlatformConfig } from '../shared/types';

const NOW = new Date(2026, 11, 11, 15, 0, 0).getTime();
const H = 3_600_000;

const opts = (over: Partial<Record<string, Partial<RedeemOption>>> = {}): RedeemOption[] => [
  { type: 'xp', title: 'Bônus de XP', cost: 300, balance: 2000, gainPerHour: 150, activeUntil: 0, ...over.xp },
  { type: 'captura', title: 'Bônus de Captura', cost: 500, balance: 2000, gainPerHour: 150, activeUntil: 0, ...over.captura },
  { type: 'shiny', title: 'Bônus de Shiny', cost: 1000, balance: 2000, gainPerHour: 150, activeUntil: 0, ...over.shiny },
];
const goal = (over: Partial<RedeemGoal> = {}): RedeemGoal => ({ account: 'trainer_alt_one', objective: 'xp', captureTarget: null, shinyHunt: false, level: 21, ...over });

describe('cérebro do resgate de bônus (puro)', () => {
  it('conta subindo de nível: XP, com o porquê', () => {
    const d = decideRedeem({ now: NOW, options: opts(), goal: goal(), event: null });
    expect(d).toMatchObject({ action: 'redeem', type: 'xp' });
    expect(d.why).toBe('XP (trainer_alt_one): conta subindo de nível; sem bônus de XP ativo.');
    expect(d.scores.find((s) => s.type === 'captura')!.value).toBe(0); // sem alvo de captura, captura não rende
  });

  it('objetivo Pokédex: bônus de captura', () => {
    const d = decideRedeem({ now: NOW, options: opts(), goal: goal({ objective: 'capture', captureTarget: 'Charmeleon' }), event: null });
    expect(d).toMatchObject({ action: 'redeem', type: 'captura' });
    expect(d.why).toContain('caçando Charmeleon para a Pokédex');
    // 1,6 / 500 pontos rende mais que o XP (0,4 / 300) enquanto caça.
    const [best, second] = d.scores;
    expect(best.type).toBe('captura');
    expect(best.perPoint).toBeGreaterThan(second.perPoint);
  });

  it('evento de XP ligado entra no valor e no porquê', () => {
    const ev = parseGameEvent({ xpTreinadorPct: 20, xpPokemonPct: 20, farmPct: 0, terminaEm: NOW + 2 * H });
    expect(ev).toEqual({ xpPct: 20, until: NOW + 2 * H });
    expect(bonusValue('xp', goal(), ev, NOW).value).toBeCloseTo(1.2);
    const d = decideRedeem({ now: NOW, options: opts(), goal: goal(), event: ev });
    expect(d.why).toBe('XP (trainer_alt_one): conta subindo de nível, evento de XP +20% ligado; sem bônus de XP ativo.');
    expect(parseGameEvent({ xpTreinadorPct: 0, farmPct: 30, terminaEm: NOW + H })).toBeNull(); // evento só de farm
  });

  it('bônus já ativo: não sobrepõe e guarda os pontos quando o resto vale pouco', () => {
    const d = decideRedeem({ now: NOW, options: opts({ xp: { activeUntil: NOW + 40 * 60_000 } }), goal: goal(), event: null });
    expect(d.action).toBe('save');
    expect(d.why).toMatch(/^Bônus de XP ativo até \d\d:\d\d \(conta subindo de nível\): nada mais rende; guardo os pontos\.$/);
  });

  it('melhor ativo: alternativa só sai se render ≥ 60% dele por ponto', () => {
    // Caçando com Lançar sem Parar: Captura 1,6/500 = 3,2 por mil pontos (ativo); XP 0,4/300 = 1,33 (42%) e Shiny 1/1000 = 1,0 (31%).
    const busy = goal({ objective: 'capture', captureTarget: 'Pidgey', shinyHunt: true });
    const saved = decideRedeem({ now: NOW, options: opts({ captura: { activeUntil: NOW + H } }), goal: busy, event: null });
    expect(saved.action).toBe('save');
    expect(saved.why).toContain('XP renderia só 42% dele por ponto agora; guardo os pontos.');
    // Subindo de nível com Lançar sem Parar e Shiny barato (400): XP 3,33 ativo; Shiny 2,5 = 75% → resgata Shiny.
    const d = decideRedeem({ now: NOW, options: opts({ xp: { activeUntil: NOW + H }, shiny: { cost: 400 } }), goal: goal({ shinyHunt: true }), event: null });
    expect(d).toMatchObject({ action: 'redeem', type: 'shiny' });
    expect(d.why).toBe('Shiny (trainer_alt_one): caça de shiny (Lançar sem Parar em todo corpo); Bônus de XP já ativo até 16:00.');
  });

  it('melhor sem saldo: guarda para ele se fica pagável logo; senão resgata a alternativa que rende', () => {
    const hunting = goal({ objective: 'capture', captureTarget: 'Bulbasaur' });
    const soon = decideRedeem({ now: NOW, options: opts({ captura: { balance: 350, gainPerHour: 120 }, xp: { balance: 350 } }), goal: hunting, event: null });
    expect(soon.action).toBe('save');
    expect(soon.why).toBe('Guardo pontos para Bônus de Captura (trainer_alt_one): caçando Bulbasaur para a Pokédex; faltam 150 pontos (~1,3 h no ritmo atual).');
    // Faltam ~15 h para a Captura e o XP com evento de +100% rende 0,8/300 = 2,67 (83% dela por ponto): resgata XP.
    const far = decideRedeem({
      now: NOW, options: opts({ captura: { balance: 350, gainPerHour: 10 }, xp: { balance: 350 } }), goal: hunting,
      event: { xpPct: 100, until: NOW + H },
    });
    expect(far).toMatchObject({ action: 'redeem', type: 'xp' });
    expect(far.why).toContain('faltam 150 pontos (~15 h no ritmo atual)');
  });
});

describe('cérebro do resgate com dados medidos', () => {
  it('Shiny rende na proporção dos arremessos medidos', () => {
    const hunt = goal({ shinyHunt: true });
    expect(bonusValue('shiny', { ...hunt, throwsPerHour: 1200 }, null, NOW)).toEqual({ value: 1.5, note: 'caça de shiny com 1.200 arremessos/h medidos' });
    expect(bonusValue('shiny', { ...hunt, throwsPerHour: 60 }, null, NOW).value).toBe(0.25);
    expect(bonusValue('shiny', hunt, null, NOW).value).toBe(1); // sem medida: o peso padrão
    // 1.200 arremessos/h: Shiny 1,5/1000 = 1,5 por mil pontos; XP 1/300 = 3,33 segue na frente.
    const d = decideRedeem({ now: NOW, options: opts({ xp: { activeUntil: NOW + H } }), goal: { ...hunt, throwsPerHour: 1200 }, event: null });
    expect(d.action).toBe('save');
    expect(d.why).toContain('Shiny renderia só 45% dele por ponto agora');
  });

  it('sem ritmo medido no canal, o prazo usa o ritmo típico e diz isso', () => {
    const d = decideRedeem({ now: NOW, options: opts({ captura: { balance: 350, gainPerHour: 320, gainEstimated: true } }), goal: goal({ objective: 'capture', captureTarget: 'Bulbasaur' }), event: null });
    expect(d.why).toBe('Guardo pontos para Bônus de Captura (trainer_alt_one): caçando Bulbasaur para a Pokédex; faltam 150 pontos (~0,5 h no ritmo típico da plataforma).');
  });
});

const ch = (slug: string): LiveChannel => ({ platform: 'twitch', slug, name: slug, source: 'official' });
const pcfg = (patch: Partial<LivePlatformConfig> = {}): LivePlatformConfig => ({ ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, followOfficial: true, ...patch });

describe('LiveFarmer com "Automático (inteligente)"', () => {
  function setup() {
    const t = NOW;
    const host: LivesHost = { openPlayer: vi.fn(), closePlayer: vi.fn() };
    const notes: string[] = [];
    const f = new LiveFarmer(host, { now: () => t, onNote: (_p, text) => notes.push(text) });
    f.official = { twitch: [ch('a1'), ch('a2')], kick: [] };
    const xp = { id: 'RX', title: 'PokeIdle +15% XP', cost: 300, available: true, inputRequired: false };
    const cap = { id: 'RC', title: 'PokeIdle +15% Capture Boost', cost: 500, available: true, inputRequired: false };
    f.applyPoll('twitch', { channels: [
      { slug: 'a1', live: false, balance: 800, channelId: '41', rewards: [xp, cap] },
      { slug: 'a2', live: true, balance: 200, channelId: '42', rewards: [xp, cap] },
    ] });
    const estado = (bonus: Record<string, number> = {}) => ({
      pokemons: {}, dex: {}, twitch: { login: 'eu', recompensas: [{ tipo: 'xp', custo: 300 }, { tipo: 'captura', custo: 500 }, { tipo: 'shiny', custo: 1000 }], minutos: 60, bonus },
    });
    return { f, notes, xp, cap, estado };
  }

  it('Pokédex: resgata Captura no canal com saldo e explica', () => {
    const { f, cap, estado } = setup();
    f.sync([estado()], [], [goal({ objective: 'capture', captureTarget: 'Charmeleon' })]);
    const plan = f.nextRedeem('twitch', pcfg({ redeemReward: REDEEM_AUTO }), 'eu');
    expect(plan).toMatchObject({ action: 'redeem', slug: 'a1', type: 'captura', reward: cap });
    if (plan.action === 'redeem') expect(plan.why).toBe('Captura (trainer_alt_one): caçando Charmeleon para a Pokédex; sem bônus de Captura ativo.');
    const v = f.view({ twitch: pcfg({ redeemReward: REDEEM_AUTO }), kick: pcfg() }).platforms.twitch.redeemBrain!;
    expect(v).toMatchObject({ action: 'redeem', type: 'captura' });
    expect(v.scores.map((s) => s.type)).toEqual(['captura', 'xp', 'shiny']);
  });

  it('bônus de XP ainda ativo: guarda os pontos, avisa no diagnóstico e não resgata', () => {
    const { f, notes, estado } = setup();
    f.sync([estado({ xp: NOW + 30 * 60_000 })], [], [goal()]);
    const plan = f.nextRedeem('twitch', pcfg({ redeemReward: REDEEM_AUTO }), 'eu');
    expect(plan).toMatchObject({ action: 'skip', reason: expect.stringMatching(/Bônus de XP ativo até .*guardo os pontos/) });
    expect(notes.some((n) => n.startsWith('Bônus automático: Bônus de XP ativo até'))).toBe(true);
    expect(f.view({ twitch: pcfg({ redeemReward: REDEEM_AUTO }), kick: pcfg() }).platforms.twitch.redeemBrain).toMatchObject({ action: 'save', type: 'xp' });
  });

  it('opção manual continua resgatando o tipo escolhido, sem o cérebro', () => {
    const { f, estado } = setup();
    f.sync([estado()], [], [goal({ objective: 'capture', captureTarget: 'Charmeleon' })]);
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'redeem', type: 'xp' });
    expect(f.view({ twitch: pcfg({ redeemReward: 'xp' }), kick: pcfg() }).platforms.twitch.redeemBrain).toBeNull();
  });
});
