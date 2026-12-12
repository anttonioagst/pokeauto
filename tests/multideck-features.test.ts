import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { AutopilotEngine, DEFAULT_AUTOPILOT, normalizeObjective } from '../electron/autopilot/engine';
import { MIN_SWITCH_GAIN, computeRisk, huntValue, pickBestHuntSwitch, rankHunts } from '../electron/autopilot/ranking';
import {
  HALF_LIFE_DAYS, MIN_REFS, MIN_REFS_EXCEPTIONAL, estimateValue, evaluateItem, evaluateListing, findComparables, pokemonProfile, reduceSale,
  verdictName, weightedQuantile, type Profile, type Sale,
} from '../electron/market/evaluator';
import { MARKET_OVERLAY_JS } from '../electron/market/inject';
import { MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';
import type { HuntMetric } from '../shared/types';

const hm = (slug: string, o: Partial<HuntMetric> = {}): HuntMetric => ({
  slug, xpPerHour: 0, goldPerHour: 0, killsPerHour: 0, shinies: 0, deaths: 0, deathsPerHour: 0, minutes: 30, risk: 'low', ...o,
});

describe('ranking de hunts', () => {
  it('risco: sem dados, baixo, médio e alto', () => {
    expect(computeRisk(5, 0)).toBeNull();
    expect(computeRisk(0.2, 10)).toBe('low');
    expect(computeRisk(0.5, 10)).toBe('medium');
    expect(computeRisk(2, 10)).toBe('high');
    expect(computeRisk(10, 0.5)).toBe('medium'); // pouco tempo: não condena a hunt
  });

  it('valor e ordem por objetivo (xp, ouro, shiny)', () => {
    const list = [
      hm('a', { xpPerHour: 100, goldPerHour: 10, killsPerHour: 50 }),
      hm('b', { xpPerHour: 50, goldPerHour: 90, killsPerHour: 20 }),
      hm('c', { xpPerHour: 10, goldPerHour: 5, killsPerHour: 200, shinies: 1 }),
    ];
    expect(rankHunts(list, 'xp').map((h) => h.slug)).toEqual(['a', 'b', 'c']);
    expect(rankHunts(list, 'gold').map((h) => h.slug)).toEqual(['b', 'a', 'c']);
    expect(rankHunts(list, 'shiny').map((h) => h.slug)).toEqual(['c', 'a', 'b']);
    expect(huntValue(list[2], 'shiny')).toBeCloseTo(200.001);
  });

  it('empate no valor: menos mortes/h na frente', () => {
    const r = rankHunts([hm('x', { xpPerHour: 10, deathsPerHour: 1 }), hm('y', { xpPerHour: 10, deathsPerHour: 0 })], 'xp');
    expect(r[0].slug).toBe('y');
  });

  it('filtro de risco alto: não escolhe hunt de risco alto, mesmo rendendo mais', () => {
    const list = [hm('rica', { xpPerHour: 1000, risk: 'high', deathsPerHour: 5 }), hm('segura', { xpPerHour: 100 })];
    expect(pickBestHuntSwitch(list, 'xp', null)).toBe('segura');
    expect(pickBestHuntSwitch(list, 'xp', 'rica')).toBe('segura'); // sai da atual de risco alto sem exigir ganho
  });

  it('sem candidata segura: null', () => {
    expect(pickBestHuntSwitch([hm('a', { risk: 'high' })], 'xp', null)).toBeNull();
    expect(pickBestHuntSwitch([], 'xp', 'a')).toBeNull();
  });

  it('regra dos 10%: só troca da atual com ganho suficiente', () => {
    expect(MIN_SWITCH_GAIN).toBe(0.1);
    const mk = (other: number) => [hm('atual', { xpPerHour: 100 }), hm('outra', { xpPerHour: other })];
    expect(pickBestHuntSwitch(mk(109), 'xp', 'atual')).toBeNull();
    expect(pickBestHuntSwitch(mk(110), 'xp', 'atual')).toBe('outra');
    expect(pickBestHuntSwitch(mk(150), 'xp', 'atual')).toBe('outra');
    expect(pickBestHuntSwitch([hm('atual', { xpPerHour: 100 })], 'xp', 'atual')).toBeNull();
    expect(pickBestHuntSwitch(mk(105), 'xp', 'atual', 0.05)).toBe('outra'); // limiar configurável
  });

  it('atual desconhecida: vai para a melhor', () => {
    expect(pickBestHuntSwitch([hm('a', { xpPerHour: 5 }), hm('b', { xpPerHour: 9 })], 'xp', 'fantasma')).toBe('b');
  });

  it('objetivo inválido vira xp', () => {
    expect(normalizeObjective('gold')).toBe('gold');
    expect(normalizeObjective('lixo')).toBe('xp');
    expect(normalizeObjective(undefined)).toBe('xp');
    expect(DEFAULT_AUTOPILOT.objective).toBe('xp');
  });

  it('motor: acumula por hunt e expõe o ranking com risco', () => {
    let now = 1_000_000;
    let gold = 0;
    const metrics = new MetricsTracker(now);
    const engine = new AutopilotEngine(
      {
        send: () => true,
        now: () => now,
        getEstado: () => mergeEstado(emptyEstado(), { nivel: 100, gold }),
        getCatalogs: () => ({}),
        metrics,
        log: () => undefined,
      },
      { ...DEFAULT_AUTOPILOT, mode: 'manual', objective: 'gold' },
    );
    engine.onHuntChanged('a');
    engine.tick();
    for (let i = 0; i < 30; i++) { now += 10_000; metrics.addXp(now, 100); gold += 50; engine.tick(); } // 5 min
    engine.onHuntChanged('b');
    for (let i = 0; i < 30; i++) { now += 10_000; metrics.addXp(now, 10); gold += 500; engine.tick(); }
    for (let i = 0; i < 5; i++) { engine.onWipe(); now += 30_000; } // 5 quedas reais (30 s entre elas) = risco alto
    const st = engine.status();
    expect(st.huntRanking.map((h) => h.slug)).toEqual(['b', 'a']); // objetivo ouro
    const a = st.huntRanking.find((h) => h.slug === 'a')!;
    const b = st.huntRanking.find((h) => h.slug === 'b')!;
    expect(a.xpPerHour).toBeGreaterThan(b.xpPerHour);
    expect(b.goldPerHour).toBeGreaterThan(a.goldPerHour);
    expect(a.risk).toBe('low');
    expect(b.risk).toBe('high');
    expect(b.deaths).toBe(5);
  });
});

const prof = (o: Partial<Profile> = {}): Profile => ({ sp: 25, sh: false, pot: 3, tm: false, lv: 50, grade: 10, ...o });
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const sale = (price: number, o: Partial<Sale> = {}): Sale => ({ ...prof(), price, currency: 'gold', at: NOW - DAY, ...o });
const many = (n: number, price: number, o: Partial<Sale> = {}) => Array.from({ length: n }, () => sale(price, o));

describe('avaliador de preço', () => {
  it('constantes', () => {
    expect(MIN_REFS).toBe(3);
    expect(MIN_REFS_EXCEPTIONAL).toBe(6);
    expect(HALF_LIFE_DAYS).toBe(7);
  });

  it('todos os vereditos pela razão preço/valor', () => {
    const sales = many(8, 1000);
    const v = (price: number) => evaluateListing(prof(), price, 'gold', sales, NOW).verdict;
    expect(v(600)).toBe('exceptional');
    expect(v(750)).toBe('great');
    expect(v(900)).toBe('good');
    expect(v(1000)).toBe('fair');
    expect(v(1500)).toBe('expensive');
    expect(verdictName('exceptional')).toBe('EXCEPCIONAL');
    expect(verdictName('insufficient')).toBe('POUCAS VENDAS');
  });

  it('insuficiente: poucas vendas parecidas, sem perfil ou preço inválido', () => {
    expect(evaluateListing(prof(), 500, 'gold', many(2, 1000), NOW)).toMatchObject({ verdict: 'insufficient', n: 2 });
    expect(evaluateListing(null, 500, 'gold', many(8, 1000), NOW).verdict).toBe('insufficient');
    expect(evaluateListing(prof(), 0, 'gold', many(8, 1000), NOW).verdict).toBe('insufficient');
    expect(evaluateListing(prof(), 500, 'orb', many(8, 1000), NOW).verdict).toBe('insufficient'); // outra moeda não conta
  });

  it('regra ≥ 6 referências: com 3 a 5 vendas, EXCEPCIONAL vira ÓTIMO', () => {
    expect(evaluateListing(prof(), 500, 'gold', many(5, 1000), NOW)).toMatchObject({ verdict: 'great', n: 5 });
    expect(evaluateListing(prof(), 500, 'gold', many(6, 1000), NOW)).toMatchObject({ verdict: 'exceptional', n: 6 });
  });

  it('meia-vida: venda recente pesa mais que venda antiga', () => {
    const sales = [...many(3, 1000, { at: NOW - 1 * DAY }), ...many(3, 2000, { at: NOW - 30 * DAY })];
    const e = estimateValue(prof(), 'gold', sales, NOW);
    expect(e.value).toBe(1000);
    // sem a antiga pesar menos (todas com a mesma idade), a mediana sobe para o lado mais caro
    const same = [...many(3, 1000, { at: NOW - DAY }), ...many(4, 2000, { at: NOW - DAY })];
    expect(estimateValue(prof(), 'gold', same, NOW).value).toBe(2000);
    // uma venda com 7 dias pesa metade de uma de hoje
    const w = weightedQuantile([{ v: 1, w: 1 }, { v: 2, w: 0.5 ** (7 / HALF_LIFE_DAYS) }], 0.5);
    expect(w).toBe(1);
  });

  it('quantil ponderado (relativo): mediana, p25, p75 e vazios', () => {
    const p = [{ v: 10, w: 1 }, { v: 20, w: 1 }, { v: 30, w: 1 }, { v: 40, w: 1 }];
    expect(weightedQuantile(p, 0.5)).toBe(20);
    expect(weightedQuantile(p, 0.25)).toBe(10);
    expect(weightedQuantile(p, 0.75)).toBe(30);
    expect(weightedQuantile(p, 1)).toBe(40);
    expect(weightedQuantile([{ v: 5, w: 0 }], 0.5)).toBeNull();
    expect(weightedQuantile([], 0.5)).toBeNull();
    // peso desloca o quantil
    expect(weightedQuantile([{ v: 10, w: 1 }, { v: 99, w: 9 }], 0.5)).toBe(99);
    const e = estimateValue(prof(), 'gold', [sale(100), sale(200), sale(300), sale(400)], NOW);
    expect(e.p25!).toBeLessThanOrEqual(e.value!);
    expect(e.p75!).toBeGreaterThanOrEqual(e.value!);
  });

  it('comparáveis: filtra espécie/shiny/potência e abre a tolerância de nível', () => {
    const sales = [sale(1), sale(1, { sh: true }), sale(1, { sp: 1 }), sale(1, { pot: 5 }), sale(1, { currency: 'orb' })];
    expect(findComparables(prof(), 'gold', sales)).toHaveLength(1);
    const lvs = [50, 58, 62, 70].map((lv) => sale(100, { lv }));
    expect(findComparables(prof({ lv: 50 }), 'gold', lvs).length).toBeGreaterThanOrEqual(MIN_REFS);
  });

  it('perfil e venda reduzida a partir do formato do jogo', () => {
    expect(pokemonProfile({ speciesId: 25, shiny: 1, potencia: 9, level: 0, nota: 12 })).toEqual({ sp: 25, sh: true, pot: 5, tm: false, lv: 1, grade: 12 });
    expect(pokemonProfile({ speciesId: 0 })).toBeNull();
    expect(pokemonProfile(null)).toBeNull();
    const row = { tipo: 'pokemon', ficha: { speciesId: 25, level: 50 }, bruto: 3000, qtd: 3, em: NOW, moeda: 'gold' };
    expect(reduceSale(row)).toMatchObject({ sp: 25, price: 1000, currency: 'gold', at: NOW });
    expect(reduceSale({ ...row, tipo: 'item' })).toBeNull();
    expect(reduceSale({ ...row, ficha: { speciesId: 25, leilao: true } })).toBeNull();
    expect(reduceSale({ ...row, moeda: 'btc' })).toBeNull();
  });

  it('evaluateItem: compara com a média de 7 dias', () => {
    expect(evaluateItem(500, 1000, 10)).toMatchObject({ verdict: 'exceptional', pct: -50 });
    expect(evaluateItem(500, 1000, 3).verdict).toBe('great'); // poucas unidades: não é excepcional
    expect(evaluateItem(780, 1000, 10).verdict).toBe('great');
    expect(evaluateItem(900, 1000, 10).verdict).toBe('good');
    expect(evaluateItem(1000, 1000, 10).verdict).toBe('fair');
    expect(evaluateItem(2000, 1000, 10)).toMatchObject({ verdict: 'expensive', pct: 100 });
    expect(evaluateItem(0, 1000, 10).verdict).toBe('insufficient');
    expect(evaluateItem(10, 0, 10).verdict).toBe('insufficient');
  });
});

describe('MARKET_OVERLAY_JS', () => {
  it('é JavaScript válido', () => {
    expect(() => new vm.Script(MARKET_OVERLAY_JS)).not.toThrow();
  });

  it('só roda no jogo, uma vez e fora de iframes', () => {
    expect(MARKET_OVERLAY_JS).toContain('window.top !== window');
    expect(MARKET_OVERLAY_JS).toContain('__pokeautoMarket');
    expect(MARKET_OVERLAY_JS).toContain('pokeidle');
  });

  it('é somente leitura: nunca cria anúncio, compra ou vende', () => {
    for (const forbidden of ['market.criar', 'market.comprar', 'shop.buy', 'market.vender', 'market.cancelar']) {
      expect(MARKET_OVERLAY_JS).not.toContain(forbidden);
    }
    const sent = [...MARKET_OVERLAY_JS.matchAll(/\bt:\s*'([^']+)'/g)].map((m) => m[1]).filter((t) => t.startsWith('market.'));
    expect(sent.length).toBeGreaterThan(0);
    for (const t of sent) expect(t).toBe('market.historicoGlobal');
  });

  it('espelha os limiares e vereditos do avaliador', () => {
    for (const name of ['EXCEPCIONAL', 'ÓTIMO', 'BOM', 'JUSTO', 'CARO', 'POUCAS VENDAS']) expect(MARKET_OVERLAY_JS).toContain(name);
    for (const n of ['0.65', '0.8', '0.92', '1.08']) expect(MARKET_OVERLAY_JS).toContain(n);
    expect(MARKET_OVERLAY_JS).toContain('MIN_REFS = 3');
    expect(MARKET_OVERLAY_JS).toContain('MIN_EXC = 6');
    expect(MARKET_OVERLAY_JS).toContain('HALF = 7');
  });
});
