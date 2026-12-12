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

function setup() {
  const record: AccountRecord = {
    id: 'a', label: 'A', active: true, mode: 'light', createdAt: 1,
    nick: 'a', token: 'fake', dispositivo: 'fake', autopilot: structuredClone(DEFAULT_AUTOPILOT),
  };
  const host = { now: () => 1_800_000_000_000, persist: vi.fn(), persistNow: vi.fn(), changed: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, log: vi.fn() };
  const rt = new AccountRuntime(record, host as never);
  rt.start();
  return { rt };
}

it('feeds battle messages to the engine so consumable cost comes from use events', () => {
  const { rt } = setup();
  const spy = vi.spyOn(rt.engine, 'onBattle');
  const msg = { ev: [{ k: 'bola', ballId: 1 }, { k: 'cura', itemId: 2 }] };
  rt.client!.emit('batalha', msg);
  expect(spy).toHaveBeenCalledWith(msg);
});
