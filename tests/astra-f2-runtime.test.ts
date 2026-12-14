import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { AccountRuntime } from '../electron/runtime';
import type { AccountRecord } from '../shared/types';

vi.mock('../electron/pokeidle/ws-client', async () => {
  const { EventEmitter } = await import('node:events');
  const { emptyEstado } = await import('../electron/pokeidle/protocol');
  return { PokeIdleClient: class extends EventEmitter {
    estado = emptyEstado();
    catalogs = {};
    isOnline = true;
    start() {}
    stop() {}
    send = vi.fn(() => true);
  }};
});

function setup(saved?: AccountRecord) {
  const record: AccountRecord = saved ?? {
    id: 'a', label: 'A', active: true, mode: 'light', createdAt: 1,
    nick: 'a', token: 'fake', dispositivo: 'fake', autopilot: structuredClone(DEFAULT_AUTOPILOT),
  };
  let now = 1_800_000_000_000;
  const host = { now: () => now, persist: vi.fn(), persistNow: vi.fn(), changed: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, log: vi.fn() };
  const rt = new AccountRuntime(record, host as never);
  rt.start();
  return { rt, host, advance(ms: number) { now += ms; rt.tick(now); } };
}

it('keeps session takeover separate from 2FA through boot and explicit reconnect', () => {
  const { rt, host } = setup();
  rt.gate.halt('2FA');
  rt.autoLight = true;
  rt.client!.emit('terminal', { reason: 'sessao_tomada', code: 4001 });
  expect(host.persistNow).toHaveBeenCalled();
  const reboot = setup(structuredClone(rt.record)).rt;
  reboot.setOnScreen(true);
  expect(reboot.client).toBeNull();
  expect(reboot.status).toBe('terminal');
  reboot.reconnect();
  reboot.client!.emit('welcome');
  expect(reboot.gate.halted).toBe('2FA');
  expect(reboot.record.connectionBlock).toBeNull();
});

it('migrates legacy halts and does not reconnect on resume', () => {
  const record = setup().rt.record;
  record.safety = { paused: false, haltReason: 'sessão encerrada pelo jogo (sessao_tomada)', haltedAt: 1 };
  const { rt } = setup(record);
  rt.gate.resume();
  rt.start();
  expect(rt.client).toBeNull();
});

it.each(['pause', 'expire', 'dispatch'])('rechecks a throttled market read before %s', (action) => {
  const { rt, advance } = setup();
  rt.record.market = { ...rt.record.market!, enabled: true, dryRun: true, autoSellDrops: true, saleReserves: { 10: 0 } };
  const c = rt.client!;
  Object.assign(c.estado, { items: { 10: 2 }, gold: 100000 });
  Object.assign(c.catalogs, { itensNossos: [{ id: 10, name: 'Stone', category: 'stone', npcPrice: 500 }],
    mercado: { catalogo: [{ id: 10 }] } });
  const send = vi.mocked(c.send);
  send.mockImplementation(m => m.t !== 'market.historicoGlobal');
  advance(1);
  advance(91_000);
  expect(send.mock.calls.some(([m]) => m.t === 'market.historicoGlobal')).toBe(true);
  send.mockClear().mockReturnValue(true);
  if (action === 'pause') { rt.setPaused(true); rt.setPaused(false); }
  advance(action === 'expire' ? 13_000 : 1000);
  expect(send.mock.calls.some(([m]) => m.t === 'market.historicoGlobal')).toBe(action === 'dispatch');
});

it('reserves hunt selection for the pending manual request even while locked', () => {
  const { rt } = setup();
  rt.trocaHuntLivreEm = 1_800_000_005_000;
  expect(rt.selectHunt('manual').pending).toBe(true);
  expect(rt.gate.send({ t: 'hunt.select', slug: 'auto' }, 'engine').ok).toBe(false);
  expect(rt.client!.send).not.toHaveBeenCalled();
});

it('routes out-of-order rejections once by sequence and never guesses between actions', () => {
  const { rt } = setup();
  // Routing only: the refusal burst below would (correctly) trip the gate backoff, covered separately.
  vi.spyOn(rt.gate, 'noteError').mockReturnValue(false);
  const reject = vi.spyOn(rt.sniper, 'onError').mockReturnValue(true);
  const buy = vi.spyOn(rt.economy, 'onError').mockReturnValue(true);
  const other = vi.spyOn(rt.routines, 'onError');
  expect(rt.gate.send({ t: 'market.cotarLote', seq: 21 }, 'sniper').ok).toBe(true);
  expect(rt.gate.send({ t: 'shop.buy' }, 'economy').ok).toBe(true);
  expect(rt.gate.send({ t: 'shop.buy' }, 'progression').ok).toBe(false);
  for (const seq of [99, undefined, 21, 21]) rt.client!.emit('erro', { chave: 'erro', params: {}, msg: '', seq });
  expect(reject).toHaveBeenCalledTimes(1);
  expect(other).not.toHaveBeenCalled();
  expect(buy).not.toHaveBeenCalled();
  rt.client!.emit('erro', { chave: 'shop.invalid', params: {}, msg: '', action: 'shop.buy' });
  expect(buy).toHaveBeenCalledTimes(1);
  expect(rt.gate.send({ t: 'shop.buy' }, 'economy').ok).toBe(false);
  rt.client!.emit('estado', rt.estado);
  expect(rt.gate.send({ t: 'shop.buy' }, 'economy').ok).toBe(true);
});

it('rebases three VIP intents after the echo and preserves manual changes', () => {
  const { rt, advance } = setup();
  const c = rt.client!;
  const base = { autoPotion: false, autoBallAteCapturar: false, ballIds: [1], potionIds: [2], hpLimiar: 40 };
  c.estado.automation = base;
  const first = { t: 'auto.set', ...base, autoBallAteCapturar: true, ballIds: [3] };
  rt.gate.send(first, 'progression');
  rt.gate.send({ t: 'auto.set', ...base, autoPotion: true }, 'routines');
  rt.gate.send({ t: 'auto.set', ...base, potionIds: [4, 2] }, 'economy');
  advance(1000);
  expect(c.send).toHaveBeenCalledTimes(1);
  c.estado.automation = { ...first, hpLimiar: 75 };
  c.emit('estado', c.estado);
  advance(1000);
  const combined = { ...first, autoPotion: true, potionIds: [4, 2], hpLimiar: 75 };
  expect(c.send).toHaveBeenLastCalledWith(combined, true);
  c.estado.automation = combined;
  c.emit('estado', c.estado);
  advance(1000);
  expect(c.send).toHaveBeenCalledTimes(2);
});

it('releases an unechoed VIP packet and drops deferred intents on pause or refusal', () => {
  const { rt, advance } = setup();
  const c = rt.client!;
  const base = { autoPotion: false, autoRevive: false, ballIds: [1], potionIds: [2], hpLimiar: 40 };
  c.estado.automation = base;
  expect(rt.gate.send({ t: 'auto.set', ...base, autoPotion: true }, 'routines').ok).toBe(true);
  expect(rt.gate.send({ t: 'auto.set', ...base, ballIds: [3] }, 'progression').ok).toBe(false);
  rt.setPaused(true);
  rt.setPaused(false);
  advance(13_000);
  c.emit('estado', c.estado);
  // No echo (account without VIP): the slot is released, and the paused intent never leaves.
  expect(c.send).toHaveBeenCalledTimes(1);
  expect(rt.gate.send({ t: 'auto.set', ...base, autoRevive: true }, 'routines').ok).toBe(true);
  expect(rt.gate.send({ t: 'auto.set', ...base, potionIds: [5] }, 'economy').ok).toBe(false);
  c.emit('erro', { chave: 'auto.semVip', params: {}, msg: '', action: 'auto.set' });
  c.emit('estado', c.estado);
  advance(1000);
  expect(c.send).toHaveBeenCalledTimes(2);
});

it('keeps a visual account blocked after takeover until the user reconnects', () => {
  const base = setup().rt.record;
  const record = { ...structuredClone(base), mode: 'visual' as const, connectionBlock: 'session_taken' as const };
  const createView = vi.fn(() => ({ webContents: Object.assign(new EventEmitter(), {
    isDestroyed: () => false, loadURL: vi.fn(async () => undefined), setAudioMuted: vi.fn(), setBackgroundThrottling: vi.fn(),
    setFrameRate: vi.fn(), mainFrame: null }) }));
  const host = { now: () => 1_800_000_000_000, persist: vi.fn(), persistNow: vi.fn(), changed: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, log: vi.fn(), createView, attachView: vi.fn(), destroyView: vi.fn(),
    getPerformanceConfig: () => ({ ultraGameMode: false, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0 }) };
  const rt = new AccountRuntime(record, host as never);
  rt.start();
  rt.setOnScreen(true);
  expect(createView).not.toHaveBeenCalled();
  expect(rt.status).toBe('terminal');
  rt.reconnect();
  expect(createView).toHaveBeenCalledTimes(1);
  expect(rt.record.connectionBlock).toBeNull();
});

it('still backs off on refusals it cannot attribute to a single command', () => {
  const { rt } = setup();
  const note = vi.spyOn(rt.gate, 'noteError');
  expect(rt.gate.send({ t: 'shop.buy' }, 'economy').ok).toBe(true);
  rt.client!.emit('erro', { chave: 'misc.algo', params: {}, msg: '' });
  expect(note).toHaveBeenCalledTimes(1);
});
