import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { pokemonNota } from '../electron/automation/nota';
import { PENDING_GRADE_MS, PendingCaptureGrades, enrichCaptureEvents, mergeCapturedPokemon } from '../electron/pokeidle/capture-full';
import type { AccountRecord } from '../shared/types';

const clients: (EventEmitter & { estado: { pokemons: Record<string, unknown> } })[] = [];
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

const IVS = { hp: 32, atk: 32, def: 32, spAtk: 32, spDef: 32, speed: 32 };
const FULL = { id: 77, nome: 'Dratini', speciesId: 147, level: 5, quality: 1.8, potencia: 5, shiny: true, ivs: IVS };
const GRADE = pokemonNota(FULL, null)!;
const BARE = { id: 77, nome: 'Dratini', speciesId: 147, level: 5, quality: 1.8, potencia: 5, shiny: false };

function setup() {
  let t = 1_800_000_000_000;
  const record: AccountRecord = {
    id: 'a1', label: 'Ash', mode: 'light', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: 1,
    nick: 'ash', token: 'tok', sessionKey: 'sk', dispositivo: 'dev',
  };
  const host = {
    persist: vi.fn(), persistNow: vi.fn(), createView: vi.fn(), attachView: vi.fn(), destroyView: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, getPerformanceConfig: () => ({ fpsLimit: 30 as const, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0 }),
    getMinGradeAlert: () => Math.max(0, GRADE - 0.5),
    changed: vi.fn(), log: vi.fn(), now: () => t,
  };
  const rt = new AccountRuntime(record, host);
  rt.start();
  const c = clients[clients.length - 1];
  const highGrade = () => host.alert.mock.calls.filter((x) => x[0] === 'high_grade');
  return { rt, host, c, highGrade, advance: (ms: number) => { t += ms; } };
}

beforeEach(() => { clients.length = 0; });

describe('capturado sem IVs: completa com estado.pokemons', () => {
  it('mergeCapturedPokemon: o evento vale; IVs e nota que faltam vêm do estado', () => {
    expect(mergeCapturedPokemon({ id: 1, level: 9 }, { id: 1, level: 5, ivs: IVS, nota: 6.5 })).toMatchObject({ level: 9, ivs: IVS, nota: 6.5 });
    expect(mergeCapturedPokemon({ id: 1, ivs: { hp: 1 }, nota: 2 }, { id: 1, ivs: IVS, nota: 6.5 })).toMatchObject({ ivs: { hp: 1 }, nota: 2 });
    expect(mergeCapturedPokemon({ id: 1 }, undefined)).toEqual({ id: 1 });
  });

  it('enrichCaptureEvents não mexe no msg original nem em outros eventos', () => {
    const msg = { ev: [{ k: 'morte', quem: 'selvagem' }, { k: 'capturado', pokemon: { id: 77 } }] };
    const out = enrichCaptureEvents(msg, { 77: { id: 77, ivs: IVS } });
    expect((out.ev as { pokemon?: { ivs?: unknown } }[])[1].pokemon?.ivs).toEqual(IVS);
    expect(msg.ev[1]).toEqual({ k: 'capturado', pokemon: { id: 77 } });
    expect(enrichCaptureEvents(msg, {})).toBe(msg);
  });

  it('PendingCaptureGrades: resolve quando o estado traz IVs; vence em 10 min', () => {
    const p = new PendingCaptureGrades();
    p.track({ ev: [{ k: 'capturado', pokemon: BARE }] }, 0);
    expect(p.size).toBe(1);
    expect(p.resolve({}, 1_000, 0)).toEqual([]);
    expect(p.resolve({ 77: FULL }, 2_000, 0)).toEqual([{ pokemonId: 77, name: 'Dratini', grade: pokemonNota({ ...FULL, shiny: false }, null), alert: true }]);
    expect(p.size).toBe(0);
    p.track({ ev: [{ k: 'capturado', pokemon: BARE }] }, 0);
    expect(p.resolve({}, PENDING_GRADE_MS + 1)).toEqual([]);
    expect(p.size).toBe(0);
  });

  it('runtime: pokémon completo já no estado → nota oficial e alerta na hora', () => {
    const { rt, c, highGrade } = setup();
    c.estado.pokemons = { 77: FULL };
    c.emit('batalha', { ev: [{ k: 'capturado', pokemon: { ...BARE, shiny: true } }] });
    expect(highGrade()).toHaveLength(1);
    expect(highGrade()[0][2]).toBe(`Dratini · nota ${GRADE}/10`);
    expect(rt.toView().recentCaptures?.[0]).toMatchObject({ grade: Math.round(GRADE * 100) / 100 });
  });

  it('runtime: pokémon chega no estado depois do evento → alerta uma vez quando chegar', () => {
    const { c, highGrade } = setup();
    c.emit('batalha', { ev: [{ k: 'capturado', pokemon: { ...BARE, shiny: true } }] });
    expect(highGrade()).toHaveLength(0);
    c.estado.pokemons = { 77: FULL };
    c.emit('estado', c.estado);
    expect(highGrade()).toHaveLength(1);
    c.emit('estado', c.estado);
    expect(highGrade()).toHaveLength(1);
  });

  it('runtime: evento já com nota não fica pendente nem alerta duas vezes', () => {
    const { c, highGrade } = setup();
    c.emit('batalha', { ev: [{ k: 'capturado', pokemon: { ...BARE, nota: 9.5 } }] });
    c.estado.pokemons = { 77: FULL };
    c.emit('estado', c.estado);
    expect(highGrade()).toHaveLength(1);
  });
});
