import { describe, expect, it } from 'vitest';
import { MetricsTracker, RateWindow, accountPlace, updatePvp, emptyEstado, extractIncomingDms, mergeEstado } from '../electron/pokeidle/protocol';
import { DayTracker } from '../electron/insights';
import { reconnectDelay } from '../electron/pokeidle/ws-client';

describe('mergeEstado (delta)', () => {
  const base = mergeEstado(emptyEstado(), {
    cheio: true,
    ouro: 100,
    pokemons: [{ id: 1, nivel: 5, nome: 'A' }, { id: 2, nivel: 7, nome: 'B' }],
    dexMud: [{ id: 'bulbasaur', visto: true }],
  });

  it('cheio substitui pokémons e dex', () => {
    const s = mergeEstado(base, { cheio: true, pokemons: [{ id: 9, nivel: 1 }] });
    expect(Object.keys(s.pokemons)).toEqual(['9']);
    expect(s.dex).toEqual({});
    expect(s.ouro).toBe(100); // escalares persistem
  });
  it('pkMud faz upsert completo, pkParcial mescla campos, pkFora remove', () => {
    let s = mergeEstado(base, { pkMud: [{ id: 1, nivel: 6, nome: 'A2' }] });
    expect(s.pokemons['1']).toEqual({ id: 1, nivel: 6, nome: 'A2' });
    s = mergeEstado(s, { pkParcial: [{ id: 2, nivel: 8 }] });
    expect(s.pokemons['2']).toEqual({ id: 2, nivel: 8, nome: 'B' });
    s = mergeEstado(s, { pkFora: [1] });
    expect(s.pokemons['1']).toBeUndefined();
    expect(s.pokemons['2']).toBeDefined();
  });
  it('dexMud/dexFora e escalares', () => {
    let s = mergeEstado(base, { dexMud: [{ id: 'pikachu' }], ouro: 250 });
    expect(Object.keys(s.dex).sort()).toEqual(['bulbasaur', 'pikachu']);
    expect(s.ouro).toBe(250);
    s = mergeEstado(s, { dexFora: ['bulbasaur'] });
    expect(Object.keys(s.dex)).toEqual(['pikachu']);
  });
  it('não muta o estado anterior', () => {
    mergeEstado(base, { pkFora: [1], ouro: 1 });
    expect(base.pokemons['1']).toBeDefined();
    expect(base.ouro).toBe(100);
  });
});

describe('XP/h', () => {
  it('janela deslizante calcula taxa por hora', () => {
    const w = new RateWindow(10 * 60_000);
    w.reset(0);
    w.add(30_000, 500);
    w.add(60_000, 500);
    // 1000 XP em 60s => 60.000/h
    expect(Math.round(w.perHour(60_000))).toBe(60_000);
  });
  it('descarta amostras fora da janela', () => {
    const w = new RateWindow(60_000);
    w.reset(0);
    w.add(1_000, 1000);
    w.add(100_000, 100);
    expect(Math.round(w.perHour(120_000))).toBe(Math.round((100 / 60_000) * 3_600_000));
  });
  it('perHourSince mede intervalo exato (benchmark 90s)', () => {
    const w = new RateWindow();
    w.reset(0);
    w.add(10_000, 90);
    w.add(95_000, 90);
    expect(Math.round(w.perHourSince(5_000, 95_000))).toBe(Math.round((180 / 90_000) * 3_600_000));
  });
  it('MetricsTracker agrega eventos de batalha', () => {
    const m = new MetricsTracker(0);
    const out = m.ingestBattle({ t: 'batalha', ev: [
      { t: 'morte', xp: 100 }, { t: 'morte', xp: 50 }, { t: 'capturado' }, { t: 'levelup' },
      { t: 'shiny.captura', nome: 'Pikachu' }, { t: 'drop.raro', nome: 'Stone' }, { t: 'venda', valor: 30 },
      { t: 'morte', lado: 'time', wipe: true },
    ] }, 60_000);
    expect(m.kills).toBe(2);
    expect(m.xpTotal).toBe(150);
    expect(m.captures).toBe(1);
    expect(m.shinies).toBe(1);
    expect(m.rareDrops).toBe(1);
    expect(m.salesValue).toBe(30);
    expect(m.wipes).toBe(1);
    expect(out.map((e) => e.kind).sort()).toEqual(['drop_raro', 'sale', 'shiny', 'wipe']);
    expect(Math.round(m.xpPerHour(60_000))).toBe(9000);
  });
});

describe('payloads reais do Hubzy', () => {
  it('k:morte selvagem soma abate, xpTreinador e drop raro 70012', () => {
    const m = new MetricsTracker(0);
    const out = m.ingestBattle({ t: 'batalha', ev: [
      { k: 'morte', quem: 'selvagem', xpTreinador: 120, drops: [{ itemId: 70012, nome: 'Shiny Stone Frag', qtd: 1 }] },
      { k: 'morte', quem: 'time', wipe: true },
      { k: 'morte', quem: 'time' },
    ] }, 60_000);
    expect(m.kills).toBe(1);
    expect(m.xpTotal).toBe(120);
    expect(m.rareDrops).toBe(1);
    expect(m.wipes).toBe(1);
    expect(out.map((e) => e.kind).sort()).toEqual(['drop_raro', 'wipe']);
  });
  it('k:bossMorto soma XP e drops raros sem contar abate', () => {
    const m = new MetricsTracker(0);
    m.ingestBattle({ ev: [{ k: 'bossMorto', xpTreinador: 500, drops: [{ itemId: 70000, nome: 'Boss Token' }, { itemId: 1 }] }] }, 1000);
    expect(m.kills).toBe(0);
    expect(m.xpTotal).toBe(500);
    expect(m.rareDrops).toBe(1);
  });
  it('k:capturado com pokemon.shiny conta shiny; sem shiny só captura', () => {
    const m = new MetricsTracker(0);
    const out = m.ingestBattle({ ev: [
      { k: 'capturado', pokemon: { nome: 'Eevee', shiny: true } },
      { k: 'capturado', pokemon: { nome: 'Rattata' } },
    ] }, 1000);
    expect(m.captures).toBe(2);
    expect(m.shinies).toBe(1);
    expect(out).toEqual([{ kind: 'shiny', detail: 'Eevee' }]);
  });
  it('k:marketVendido soma venda', () => {
    const m = new MetricsTracker(0);
    const out = m.ingestBattle({ ev: [{ k: 'marketVendido', descricao: 'Pokébola', moeda: 'gold', valor: 250 }] }, 1000);
    expect(m.sales).toBe(1);
    expect(m.salesValue).toBe(250);
    expect(out).toEqual([{ kind: 'sale', detail: 'Pokébola', value: 250 }]);
  });
  it('dm na raiz (formato real) e amigos continuam funcionando', () => {
    expect(extractIncomingDms({ dm: { tipo: 1, de: 'Ash', texto: 'oi' } }, 'eu')).toEqual([{ from: 'Ash', text: 'oi' }]);
    expect(extractIncomingDms({ dm: { tipo: 3, de: 'Sis', texto: 'x' } }, 'eu')).toEqual([]);
    expect(extractIncomingDms({ dm: { tipo: 1, de: 'EU', texto: 'x' } }, 'eu')).toEqual([]);
  });
});

describe('DMs e reconexão', () => {
  it('ignora tipo 3 e mensagens próprias', () => {
    const dms = extractIncomingDms({ amigos: [
      { dm: { de: 'Ash', texto: 'oi', tipo: 1 } },
      { dm: { de: 'Sistema', texto: 'x', tipo: 3 } },
      { dm: { de: 'eu', texto: 'y', tipo: 1 } },
    ] }, 'eu');
    expect(dms).toEqual([{ from: 'Ash', text: 'oi' }]);
  });
  it('backoff respeita as faixas', () => {
    expect(reconnectDelay(1, undefined, () => 0)).toBe(800);
    expect(reconnectDelay(1, undefined, () => 1)).toBe(2500);
    expect(reconnectDelay(3, 1012, () => 0)).toBe(1000);
    expect(reconnectDelay(3, 1012, () => 1)).toBe(15000);
    expect(reconnectDelay(2, undefined, () => 0.5)).toBe(2000);
    expect(reconnectDelay(4, undefined, () => 0.5)).toBe(8000);
    expect(reconnectDelay(20, undefined, () => 1)).toBe(30000);
  });
});

describe('eventos de batalha e cobertura da sessão', () => {
  it('filtra safari e nível do Pokémon e aplica a nota mínima inclusive no limite', () => {
    const m = new MetricsTracker(0);
    const events = m.ingestBattle({ ev: [
      { k: 'autoHuntSemItens' }, { k: 'leilaoSuperado', descricao: 'Eevee' },
      { k: 'evolucao', de: 'Eevee', nome: 'Umbreon' },
      { k: 'morte', safari: true, ouro: 500, xp: 999 },
      { k: 'morte', quem: 'selvagem', ouro: 8, ouroLoot: 11 },
      { k: 'levelup', quem: 'treinador' }, { k: 'levelup', quem: 'pokemon' }, { k: 'levelup' },
      { k: 'capturado', pokemon: { nome: 'A', nota: 6.99 } },
      { k: 'capturado', pokemon: { nome: 'B', nota: 7 } },
    ] }, 100, 7);
    expect(events.map(e => e.kind)).toEqual(['no_items', 'outbid', 'evolution', 'high_grade']);
    expect(events[3]).toMatchObject({ grade: 7, detail: 'B · nota 7/10' });
    expect(m.snapshot(100)).toMatchObject({ kills: 1, xpTotal: 0, goldTotal: 19, levelups: 2, captures: 2, lastCaptureGrade: 7 });
  });

  it('conta intervalos até 90 s e mantém lacunas e silêncio final no denominador', () => {
    const t = new DayTracker(0);
    t.ingest({ ev: [{ k: 'morte', ouro: 5, ouroLoot: 7 }, { k: 'morte', safari: true, ouro: 999 }] }, 0);
    t.observe(90_000);
    t.observe(180_001);
    t.observe(200_001);
    const day = t.view(220_000);
    expect(day).toMatchObject({ gold: 12, kills: 1, observedMs: 110_000, sessionMs: 220_000, coverage: 0.5 });
    expect(t.view(240_000).observedMs).toBe(110_000);
  });

  it('resolve local da conta e preserva o placar quando só a fila muda', () => {
    expect(accountPlace({ noCentro: true }, 'outland')).toBe('center');
    expect(accountPlace({ safari: { dentro: true } }, 'route-1')).toBe('safari');
    expect(accountPlace({ torre: { andar: 3 } }, null)).toBe('tower');
    expect(accountPlace({ boss: { nome: 'Mew' } }, null)).toBe('boss');
    expect(accountPlace({}, 'outland-1')).toBe('outland');
    expect(accountPlace({}, 'route-1')).toBe('hunt');
    const rank = updatePvp(null, { rank: { pontos: 23, vitorias: 2 }, posicao: 11 });
    expect(updatePvp(rank, { fila: { na: true } })).toMatchObject({ points: 23, wins: 2, position: 11, queued: true });
  });
});
