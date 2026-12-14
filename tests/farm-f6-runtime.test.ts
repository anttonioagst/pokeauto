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


describe('Metas de compra em Gold', () => {
  function goalAccount() {
    const acc = setup({
      autopilot: { ...structuredClone(DEFAULT_AUTOPILOT), mode: 'meta-rush', objective: 'xp' },
      economy: { enabled: true, progressBuys: true, buyBalls: false, minReserve: 1000, dailyCapPct: 40 },
    });
    acc.c.catalogs = { itensNossos: [{ id: 200, name: 'Potion', category: 'heal', npcPrice: 50, healAmount: 60 }] };
    const state = (gold: number, stock: number) => acc.c.wire({
      t: 'estado', estado: baseEstado({ gold, items: { 200: stock }, automation: { autoPotion: false, potionIds: [200] } }),
    });
    state(1_010, 100);
    return { ...acc, state, goal: { source: 'npc', kind: 'item', itemId: 200, quantity: 2, maxGold: 100, action: 'buy' } };
  }

  it('farma até caber, compra uma vez e retoma a meta anterior após confirmar o estoque', () => {
    const { rt, c, state, goal, advance } = goalAccount();
    expect(rt.setPurchaseGoal(goal)).toEqual({ ok: true });
    rt.tick();
    expect(rt.engine.decision().effectiveObjective).toBe('gold');
    expect(rt.record.autopilot.objective).toBe('xp');
    expect(rt.toView().purchaseGoal).toMatchObject({ cost: 100, missingGold: 90, minutes: null });
    advance(45_000);
    rt.tick();
    expect(c.sent.filter(m => m.t === 'shop.buy')).toHaveLength(0);
    state(5000, 100);
    advance(5_000);
    rt.tick();
    expect(c.sent.filter(m => m.t === 'shop.buy')).toEqual([{ t: 'shop.buy', kind: 'item', id: 200, qty: 2 }]);
    expect(rt.record.purchaseGoal?.state).toBe('pending');
    expect(rt.setPurchaseGoal(null).ok).toBe(false);
    state(4900, 102);
    advance(5_000);
    rt.tick();
    advance(5_000);
    rt.tick();
    expect(rt.record.purchaseGoal?.state).toBe('done');
    expect(rt.engine.decision().effectiveObjective).toBe('xp');
    expect(c.sent.filter(m => m.t === 'shop.buy')).toHaveLength(1);
  });

  it('não compra em simulação, com limite baixo, nem automaticamente no Mercado', () => {
    const { rt, c, state, goal, advance } = goalAccount();
    state(5000, 100);
    expect(rt.setPurchaseGoal({ ...goal, action: 'preview' }).ok).toBe(true);
    rt.tick();
    advance(45_000);
    rt.tick();
    expect(rt.engine.decision().effectiveObjective).toBe('xp');
    expect(rt.setPurchaseGoal({ ...goal, maxGold: 99 }).ok).toBe(true);
    advance(5_000);
    rt.tick();
    expect(rt.toView().purchaseGoal?.status).toContain('acima do limite');
    expect(rt.setPurchaseGoal({ ...goal, source: 'market' }).ok).toBe(false);
    expect(c.sent.filter(m => m.t === 'shop.buy' || m.t === 'market.comprar')).toHaveLength(0);
  });

  it('pede revisão após entrega incerta e não reenvia a compra', () => {
    const { rt, c, state, goal, advance } = goalAccount();
    state(5000, 100);
    expect(rt.setPurchaseGoal(goal).ok).toBe(true);
    rt.tick();
    advance(45_000);
    rt.tick();
    expect(rt.record.purchaseGoal?.state).toBe('pending');
    state(4950, 101);
    advance(601_000);
    rt.tick();
    expect(rt.record.purchaseGoal?.state).toBe('review');
    advance(180_000);
    rt.tick();
    expect(c.sent.filter(m => m.t === 'shop.buy')).toHaveLength(1);
  });

  it('usa o catálogo do Mercado para cotar o lote em Gold, sem enviar uma compra', () => {
    const { rt, c, advance } = setup({ market: { enabled: true } as AccountRecord['market'] });
    c.catalogs = { mercado: { catalogo: [{ id: 2102 }] }, itensNossos: [{ id: 2102, name: 'Fragmento' }] };
    c.wire({ t: 'welcome', estado: baseEstado() });
    expect(rt.setPurchaseGoal({ source: 'market', kind: 'item', itemId: 2102, quantity: 2, maxGold: 100, action: 'preview' }).ok).toBe(true);
    rt.tick();
    advance(91_000);
    rt.tick();
    expect(c.sent).toContainEqual({ t: 'market.item', itemId: 2102, moeda: 'gold' });
    const quote = { t: 'market', aba: 'item', itemId: 2102, linhas: [
      { id: 44, qtd: 1, preco: 20, vendedor: 'fixture-a' },
      { id: 45, qtd: 2, preco: 30, vendedor: 'fixture-b' },
    ] };
    c.emit('message', { ...quote, moeda: 'orb' });
    expect(rt.toView().purchaseGoal?.cost).toBeNull();
    c.emit('message', { ...quote, moeda: 'gold' });
    expect(rt.toView().purchaseGoal).toMatchObject({ cost: 50, quoteSource: 'market', status: 'Simulação.' });
    expect(c.sent.some(m => m.t === 'market.comprar' || m.t === 'shop.buy')).toBe(false);
  });

  it('expõe à simulação apenas estoque negociável livre no Modo Leve, sem enviar comandos', () => {
    const { rt, c } = setup();
    c.catalogs = {
      mercado: { catalogo: [{ id: 2102 }, { id: 2103 }], precoMinGold: 10 },
      itensNossos: [
        { id: 2102, name: 'Fragmento', category: 'loot' },
        { id: 2103, name: 'Poção', category: 'heal' },
        { id: 2104, name: 'Drop não negociável', category: 'loot' },
      ],
    };
    c.wire({ t: 'welcome', estado: baseEstado({
      gold: 10_000, items: { 2102: 5, 2103: 4, 2104: 10 }, automation: { itensPresos: { 2102: 3 } },
    }) });
    const ids = new Set([2102, 2103, 2104]);
    const sent = c.sent.length;
    expect(rt.teamMarketStock(ids)?.stock).toEqual(new Map([[2102, { quantity: 2, name: 'Fragmento' }]]));
    expect(c.sent).toHaveLength(sent);
    c.isOnline = false;
    expect(rt.teamMarketStock(ids)).toBeNull();
    expect(rt.teamPurchaseBudget()).toBeNull();
  });

});

describe('Melhorias automáticas', () => {
  function prepare(dryRun = false) {
    const acc = setup({
      autopilot: { ...structuredClone(DEFAULT_AUTOPILOT), mode: 'full', objective: 'xp' },
      economy: { enabled: true, progressBuys: true, buyBalls: false, minReserve: 1000, dailyCapPct: 40 },
      market: { enabled: true, dryRun } as AccountRecord['market'],
      sniper: { enabled: true, dryRun, minGoldReserve: 1000, dailyGoldCap: 500, intervalMin: 5, targets: [] },
    });
    const { c, rt, advance } = acc;
    c.catalogs = { mercado: { catalogo: [{ id: 70013 }, { id: 70011 }] },
      itensNossos: [{ id: 70013, name: 'Bicycle Fragment' }, { id: 70011, name: 'Key Fragment' }] };
    const state = (stock = 8, gold = 10000) => c.wire({ t: 'estado', estado: baseEstado({
      nivel: 174, gold, bicicleta: { lista: [] }, casa: { lista: [] }, items: { 70013: stock, 70011: 9 },
    }) });
    state();
    const goal = { action: 'lot', source: 'market', kind: 'item', quantity: 2, itemId: 70013, maxGold: 100 };
    const offer = (itemId: number, preco: number) => c.emit('message', { t: 'market', aba: 'item', moeda: 'gold', itemId,
      linhas: [{ id: 100, preco, vendedor: 'fixture-b', qtd: 10 }] });
    const cycle = () => { rt.tick(); advance(91_000); rt.tick(); offer(70013, 40); offer(70011, 50); advance(3000); rt.tick(); };
    const reply = (preco = 40) => c.emit('message', { t: 'market', aba: 'cotacaoLote', tipo: 'item', moeda: 'gold', itemId: 70013,
      seq: c.sent.find(x => x.t === 'market.cotarLote')?.seq, faixas: [{ qtd: 2, preco }], disponivel: 2 });
    const orders = () => c.sent.filter(x => x.t === 'market.comprarLote');
    return { ...acc, cycle, goal, state, reply, orders };
  }

  it('escolhe o lote mais barato e compra sem meta manual, mantendo vendas em simulação', () => {
    const { rt, cycle, orders, state, c } = prepare();
    rt.record.market!.dryRun = true;
    rt.record.sniper!.autoUpgrades = true;
    state(8, 110000);
    cycle();
    const ask = c.sent.find(m => m.t === 'market.cotarLote');
    expect(ask).toMatchObject({ itemId: 70011, qtd: 1 });
    const reply = { ...ask, t: 'market', aba: 'cotacaoLote', faixas: [{ qtd: 1, preco: 50 }] };
    c.emit('message', reply); c.emit('message', reply);
    expect(orders()).toMatchObject([{ itemId: 70011, qtd: 1, totalMax: 50 }]);
    expect(rt.record.purchaseGoal).toMatchObject({ state: 'pending', action: 'lot', itemId: 70011 });
    expect(rt.record.market!.dryRun).toBe(true);
    c.emit('message', { t: 'batalha', ev: [{ k: 'marketCompradoLote', qtd: 1, total: 50 }] });
    expect(rt.record.purchaseGoal?.state).toBe('done');
    expect(rt.toView().purchaseGoal?.goal?.itemId).toBe(70013);
  });
  it.each(['desligado','reserva','simulação','revogado'])('respeita a autorização do Sniper e o saldo (%s)', reason => {
    const { rt, cycle, orders, state, c } = prepare(reason === 'simulação');
    rt.record.sniper!.autoUpgrades = reason !== 'desligado';
    state(8, reason === 'reserva' ? 100010 : 120000);
    cycle();
    const ask = c.sent.find(m => m.t === 'market.cotarLote');
    if (reason === 'revogado') {
      expect(ask).toBeDefined();
      rt.record.sniper!.autoUpgrades = false;
    } else expect(ask).toBeUndefined();
    c.emit('message', { ...ask, t: 'market', aba: 'cotacaoLote', faixas: [{ qtd: 1, preco: 50 }] });
    expect(orders()).toHaveLength(0);
  });
  it('consulta o lote dentro da rodada se a oferta não respondeu e ignora outra sequência', () => {
    const { rt, c, advance, orders } = prepare(true);
    rt.tick(); advance(91_000); rt.tick(); advance(21_000); rt.tick();
    const ask = c.sent.find(m => m.t === 'market.cotarLote' && m.itemId === 70013);
    expect(ask).toBeDefined();
    const reply = { ...ask, t: 'market', aba: 'cotacaoLote', faixas: [{ qtd: 2, preco: 22 }] };
    c.emit('message', { ...reply, seq: -1 });
    expect(rt.toView().purchaseGoal?.cost).toBeNull();
    c.emit('message', reply);
    expect(rt.toView().purchaseGoal?.cost).toBe(44);
    expect(orders()).toHaveLength(0);
  });
  it('compara custos sem mudar a rota de XP nem gastar', () => {
    const { rt, cycle, orders } = prepare(true);
    cycle();
    expect(rt.toView().purchaseGoal).toMatchObject({ cost: 50, goal: { itemId: 70011, quantity: 1, action: 'preview' } });
    expect(rt.engine.decision().effectiveObjective).toBe('xp');
    expect(orders()).toHaveLength(0);
  });
  it('reserva uma vez, confirma o lote e volta ao plano anterior', () => {
    const { rt, c, advance, goal, cycle, state, reply, orders } = prepare();
    expect(rt.setPurchaseGoal(goal).ok).toBe(true);
    state(8, 1010);
    cycle();
    expect(rt.engine.decision().effectiveObjective).toBe('gold');
    state();
    advance(3000); rt.tick();
    reply(); reply();
    expect(orders()).toMatchObject([{ itemId: 70013, moeda: 'gold', qtd: 2, totalMax: 80, precoMax: 40 }]);
    expect(rt.record.purchaseGoal?.state).toBe('pending');
    expect(rt.setPurchaseGoal(null).ok).toBe(false);
    c.emit('message', { t: 'batalha', ev: [{ k: 'marketCompradoLote', qtd: 2, total: 80 }] });
    state(10); rt.tick();
    expect(rt.record.purchaseGoal?.state).toBe('done');
    expect(rt.record.spend?.sniperGold).toBe(80);
    expect(rt.engine.decision().effectiveObjective).toBe('xp');
    expect(orders()).toHaveLength(1);
  });
  it.each(['simulação','mochila','preço','pausa','teto','disco'])('bloqueia por %s', reason => {
    const { rt, goal, cycle, state, reply, orders, host } = prepare(reason === 'simulação');
    expect(rt.setPurchaseGoal(goal).ok).toBe(true);
    cycle();
    if (reason === 'mochila') state(9);
    if (reason === 'pausa') rt.setPaused(true);
    if (reason === 'teto') rt.record.sniper!.dailyGoldCap = 5;
    if (reason === 'disco') host.persist.mockImplementationOnce(() => { throw new Error('disk'); });
    reply(reason === 'preço' ? 60 : 40);
    expect(orders()).toHaveLength(0);
  });
  it('retém o teto após timeout e não repete', () => {
    const { rt, goal, cycle, reply, orders, advance } = prepare();
    rt.setPurchaseGoal(goal); cycle(); reply();
    advance(25_000); rt.tick();
    expect(rt.record.purchaseGoal?.state).toBe('review');
    expect(rt.record.spend?.sniperGold).toBe(80);
    advance(601_000); rt.tick(); reply();
    expect(orders()).toHaveLength(1);
  });
});

it('applies the RMT objective after Johto and returns control when disabled', () => {
  const { rt, c, advance } = setup({ autopilot: { ...structuredClone(DEFAULT_AUTOPILOT), mode: 'full', objective: 'xp' } });
  c.wire({ t: 'welcome', estado: baseEstado({ nivel: 199, gold: 1_000_000, outlandMax: 0 }) });
  rt.tick();
  expect(rt.engine.decision().requestedObjective).toBe('xp');
  advance(1000);
  c.wire({ t: 'estado', estado: baseEstado({ nivel: 225, gold: 1_000_000, outlandMax: 0 }) });
  rt.tick();
  expect(rt.engine.decision().requestedObjective).toBe('shiny');
  expect(rt.toView().strategicGoal?.objective).toBe('shiny');
  expect(rt.record.autopilot.objective).toBe('xp');
  rt.setAutopilot({ strategicRmt: false });
  rt.tick();
  expect(rt.engine.decision().requestedObjective).toBe('xp');
});
