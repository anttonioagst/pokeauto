// F6 · AccountRuntime wiring with a fake socket (tap included). Offline: no network, no account, no command.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { StatePusher } from '../electron/state-push';
import type { AccountRecord } from '../shared/types';
import type { Dict, WsWireEntry } from '../electron/pokeidle/protocol';
import { FX_ITEM, FX_SLUGS } from './farm-f1-fixtures';
import { baseEstado, kill } from './farm-f6-harness';

type Fake = {
  emit(ev: string, ...a: unknown[]): boolean; estado: Record<string, unknown>; isOnline: boolean; sent: Dict[]; taps: Set<unknown>;
  wire(msg: Dict | null, status?: 'disconnected'): void; catalogs: Record<string, unknown>;
};
const clients: Fake[] = [];
let clockNow = 1_800_000_000_000;

vi.mock('../electron/pokeidle/ws-client', async () => {
  const { EventEmitter: EE } = await import('node:events');
  const { emptyEstado, mergeEstado } = await import('../electron/pokeidle/protocol');
  class FakeClient extends EE {
    estado = emptyEstado(); catalogs = {}; isOnline = true; sent: unknown[] = [];
    taps = new Set<(e: Readonly<WsWireEntry>) => void>();
    gen = 1; seq = 0;
    constructor() { super(); clients.push(this as never); }
    start() {}
    stop() { this.wire(null, 'disconnected'); }
    send(m: unknown) { this.sent.push(m); return true; }
    tapWire(cb: (e: Readonly<WsWireEntry>) => void) { this.taps.add(cb); return () => { this.taps.delete(cb); }; }
    /** One socket message: merged state first (like the real client), then the tap, then the app event. */
    wire(msg: Dict | null, status?: 'disconnected') {
      if (msg && (msg.t === 'welcome' || msg.t === 'estado')) this.estado = mergeEstado(this.estado, { ...(msg.estado as Dict), ...(msg.t === 'welcome' ? { cheio: true } : {}) });
      const entry = Object.freeze({ generation: this.gen, seq: ++this.seq, receivedAt: clockNow, msg, ...(msg && (msg.t === 'welcome' || msg.t === 'estado') ? { estado: this.estado } : {}), ...(status ? { status } : {}) });
      for (const cb of [...this.taps]) cb(entry as never);
      if (msg?.t === 'batalha') this.emit('batalha', msg);
    }
  }
  return { PokeIdleClient: FakeClient };
});

const { AccountRuntime } = await import('../electron/runtime');

const record = (over: Partial<AccountRecord> = {}): AccountRecord => ({
  id: 'fx-main', label: 'Fixture', mode: 'light', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: 1,
  nick: 'nick-ficticio', token: 'tok-ficticio', sessionKey: 'sk', dispositivo: 'dev', ...over,
});

function setup(over: Partial<AccountRecord> = {}) {
  const host = {
    persist: vi.fn(), createView: vi.fn(() => ({ webContents: { on: vi.fn(), loadURL: vi.fn(() => Promise.resolve()), isDestroyed: () => false, setAudioMuted: vi.fn(), setBackgroundThrottling: vi.fn(), executeJavaScript: vi.fn(() => Promise.resolve()) } })),
    attachView: vi.fn(), destroyView: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, getPerformanceConfig: () => ({ fpsLimit: 30 as const, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0 }),
    changed: vi.fn(), log: vi.fn(), now: () => clockNow,
  };
  const rt = new AccountRuntime(record(over), host as never);
  rt.start();
  const c = clients[clients.length - 1];
  return { rt, host, c, advance: (ms: number) => { clockNow += ms; } };
}

const hunt = (rt: { tick(n?: number): void }, c: Fake, advance: (ms: number) => void, minutes: number, over: Dict = {}) => {
  for (let i = 0; i < minutes * 6; i++) { advance(10_000); rt.tick(); c.wire({ t: 'batalha', ev: [kill(over)] }); }
};

/** Anything that spends, lists, subscribes or moves: must never come from the farm. */
const SPENDING = /^(shop\.buy|market\.(criar|comprar|cancelar)|boss\.|raid\.|token\.|trade\.|auto\.set|hunt\.select|outland\.tier)/;

beforeEach(() => { clients.length = 0; clockNow = 1_800_000_000_000; });

describe('F6 · runtime', () => {
  it('AccountView.farm: medida por visita, reset estreito e nenhum comando ao jogo', () => {
    const { rt, c, advance, host } = setup();
    c.wire({ t: 'welcome', estado: baseEstado({ servidorAgora: clockNow }) });
    hunt(rt, c, advance, 2);
    const v = rt.toView().farm!;
    expect(v.current?.slug).toBe(FX_SLUGS.a);
    expect(v.capabilities).toMatchObject({ reset: true, objectiveDrops: true, shinyTarget: true, prices: false });
    const sentBefore = c.sent.length;
    expect(rt.resetMeasurement('v-antigo')).toEqual({ ok: false, error: 'visit-mismatch' });
    const r = rt.resetMeasurement(v.current!.visitId);
    expect(r.ok).toBe(true);
    expect(host.changed).toHaveBeenCalled();
    expect(rt.toView().farm!.current!.visitId).toBe((r as { visitId: string }).visitId);
    expect(c.sent.length).toBe(sentBefore);
    expect(c.sent.filter((m) => SPENDING.test(String(m.t)))).toEqual([]);
    // Reset touched nothing else: Astra memory, ledger and the lock.
    expect(rt.record.huntMemory?.samples?.length ?? 0).toBe(0);
    expect(rt.ledger.data(clockNow)).toMatchObject({ sniperGold: 0, restockGold: 0, marketGold: 0, listings: 0 });
  });

  it('setAutopilot valida o patch e a troca de modo pausa a leitura', () => {
    const { rt, c, advance } = setup();
    c.wire({ t: 'welcome', estado: baseEstado() });
    hunt(rt, c, advance, 1);
    rt.setAutopilot({ mode: 'turbo', objective: 'loot', shinyTargetId: 'x' });
    expect(rt.record.autopilot).toMatchObject({ mode: 'manual', objective: 'xp' });
    rt.setAutopilot({ mode: 'meta-rush', objective: 'drops' });
    expect(rt.record.autopilot).toMatchObject({ mode: 'meta-rush', objective: 'drops' });
    expect(rt.farm.recorder.diagnostics().suspended).toBe('mode-change');
  });

  it('Visual: último retrato marcado, sem socket novo, sem injeção, sem reset', () => {
    const { rt, c, advance } = setup();
    c.wire({ t: 'welcome', estado: baseEstado() });
    hunt(rt, c, advance, 2);
    const live = rt.toView().farm!;
    rt.goVisual();
    advance(10_000);
    const v = rt.toView().farm!;
    expect(v.stale).toBe(true);
    expect(v.availability).toBe('unavailable');
    expect(v.current?.visitId).toBe(live.current!.visitId);
    expect(v.capabilities.reset).toBe(false);
    expect(clients).toHaveLength(1);
    expect(c.taps.size).toBe(0);
    expect(rt.resetMeasurement(live.current!.visitId)).toEqual({ ok: false, error: 'no-active-reading' });
  });

  it('prêmio de boss fica fora do agrupamento de drops da Central e vira observação de boss', () => {
    const { rt, c, advance } = setup();
    c.wire({ t: 'welcome', estado: baseEstado() });
    hunt(rt, c, advance, 1, { drops: [{ itemId: FX_ITEM.drop, qtd: 1 }] });
    c.wire({ t: 'batalha', ev: [{ k: 'bossMorto', drops: [{ itemId: FX_ITEM.drop, qtd: 5 }, { itemId: FX_ITEM.bossToken, qtd: 1 }] }] });
    const drops = rt.record.recentDrops ?? [];
    expect(drops.find((d) => d.itemId === FX_ITEM.drop)?.qty).toBe(6);
    expect(drops.some((d) => d.itemId === FX_ITEM.bossToken)).toBe(false);
    expect(rt.farm.recorder.snapshot().history.bossObservations).toHaveLength(1);
  });

  it('flush grava o histórico no registro; reinício restaura e fecha como interrompida', () => {
    const { rt, c, advance } = setup();
    c.wire({ t: 'welcome', estado: baseEstado() });
    hunt(rt, c, advance, 2);
    rt.flushFarm();
    const saved = structuredClone(rt.record.farmHistory!);
    expect(saved.segments.at(-1)!.endedAt).toBeNull();
    expect(JSON.stringify(saved)).not.toContain('tok-ficticio');
    const again = setup({ farmHistory: saved, mode: 'visual' });
    expect(again.rt.farm.recorder.snapshot().history.segments.at(-1)!.closeReason).toBe('interrupted');
  });

  it('mesmo replay antes/depois: o farm não dispara snapshots completos nem cresce a cada tick', () => {
    const run = (withFarm: boolean) => {
      clients.length = 0;
      clockNow = 1_800_000_000_000;
      const { rt, c, advance } = setup();
      c.wire({ t: 'welcome', estado: baseEstado() });
      const pusher = new StatePusher();
      const sink = { sent: [] as unknown[], send(_ch: string, ...a: unknown[]) { this.sent.push(a[0]); } };
      for (let i = 0; i < 300; i++) {
        advance(1_000);
        rt.tick();
        if (i % 10 === 0) c.wire({ t: 'batalha', ev: [kill()] });
        const view = rt.toView();
        if (!withFarm) delete view.farm;
        pusher.push({ accounts: [view], lives: null }, [sink]);
      }
      return { ...pusher.takeStats(), farmRebuilds: rt.farm.rebuilds, bytes: Buffer.byteLength(JSON.stringify(rt.toView().farm)) };
    };
    const before = run(false);
    const after = run(true);
    expect(before.full).toBe(1);
    expect(after.full).toBe(before.full);
    // At most one extra delta per view cadence (5 s), never one per tick.
    expect(after.deltas).toBeLessThanOrEqual(before.deltas + 300 / 5 + 1);
    if (process.env.FARM_F6_REPORT) console.log(JSON.stringify({ before, after }));
    expect(after.farmRebuilds).toBeLessThanOrEqual(300 / 5 + 2);
    // Farm adds per-cadence deltas only: bounded per push (not the full view each second).
    expect((after.bytesSent - before.bytesSent) / 300).toBeLessThan(after.bytes);
  });
});
