// F2 · aceite do FarmRecorder com relógio falso, trilha ordenada e fixtures de F1. Só mocks offline.
import { describe, expect, it } from 'vitest';
import { FARM_LIMITS } from '../shared/farm';
import type { FarmEvent, FarmHistoryV1, FarmRecorder } from '../shared/farm';
import { createFarmRecorder, IDLE_GAP_MS, WIPE_DEDUP_MS } from '../electron/farm/measurement';
import { WIPE_DEDUP_MS as ENGINE_WIPE_DEDUP_MS } from '../electron/autopilot/engine';
import { FX_ACCOUNT_IDS, FX_ITEM, FX_SLUGS, FX_SPECIES, HOUR, MIN, T0, makeClock, makeFarmHistory, makeMixedBatch } from './farm-f1-fixtures';
import { Harness, baseEstado, kill, pk, refPriceBattleUse } from './farm-f2-harness';

const started = (h = new Harness()) => { h.welcome(); return h; };

describe('F2 · contrato e constantes', () => {
  it('o recorder satisfaz FarmRecorder e a deduplicação de wipe é a mesma do engine', () => {
    const clock = makeClock();
    const rec: FarmRecorder = createFarmRecorder({ clock, accountId: 'fx-main', priceBattleUse: refPriceBattleUse });
    expect(rec.snapshot().current).toBeNull();
    expect(WIPE_DEDUP_MS).toBe(ENGINE_WIPE_DEDUP_MS);
  });
});

describe('F2 · visitas', () => {
  it('abre na chegada confirmada; eco triplo (campo.init, hunt, estado) não abre outra', () => {
    const h = started();
    const v = h.current!.visitId;
    h.campo(FX_SLUGS.a);
    h.battle({ k: 'hunt', slug: FX_SLUGS.a });
    h.delta({ huntSlug: FX_SLUGS.a, level: 80 });
    expect(h.current!.visitId).toBe(v);
    expect(h.history.segments).toHaveLength(1);
  });

  it('A→B→A são três visitas, a última como retorno', () => {
    const h = started();
    h.hunt(2);
    h.battle({ k: 'hunt', slug: FX_SLUGS.b });
    h.hunt(2);
    h.campo(FX_SLUGS.a);
    h.hunt(1);
    const segs = h.history.segments;
    expect(segs.map((s) => s.context.slug)).toEqual([FX_SLUGS.a, FX_SLUGS.b, FX_SLUGS.a]);
    expect(new Set(segs.map((s) => s.visitId)).size).toBe(3);
    expect(segs.map((s) => s.openReason)).toEqual(['arrival', 'arrival', 'return']);
    expect(segs[0].closeReason).toBe('left');
  });

  it('lote kill A / hunt B / kill B atribui cada abate à rota daquele ponto do lote', () => {
    const h = started();
    h.tick(5_000);
    h.battle(kill(), { k: 'hunt', slug: FX_SLUGS.b }, kill(), kill());
    const [a, b] = h.history.segments;
    expect(a.context.slug).toBe(FX_SLUGS.a);
    expect(a.kills.value).toBe(1);
    expect(b.context.slug).toBe(FX_SLUGS.b);
    expect(b.kills.value).toBe(2);
  });

  it('o lote misto da fixture F1 também: dois abates iguais legítimos em B contam os dois', () => {
    const clock = makeClock();
    const rec = createFarmRecorder({ clock, accountId: 'fx-main', priceBattleUse: refPriceBattleUse });
    rec.ingest([{ receivedAt: T0 - 1, order: 0, generation: 1, kind: 'arrival-confirmed', slug: FX_SLUGS.a, origin: 'welcome' }]);
    rec.ingest(makeMixedBatch());
    const segs = rec.snapshot().history.segments;
    expect(segs.map((s) => [s.context.slug, s.kills.value])).toEqual([[FX_SLUGS.a, 1], [FX_SLUGS.b, 2]]);
    // Venda do mesmo lote vai para vendas, não para renda de combate nem drops.
    expect(segs[1].sales.gold).toBe(1_000);
    expect(segs[1].income.gold).toBe(100);
    expect(segs[1].drops).toEqual([]);
  });

  it('confirmação recusada: sem eco, os abates seguem na rota atual', () => {
    const h = started();
    h.tick(5_000);
    // O engine pediu B, o jogo recusou ({t:'erro'}): nenhuma chegada.
    h.battle(kill());
    expect(h.current!.slug).toBe(FX_SLUGS.a);
    expect(h.current!.xp.trainer.value).toBe(150);
  });

  it('confirmação tardia: abate de B antes do eco não entra em A nem em B', () => {
    const h = started();
    h.tick(5_000);
    h.rec.ingest([{ receivedAt: h.clock.now(), order: 0, generation: 1, batchId: 'late', kind: 'combat', outcome: 'kill', slug: FX_SLUGS.b, xp: { trainer: 999 }, gold: 1 }]);
    h.battle({ k: 'hunt', slug: FX_SLUGS.b });
    expect(h.history.segments[0].kills.value).toBe(0);
    expect(h.current!.slug).toBe(FX_SLUGS.b);
    expect(h.current!.xp.trainer.value).toBe(0);
    expect(h.rec.diagnostics().unattributed).toBe(1);
  });
});

describe('F2 · identidade, replay e dupla contagem', () => {
  it('replay do mesmo lote (geração+sequência) é rejeitado; dois abates iguais em lotes diferentes contam', () => {
    const h = started();
    h.tick(5_000);
    h.battle(kill());
    h.tick(5_000);
    h.battle(kill());
    const before = h.current!.xp.trainer.value;
    expect(before).toBe(300);
    // F6 reprocessando os mesmos eventos (mesma identidade) não muda nada.
    h.rec.ingest(h.seen.filter((e) => e.kind === 'combat'));
    expect(h.current!.xp.trainer.value).toBe(before);
    expect(h.rec.diagnostics().replays).toBe(2);
  });

  it('evento com id repetido é replay; sem id nem lote a leitura fica parcial', () => {
    const h = started();
    const base = { receivedAt: h.clock.now() + 1, order: 0, generation: 1 };
    const k = (extra: Partial<FarmEvent>) => ({ ...base, kind: 'combat', outcome: 'kill', slug: FX_SLUGS.a, xp: { trainer: 10 }, gold: 1, ...extra }) as FarmEvent;
    h.rec.ingest([k({ id: 'x1' }), k({ id: 'x1' }), k({}), k({})]);
    const seg = h.history.segments[0];
    expect(seg.kills.value).toBe(3);
    expect(seg.kills.ambiguous).toBe(true);
    expect(seg.gaps).toContain('no-stable-id');
  });

  it('captura com dois sinais (capturado shiny + shiny.captura) conta uma vez; contador sc não soma', () => {
    const h = started();
    h.tick(5_000);
    h.battle({ k: 'capturado', pokemon: { id: 77, speciesId: FX_SPECIES.target, shiny: true } }, { k: 'shiny.captura', especie: 'x' });
    h.delta({ dexMud: { 9101: { sv: 3, sc: 2, k: 11 } } });
    const s = h.history.segments[0];
    expect(s.captures.value).toBe(1);
    expect(s.shiny.caught).toEqual({ value: 1, by: 'event' });
    expect(s.shiny.seen).toEqual({ value: 1, by: 'counter-delta' });
    // Sem bola ligada a alvo shiny, a tentativa é só limite inferior inferido pela captura.
    expect(s.shiny.attempts).toMatchObject({ value: 1, by: 'inferred', ambiguous: true });
  });

  it('sinais shiny em ordem inversa e em lotes seguidos também pareiam', () => {
    const h = started();
    h.tick(5_000);
    h.battle({ k: 'shiny.captura', especie: 'x' });
    h.tick(1_000);
    h.battle({ k: 'capturado', pokemon: { id: 78, shiny: true } });
    expect(h.history.segments[0].captures.value).toBe(1);
  });

  it('zero real e campo ausente ficam distintos', () => {
    const h = started();
    h.tick(5_000);
    h.battle(kill({ xpTreinador: 0, xp: 0, xpPokemon: 0, ouro: 0, ouroLoot: 0 }));
    let s = h.history.segments[0];
    expect(s.xp.trainer).toMatchObject({ value: 0, by: 'event' });
    expect(s.income.gold).toBe(0);
    expect(h.current!.xpPerHour).toMatchObject({ value: 0, status: 'measured' });

    const g = started(new Harness('fx-alt1'));
    g.tick(5_000);
    g.battle({ k: 'morte', quem: 'selvagem' });
    s = g.history.segments[0];
    expect(s.xp.trainer).toEqual({ value: null, by: 'none', ambiguous: true });
    expect(s.xp.active.value).toBeNull();
    expect(s.income.gold).toBeNull();
    expect(g.current!.xpPerHour).toMatchObject({ value: null, status: 'unavailable' });
    expect(s.shiny.seen).toEqual({ value: 0, by: 'counter-delta' });
  });

  it('venda e depósito no mesmo lote do abate ficam fora da renda e dos drops', () => {
    const h = started();
    h.tick(5_000);
    h.battle(kill({ drops: [{ itemId: FX_ITEM.drop, qtd: 2 }] }), { k: 'marketVendido', valor: 500, moeda: 'orb' }, { k: 'venda', valor: 300 });
    h.rec.ingest([{ receivedAt: h.clock.now(), order: 0, generation: 1, batchId: 'dep', kind: 'move', moveKind: 'deposit', itemId: FX_ITEM.drop, qty: 5 }]);
    const s = h.history.segments[0];
    expect(s.income.gold).toBe(50);
    expect(s.sales).toEqual({ orb: 500, gold: 300 });
    expect(s.drops).toEqual([{ itemId: FX_ITEM.drop, qty: 2, by: 'event' }]);
  });

  it('bossMorto fica fora da caça: só observação de boss', () => {
    const h = started();
    h.tick(5_000);
    h.battle({ k: 'bossMorto', xpTreinador: 9_999, drops: [{ itemId: FX_ITEM.bossToken, qtd: 1 }] });
    expect(h.current!.xp.trainer.value).toBe(0);
    expect(h.history.bossObservations).toHaveLength(1);
    expect(h.history.bossObservations[0]).toMatchObject({ editionKey: null, drops: [{ itemId: FX_ITEM.bossToken, qty: 1 }] });
  });

  it('custos por família pelo callback; item sem preço deixa o líquido indisponível, nunca zero', () => {
    const h = started();
    h.tick(5_000);
    h.battle(kill(), { k: 'bola', ballId: FX_ITEM.ball }, { k: 'cura', itemId: FX_ITEM.potion });
    expect(h.history.segments[0].costs.ball).toMatchObject({ cost: 200, unknownCost: false });
    expect(h.current!.netGoldPerHour.status).toBe('measured');
    h.battle({ k: 'revive', itemId: 4242 });
    expect(h.current!.netGoldPerHour).toMatchObject({ value: null, gap: 'unknown-cost' });
    expect(h.history.segments[0].gaps).toContain('unknown-cost');
  });
});

describe('F2 · condições e segmentos', () => {
  it('ativo de mesma espécie, outro indivíduo: segmento novo na mesma visita', () => {
    const h = new Harness();
    h.welcome(baseEstado({ pokemons: { 1: pk(1, 0, FX_SPECIES.other), 2: pk(2, 1, FX_SPECIES.other) } }));
    h.hunt(1);
    h.delta({ activeId: 2 });
    h.hunt(1);
    const segs = h.history.segments;
    expect(segs).toHaveLength(2);
    expect(segs[0].visitId).toBe(segs[1].visitId);
    expect(segs[1].openReason).toBe('context-change');
    expect(segs.map((s) => s.context.active?.pokemonId)).toEqual([1, 2]);
  });

  it('nível do treinador, XP e ticks de duração não segmentam', () => {
    const h = started();
    for (let i = 0; i < 6; i++) { h.hunt(0.5); h.delta({ level: 81 + i, xp: 1_000_000 + i * 50 }); }
    expect(h.history.segments).toHaveLength(1);
  });

  it('boost que expira no meio fecha a leitura no horário exato da expiração', () => {
    const h = new Harness();
    h.welcome(baseEstado({ loja: { boosts: { xp: T0 + 5 * MIN } } }));
    h.hunt(8);
    const segs = h.history.segments;
    expect(segs).toHaveLength(2);
    expect(segs[0].endedAt).toBe(T0 + 5 * MIN);
    expect(segs[0].context.boosts.map((b) => b.id)).toEqual(['boost:xp']);
    expect(segs[1].context.boosts).toEqual([]);
    expect(segs[0].activeMs).toBe(5 * MIN);
  });

  it('morte + wipe + Centro: um nocaute, perda de XP e recuperação contadas uma vez', () => {
    const h = started();
    h.hunt(5);
    const wipeAt = h.clock.now() + 1_000;
    h.tick(1_000);
    h.battle({ k: 'morte', quem: 'time' }, { k: 'morte', quem: 'time', wipe: true }, { k: 'wipe', msg: 'x' });
    h.tick(2_000);
    h.delta({ noCentro: true, xp: 999_000 });
    h.tick(30_000);
    h.battle({ k: 'wipe' });
    h.tick(60_000);
    h.delta({ noCentro: false });
    const s = h.history.segments[0];
    expect(s.wipes.value).toBe(1);
    expect(s.deaths.value).toBe(2);
    expect(s.downtimeMs).toBe(h.clock.now() - wipeAt);
    expect(s.xp.lostToDeaths).toEqual({ value: 1_000, by: 'counter-delta' });
    expect(h.current!.visitId).toBe(s.visitId);
    expect(h.rec.diagnostics().suspended).toBeNull();
    h.hunt(5);
    const cur = h.current!;
    expect(cur.downtimeMs).toBe(s.downtimeMs);
    // Líquido: (XP - perda) sobre ativo + recuperação, informado no motivo.
    const expected = ((cur.xp.trainer.value! - 1_000) / (cur.activeMs + cur.downtimeMs)) * HOUR;
    expect(cur.netXpPerHour.value).toBeCloseTo(expected, 6);
    expect(cur.netXpPerHour.reason).toContain('perda de XP 1000');
    expect(cur.xpPerHour.value).toBeCloseTo((cur.xp.trainer.value! / cur.activeMs) * HOUR, 6);
  });

  it('Centro e volta para outra rota fecha a visita como centro', () => {
    const h = started();
    h.hunt(2);
    h.battle({ k: 'wipe' });
    h.tick(5_000);
    h.delta({ noCentro: true });
    h.tick(5_000);
    h.delta({ noCentro: false, huntSlug: FX_SLUGS.b });
    const [a, b] = h.history.segments;
    expect(a.closeReason).toBe('center');
    expect(a.downtimeMs).toBe(10_000);
    expect(b.context.slug).toBe(FX_SLUGS.b);
  });

  it('outra área (safari) é saída comprovada: voltar abre visita nova', () => {
    const h = started();
    h.hunt(2);
    h.delta({ safari: { dentro: true } });
    h.tick(10 * MIN);
    h.delta({ safari: { dentro: false } });
    const segs = h.history.segments;
    expect(segs).toHaveLength(2);
    expect(segs[0].closeReason).toBe('other-area');
    expect(segs[1].openReason).toBe('return');
    expect(segs[0].activeMs).toBeLessThan(2.1 * MIN);
  });

  it('inatividade não coberta suspende; abate na mesma rota retoma sem contar o buraco', () => {
    const h = started();
    h.hunt(2);
    const active = h.current!.activeMs;
    h.tick(10 * MIN);
    expect(h.rec.diagnostics().suspended).toBe('idle');
    expect(h.current!.activeMs).toBe(active + IDLE_GAP_MS);
    h.battle(kill());
    expect(h.rec.diagnostics().suspended).toBeNull();
    h.hunt(1);
    expect(h.current!.activeMs).toBeLessThan(active + IDLE_GAP_MS + 1.01 * MIN);
    expect(h.history.segments[0].gaps).toContain('ambiguous-interval');
  });

  it('pausa de automação com combate observado continua a leitura; sem combate fica suspensa', () => {
    const h = started();
    h.hunt(1);
    h.rec.ingest([{ receivedAt: h.clock.now(), order: 0, generation: 1, batchId: 'mode', kind: 'interrupt', why: 'mode-change' }]);
    expect(h.rec.diagnostics().suspended).toBe('mode-change');
    h.tick(5_000);
    h.battle(kill());
    expect(h.rec.diagnostics().suspended).toBeNull();
    expect(h.history.segments).toHaveLength(1);
  });

  it('contador que caiu reancora e só retoma com confirmação', () => {
    const h = started();
    h.hunt(1);
    h.delta({ xp: 10 }); // queda sem nocaute
    expect(h.rec.diagnostics().suspended).toBe('counter-dropped');
    h.tick(5_000);
    h.battle(kill());
    expect(h.current!.xp.trainer.value).toBe(150 * 6);
    h.campo(FX_SLUGS.a);
    expect(h.rec.diagnostics().suspended).toBeNull();
    h.tick(5_000);
    h.battle(kill());
    expect(h.current!.xp.trainer.value).toBe(150 * 7);
  });
});

describe('F2 · reset, queda e reinício', () => {
  it('reset fecha a leitura e abre outra; repetido é idempotente; histórico preservado', () => {
    const h = started();
    h.hunt(3);
    const v1 = h.current!.visitId;
    h.clock.advance(1_000);
    const r1 = h.rec.reset(v1);
    expect(r1.ok).toBe(true);
    const v2 = r1.ok ? r1.visitId : '';
    expect(v2).not.toBe(v1);
    expect(h.rec.reset(v1)).toEqual({ ok: true, visitId: v2 });
    expect(h.rec.reset()).toEqual({ ok: true, visitId: v2 });
    expect(h.rec.reset('outra')).toEqual({ ok: false, error: 'visit-mismatch' });
    const segs = h.history.segments;
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ visitId: v1, closeReason: 'reset' });
    expect(segs[0].kills.value).toBe(18);
    expect(segs[1]).toMatchObject({ visitId: v2, openReason: 'reset', endedAt: null });
    expect(h.current!.xp.trainer.value).toBe(0);
  });

  it('reset sem leitura ativa devolve erro tipado', () => {
    const clock = makeClock();
    const rec = createFarmRecorder({ clock, accountId: 'fx-main', priceBattleUse: refPriceBattleUse });
    expect(rec.reset('x')).toEqual({ ok: false, error: 'no-active-reading' });
  });

  it('queda de conexão suspende; a nova geração reconfirma e a mesma visita continua', () => {
    const h = started();
    h.hunt(2);
    const v = h.current!.visitId;
    h.disconnect();
    expect(h.rec.diagnostics().suspended).toBe('disconnect');
    h.tick(3 * MIN);
    h.reconnect();
    h.welcome(baseEstado({ xp: 1_000_900 }));
    expect(h.rec.diagnostics().suspended).toBeNull();
    expect(h.current!.visitId).toBe(v);
    h.hunt(1);
    expect(h.current!.activeMs).toBeLessThan(3.1 * MIN);
    expect(h.history.segments[0].gaps).toContain('ambiguous-interval');
  });

  it('pacote tardio de geração antiga é descartado', () => {
    const h = started();
    h.hunt(1);
    const xp = h.current!.xp.trainer.value;
    h.reconnect();
    h.welcome();
    h.trail.push({ generation: 1, seq: 999, receivedAt: h.clock.now(), msg: { t: 'batalha', ev: [kill()] } });
    expect(h.current!.xp.trainer.value).toBe(xp);
  });

  it('reinício: restore fecha a leitura aberta como interrompida e não retoma sem chegada', () => {
    const h = started();
    h.hunt(4);
    const saved = JSON.parse(JSON.stringify(h.history)) as FarmHistoryV1;
    const clock = makeClock(h.clock.now() + HOUR);
    const rec = createFarmRecorder({ clock, accountId: 'fx-main', priceBattleUse: refPriceBattleUse });
    rec.restore(saved);
    rec.restore(saved); // repetido não duplica
    const snap = rec.snapshot();
    expect(snap.current).toBeNull();
    expect(snap.history.segments).toHaveLength(1);
    expect(snap.history.segments[0]).toMatchObject({ closeReason: 'interrupted', endedAt: saved.updatedAt });
    rec.ingest([{ receivedAt: clock.now(), order: 0, generation: 1, batchId: 'w', kind: 'arrival-confirmed', slug: FX_SLUGS.a, origin: 'welcome' }]);
    expect(rec.snapshot().current!.visitId).not.toBe(saved.segments[0].visitId);
    expect(rec.snapshot().history.segments[1].openReason).toBe('return');
  });

  it('restore aceita o histórico da fixture F1 e ignora lixo', () => {
    const clock = makeClock();
    const rec = createFarmRecorder({ clock, accountId: 'fx-main', priceBattleUse: refPriceBattleUse });
    rec.restore(null);
    rec.restore({ v: 2 } as unknown as FarmHistoryV1);
    rec.restore({ ...makeFarmHistory(), segments: [...makeFarmHistory().segments, { junk: true } as never] });
    expect(rec.snapshot().history.segments).toHaveLength(2);
    expect(rec.snapshot().history.bossObservations).toHaveLength(2);
  });
});

describe('F2 · janelas e comparação', () => {
  it('janela curta: taxa rotulada, sem checkpoint e com minutos faltantes', () => {
    const h = started();
    h.hunt(1.5);
    const cur = h.current!;
    expect(cur.shortSample).toBe(true);
    expect(cur.xpPerHour.shortSample).toBe(true);
    const c60 = h.rec.compare(60);
    expect(c60).toMatchObject({ status: 'missing', gap: 'no-checkpoint', deltas: null });
    expect(c60.minutesMissing).toBe(59);
  });

  it('janela longa: checkpoints exatos em 30 e 60 min ativos', () => {
    const h = started();
    h.hunt(61);
    const cps = h.history.segments[0].checkpoints;
    expect(cps.map((c) => c.atActiveMin)).toEqual([30, 60]);
    expect(cps[0].at).toBe(T0 + 30 * MIN);
    // 179 abates em 30 min exatos (o 180º cai depois do checkpoint).
    expect(cps[0].rates.killsPerHour.value).toBeCloseTo(179 * 2, 6);
  });

  it('pares 30 min com condições equivalentes comparam; tier divergente não funde', () => {
    const h = started();
    h.hunt(31);
    h.battle({ k: 'hunt', slug: FX_SLUGS.b });
    h.hunt(31, 8_000);
    const c = h.rec.compare(30);
    expect(c.status).toBe('ready');
    expect(c.a?.slug).toBe(FX_SLUGS.b);
    expect(c.b?.slug).toBe(FX_SLUGS.a);
    expect(c.deltas!.killsPerHour.value).toBeGreaterThan(0);

    const g = started(new Harness('fx-alt1'));
    g.hunt(31);
    g.battle({ k: 'hunt', slug: FX_SLUGS.outland });
    // Tier confirmado chega por F6/F3 (resolveTier); o normalizador não lê campo de tier sem amostra.
    g.rec.ingest([{ receivedAt: g.clock.now(), order: 0, generation: 1, batchId: 'tier', kind: 'state', context: { tier: { current: 3, allowedMax: 3, nextLevel: null, multiplier: null, source: 'event', baseKnown: false } } }]);
    g.hunt(31);
    const d = g.rec.compare(30);
    expect(d.status).toBe('incompatible');
    expect(d.divergent).toContain('tier');
    expect(d.deltas).toBeNull();
  });
});

describe('F2 · limites e quatro contas', () => {
  it('histórico limitado: segmentos, resumos e bosses com teto e tamanho', () => {
    const h = started();
    for (let i = 0; i < 130; i++) { h.battle({ k: 'hunt', slug: i % 2 ? FX_SLUGS.a : FX_SLUGS.b }); h.hunt(0.3); h.battle({ k: 'bossMorto' }); }
    const hist = h.history;
    expect(hist.segments.length).toBeLessThanOrEqual(FARM_LIMITS.maxClosedSegments);
    expect(hist.summaries.length).toBeLessThanOrEqual(FARM_LIMITS.maxVisitSummaries);
    expect(hist.summaries.length).toBeGreaterThan(0);
    expect(hist.bossObservations.length).toBe(FARM_LIMITS.maxBossObservations);
    expect(Buffer.byteLength(JSON.stringify(hist))).toBeLessThan(FARM_LIMITS.maxFarmHistoryBytes);
    expect(Buffer.byteLength(JSON.stringify(h.current))).toBeLessThan(FARM_LIMITS.maxFarmViewBytes);
  });

  it('snapshot devolve cópias: mexer no retrato não muda o recorder', () => {
    const h = started();
    h.hunt(1);
    const snap = h.rec.snapshot();
    snap.history.segments[0].kills.value = 9_999;
    snap.current!.context.boosts.push({ id: 'x', kind: 'xp', multiplier: 2, expiresAt: null, source: 'manual' });
    expect(h.current!.context.boosts).toEqual([]);
    expect(h.history.segments[0].kills.value).toBe(6);
  });

  it('quatro contas com os mesmos slugs, itens e ids ficam isoladas', () => {
    const hs = FX_ACCOUNT_IDS.map((id) => started(new Harness(id)));
    hs.forEach((h, i) => h.hunt(1 + i));
    hs[2].rec.reset(hs[2].current!.visitId);
    const kills = hs.map((h) => h.history.segments.reduce((s, x) => s + (x.kills.value ?? 0), 0));
    expect(kills).toEqual([6, 12, 18, 24]);
    expect(hs.map((h) => h.current!.context.accountId)).toEqual([...FX_ACCOUNT_IDS]);
    expect(hs.map((h) => h.history.segments.length)).toEqual([1, 1, 2, 1]);
  });

  it('nenhum segredo nem payload cru no histórico', () => {
    const h = new Harness();
    h.welcome(baseEstado({ nick: 'segredo-nick', token: 'tok-secreto' }));
    h.hunt(1);
    const json = JSON.stringify(h.rec.snapshot());
    expect(json).not.toContain('segredo-nick');
    expect(json).not.toContain('tok-secreto');
    expect(json).not.toContain('"ev"');
  });
});
