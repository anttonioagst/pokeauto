// F6 · offline replay of the integration: four accounts, reset race, drop, restart, late packets, persistence and
// view cadence. Fictitious data from F1/F2 fixtures; no network, no account, no command.
import { describe, expect, it } from 'vitest';
import { FARM_LIMITS } from '../shared/farm';
import type { FarmView } from '../shared/farm';
import { FARM_PERSIST_MS, FARM_VIEW_MS } from '../electron/farm/integration';
import { FX_ACCOUNT_IDS, FX_ITEM, FX_SLUGS, MIN } from './farm-f1-fixtures';
import { FarmRig, baseEstado, kill } from './farm-f6-harness';

const SECRET_TOKEN = 'tok-ficticio-123';
const SECRET_NICK = 'nick-ficticio';

const started = (id: string = FX_ACCOUNT_IDS[0]) => {
  const r = new FarmRig(id);
  r.connect();
  r.wire.welcome(baseEstado({ nick: SECRET_NICK, token: SECRET_TOKEN }));
  return r;
};

describe('F6 · quatro contas, mesmos slugs e IDs', () => {
  it('uma principal e três alts medem isoladas, sem cruzar visitas nem contadores', () => {
    const rigs = FX_ACCOUNT_IDS.map((id) => started(id));
    // Same slug, same pokémon ids, same items: only the account differs.
    rigs.forEach((r, i) => r.hunt(2 + i, 10_000, { drops: [{ itemId: FX_ITEM.drop, qtd: 1 }] }));
    const views = rigs.map((r) => r.farm.view());
    const visitIds = views.map((v) => v.current!.visitId);
    expect(views.every((v) => v.current!.slug === FX_SLUGS.a)).toBe(true);
    views.forEach((v, i) => expect(v.current!.context.accountId).toBe(FX_ACCOUNT_IDS[i]));
    // Kills differ by the minutes each account hunted.
    const kills = rigs.map((r) => r.farm.recorder.snapshot().history.segments.at(-1)!.kills.value);
    expect(kills).toEqual([12, 18, 24, 30]);
    // Resetting the main never touches the alts.
    expect(rigs[0].farm.reset(visitIds[0]).ok).toBe(true);
    rigs.slice(1).forEach((r, i) => expect(r.farm.view(r.clock.now() + FARM_VIEW_MS).current!.visitId).toBe(visitIds[i + 1]));
    // No account ever received a command from the farm.
    expect(rigs.every((r) => r.wire.sent.length === 0)).toBe(true);
  });
});

describe('F6 · reset estreito', () => {
  it('ID antigo é recusado, repetição do mesmo pedido é idempotente, sem comando ao jogo', () => {
    const r = started();
    r.hunt(3);
    const old = r.farm.view().current!.visitId;
    const first = r.farm.reset(old);
    expect(first.ok).toBe(true);
    const fresh = (first as { visitId: string }).visitId;
    // The same request again (double click) answers with the visit it already opened.
    expect(r.farm.reset(old)).toEqual({ ok: true, visitId: fresh });
    r.hunt(1);
    // Now a second reset elsewhere moved on: the old id is a race and is refused.
    const second = r.farm.reset(fresh);
    expect(second.ok).toBe(true);
    expect(r.farm.reset(old)).toEqual({ ok: false, error: 'visit-mismatch' });
    expect(r.wire.sent).toEqual([]);
  });

  it('atualiza a vista na hora (sem esperar a cadência) e falha tipada sem leitura ativa', () => {
    const r = started();
    r.hunt(2);
    const v1 = r.farm.view();
    const res = r.farm.reset(v1.current!.visitId);
    expect(res.ok).toBe(true);
    const v2 = r.farm.view();
    expect(v2).not.toBe(v1);
    expect(v2.current!.visitId).toBe((res as { visitId: string }).visitId);
    r.stop();
    expect(r.farm.reset(v2.current!.visitId)).toEqual({ ok: false, error: 'no-active-reading' });
    r.farm.setVisual(true);
    expect(r.farm.reset(v2.current!.visitId)).toEqual({ ok: false, error: 'no-active-reading' });
  });
});

describe('F6 · troca de modo, queda e pacote tardio', () => {
  it('troca de modo suspende a leitura e combate na mesma rota retoma sem abrir visita', () => {
    const r = started();
    r.hunt(2);
    const visit = r.farm.view().current!.visitId;
    r.farm.modeChanged();
    expect(r.farm.recorder.diagnostics().suspended).toBe('mode-change');
    expect(r.farm.readings().current(FX_SLUGS.a)).toBeNull();
    r.tick(5_000);
    r.wire.battle(kill());
    expect(r.farm.recorder.diagnostics().suspended).toBeNull();
    expect(r.farm.view(r.clock.now() + FARM_VIEW_MS).current!.visitId).toBe(visit);
  });

  it('cliente novo tem geração própria; pacote tardio do cliente antigo nunca entra', () => {
    const r = started();
    r.hunt(2);
    const oldWire = r.wire;
    r.stop();
    expect(r.farm.recorder.diagnostics().suspended).toBe('disconnect');
    const kills = () => r.farm.recorder.snapshot().history.segments.reduce((n, s) => n + (s.kills.value ?? 0), 0);
    const before = kills();
    // Late packet of the old socket after the tap was removed: nothing.
    oldWire.battle(kill(), kill(), kill());
    expect(kills()).toBe(before);
    // New client restarts at generation 1: lifted above the old one, arrival must be confirmed again.
    const w = r.connect();
    expect(w.gen).toBe(1);
    w.welcome(baseEstado());
    r.hunt(1);
    expect(r.farm.stats.genSeen).toBeGreaterThan(1);
    expect(kills()).toBeGreaterThan(before);
    // Within the new client, a packet from an older reopen is dropped by the normalizer.
    w.reopen();
    w.welcome(baseEstado());
    const now = kills();
    w.gen = 1;
    w.battle(kill(), kill());
    expect(kills()).toBe(now);
  });

  it('reconectar 20 vezes não acumula taps nem ouvintes', () => {
    const r = started();
    const wires = [r.wire];
    for (let i = 0; i < 20; i++) { r.stop(); wires.push(r.connect()); r.wire.welcome(baseEstado()); r.tick(1_000); }
    expect(wires.slice(0, -1).every((w) => w.taps.size === 0)).toBe(true);
    expect(r.wire.taps.size).toBe(1);
    r.farm.dispose();
    expect(r.wire.taps.size).toBe(0);
    expect(r.farm.stats.listeners).toBe(false);
  });

  it('sem eco validado do tier, o motor recebe null: tier pedido nunca vira tier aplicado', () => {
    const r = started();
    // A field named like a tier in the hunt event is not a validated echo (F2 reads no such field).
    r.wire.battle({ k: 'hunt', slug: FX_SLUGS.outland, tier: 7 });
    r.wire.campo(FX_SLUGS.a);
    expect(r.tiers.length).toBeGreaterThan(0);
    expect(r.tiers.every((t) => t === null)).toBe(true);
  });
});

describe('F6 · persistência e reinício', () => {
  it('grava agrupado (não por abate), flush no fechamento, reinício fecha a leitura antiga como interrompida', () => {
    const r = started();
    r.hunt(3); // ~18 kills in 3 min
    expect(r.saved.length).toBeLessThanOrEqual(Math.ceil(3 * MIN / FARM_PERSIST_MS) + 1);
    r.wire.battle(kill());
    r.farm.flush();
    const last = r.saved.at(-1)!;
    expect(last.segments.at(-1)!.endedAt).toBeNull();
    // Kill -9 after the flush: next boot restores and closes the open reading as interrupted.
    const boot = new FarmRig(FX_ACCOUNT_IDS[0], r.stored);
    const segs = boot.farm.recorder.snapshot().history.segments;
    expect(segs.at(-1)!.closeReason).toBe('interrupted');
    expect(segs.at(-1)!.endedAt).not.toBeNull();
    // Visual right after boot: last data marked stale, no new reading, no socket.
    boot.farm.setVisual(true);
    const v = boot.farm.view();
    expect(v.availability).toBe('unavailable');
    expect(v.stale).toBe(true);
    expect(v.capabilities.reset).toBe(false);
    expect(boot.wire.taps.size).toBe(0);
  });

  it('falha de disco não derruba a medição: segue suja e tenta de novo na cadência seguinte', () => {
    const r = started();
    r.failSave = true;
    r.hunt(2);
    expect(r.farm.stats.dirty).toBe(true);
    expect(r.farm.stats.saveFailures).toBeGreaterThan(0);
    expect(r.logs.some((l) => l.type === 'farm_persist_failed' && !JSON.stringify(l.data).includes(SECRET_TOKEN))).toBe(true);
    r.failSave = false;
    r.tick(FARM_PERSIST_MS);
    expect(r.farm.stats.dirty).toBe(false);
    expect(r.saved.length).toBe(1);
  });

  it('histórico persistido e vista não levam token, nick nem pacote', () => {
    const r = started();
    r.hunt(2);
    r.farm.flush();
    const json = JSON.stringify([r.saved, r.farm.view()]);
    expect(json).not.toContain(SECRET_TOKEN);
    expect(json).not.toContain(SECRET_NICK);
    expect(json).not.toContain('"t":"batalha"');
  });
});

describe('F6 · cadência e tamanho da vista', () => {
  it('mesmo replay: ticks de 1 s reaproveitam o objeto; reconstrução só na cadência própria', () => {
    const r = started();
    const seen = new Set<FarmView>();
    let calls = 0;
    for (let i = 0; i < 600; i++) {
      r.tick(1_000);
      if (i % 10 === 0) r.wire.battle(kill());
      seen.add(r.farm.view());
      calls++;
    }
    // "Before" = one view per push (600); "after" = one per FARM_VIEW_MS.
    expect(r.farm.rebuilds).toBeLessThanOrEqual(Math.ceil(600_000 / FARM_VIEW_MS) + 2);
    expect(seen.size).toBe(r.farm.rebuilds);
    expect(calls).toBe(600);
    const v = r.farm.view();
    expect(Buffer.byteLength(JSON.stringify(v))).toBeLessThanOrEqual(FARM_LIMITS.maxFarmViewBytes);
    // Only summaries go to the renderer, never the segment list.
    expect(Object.keys(v.history)).toEqual(['segments', 'summaries']);
  });

  it('leituras para o motor: só a rota atual, sem amostra curta e sem suspensão', () => {
    const r = started();
    r.hunt(2);
    expect(r.farm.readings().current(FX_SLUGS.a)).toBeNull(); // short sample
    r.hunt(11);
    const reading = r.farm.readings().current(FX_SLUGS.a);
    expect(reading).not.toBeNull();
    expect(reading!.shortSample).toBe(false);
    expect(r.farm.readings().current(FX_SLUGS.b)).toBeNull();
    r.stop();
    expect(r.farm.readings().current(FX_SLUGS.a)).toBeNull();
  });
});
