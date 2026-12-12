import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { Store } from '../electron/store';
import type { AccountRecord } from '../shared/types';

const clients: { emit(ev: string, ...a: unknown[]): boolean; estado: Record<string, unknown>; isOnline: boolean; sent: unknown[] }[] = [];
vi.mock('../electron/pokeidle/ws-client', async () => {
  const { EventEmitter: EE } = await import('node:events');
  const { emptyEstado } = await import('../electron/pokeidle/protocol');
  class FakeClient extends EE {
    estado = emptyEstado(); catalogs = {}; isOnline = true; sent: unknown[] = [];
    constructor() { super(); clients.push(this as never); }
    start() {}
    stop() {}
    send(m: unknown) { this.sent.push(m); return true; }
  }
  return { PokeIdleClient: FakeClient };
});

const { AccountRuntime } = await import('../electron/runtime');

const record = (over: Partial<AccountRecord> = {}): AccountRecord => ({
  id: 'a1', label: 'Ash', mode: 'light', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: 1,
  nick: 'ash', token: 'tok', sessionKey: 'sk', dispositivo: 'dev', ...over,
});

function setup(over: Partial<AccountRecord> = {}) {
  let t = 1_800_000_000_000;
  const host = {
    persist: vi.fn(), createView: vi.fn(), attachView: vi.fn(), destroyView: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, getPerformanceConfig: () => ({ fpsLimit: 30 as const, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0 }),
    changed: vi.fn(), log: vi.fn(), now: () => t,
  };
  const rt = new AccountRuntime(record(over), host);
  rt.start();
  const c = clients[clients.length - 1];
  return { rt, host, c, advance: (ms: number) => { t += ms; }, now: () => t };
}

const capture = (id: number, extra: Record<string, unknown> = {}) => ({ ev: [{ k: 'capturado', pokemon: { id, nome: 'Pidgey', speciesId: 16, level: 12, shiny: false, quality: 1.2, potencia: 2, ...extra } }] });

beforeEach(() => { clients.length = 0; });

describe('central no runtime', () => {
  it('captura e drop da batalha entram nas listas da conta e no snapshot', () => {
    const { rt, c } = setup();
    c.emit('batalha', capture(1, { nota: 3.8 }));
    c.emit('batalha', { ev: [{ k: 'morte', quem: 'selvagem', drops: [{ itemId: 12, nome: 'Fire Stone', qtd: 1 }] }] });
    c.emit('batalha', { ev: [{ k: 'morte', quem: 'selvagem', drops: [{ itemId: 12, nome: 'Fire Stone', qtd: 2 }] }] });
    expect(rt.record.recentCaptures).toHaveLength(1);
    expect(rt.record.recentDrops).toEqual([expect.objectContaining({ itemId: 12, qty: 3 })]);
    const v = rt.toView();
    expect(v.recentCaptures?.[0]).toMatchObject({ name: 'Pidgey', grade: 3.8, gradeSource: 'server', gradeLabel: 'bom', gradeBand: 'Razoável' });
    expect(v.recentDrops?.[0]).toMatchObject({ name: 'Fire Stone', qty: 3 });
  });

  it('grava no disco com atraso (no máximo a cada 30 s) e ao desconectar', () => {
    const { rt, host, c, advance } = setup();
    const calls = () => host.persist.mock.calls.length;
    c.emit('batalha', capture(2));
    let before = calls();
    rt.tick();
    expect(calls()).toBe(before + 1); // primeira gravação sai logo
    c.emit('batalha', capture(3));
    advance(5_000);
    before = calls();
    rt.tick();
    expect(calls()).toBe(before); // segura até 30 s
    advance(30_000);
    rt.tick();
    expect(calls()).toBe(before + 1);
    c.emit('batalha', capture(4));
    before = calls();
    rt.stopClient();
    expect(calls()).toBe(before + 1); // desconectar grava o que faltava
    expect(rt.record.recentCaptures?.map((x) => x.pokemonId)).toEqual([4, 3, 2]);
  });

  it('carteira e ficha ao vivo; offline mostra o último valor salvo', () => {
    const { rt, c } = setup();
    Object.assign(c.estado, { gold: 5000, orbs: 1500, diamonds: 2, nick: 'Ash', level: 30, loja: {}, pokedex: { 16: { k: 3, c: 1 } } });
    const live = rt.toView();
    expect(live.wallet).toMatchObject({ gold: 5000, gems: 1500, diamonds: 2, live: true });
    expect(live.trainerCard).toMatchObject({ name: 'Ash', level: 30, region: 'Kanto', pokedex: { caught: 1 } });
    rt.tick();
    expect(rt.record.lastWallet).toMatchObject({ gold: 5000, live: false });
    rt.stopClient();
    const off = rt.toView();
    expect(off.wallet).toMatchObject({ gold: 5000, live: false });
    expect(off.trainerCard).toMatchObject({ name: 'Ash', live: false });
  });

  it('pede o preço de uma captura que pode ir ao Mercado (uma consulta, pelo porteiro)', () => {
    const { rt, c } = setup();
    c.emit('batalha', capture(5, { level: 60, nota: 4.5 }));
    rt.tick();
    const asked = c.sent.filter((m) => (m as { t: string }).t === 'market.historicoGlobal');
    expect(asked).toEqual([expect.objectContaining({ tipo: 'pokemon', moeda: 'gold', busca: 'Pidgey' })]);
    rt.tick();
    expect(c.sent.filter((m) => (m as { t: string }).t === 'market.historicoGlobal')).toHaveLength(1);
  });

  it('expõe o início da amostra de gold/h para a UI dizer "medindo"', () => {
    const { rt } = setup();
    const v = rt.toView();
    expect(v.goldSampleMinMs).toBe(10 * 60_000);
    expect(v).toHaveProperty('goldSampleSince');
  });

  it('o que foi salvo volta do disco', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-central-'));
    const codec = { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.replace(/^enc:/, '') };
    const s = new Store(dir, codec);
    const acc = record({
      recentCaptures: [{ ts: 1, pokemonId: 9, speciesId: 16, name: 'Pidgey', level: 3, shiny: false, serverGrade: 2 }],
      recentDrops: [{ ts: 2, itemId: 12, name: 'Fire Stone', qty: 4 }],
      lastWallet: { gold: 10, gems: 1, at: 3, live: false },
    });
    s.saveAccounts([acc]);
    const [back] = new Store(dir, codec).loadAccounts();
    expect(back).toMatchObject({ recentCaptures: acc.recentCaptures, recentDrops: acc.recentDrops, lastWallet: acc.lastWallet });
  });
});
