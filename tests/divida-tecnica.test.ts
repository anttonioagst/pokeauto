import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetUsage, pruneAssetCache } from '../electron/asset-cache';
import { WIPE_DEDUP_MS, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { ConsumptionMeter, METER_MIN_MS, METER_RESUME_MS } from '../electron/automation/economy';
import { firstOf, withTimeout } from '../electron/lives/timeout';
import { DebouncedWriter } from '../electron/persist-queue';
import { STATE_TICK, STATE_UPDATE, StatePusher } from '../electron/state-push';
import type { AccountRecord } from '../shared/types';

// ---------------------------------------------------------------- runtime com cliente falso (itens 2, 5 e 6)
const clients: (EventEmitter & { estado: Record<string, unknown>; isOnline: boolean })[] = [];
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

function setupRuntime() {
  let t = 1_800_000_000_000;
  const host = {
    persist: vi.fn(), persistNow: vi.fn(), createView: vi.fn(), attachView: vi.fn(), destroyView: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0, getPerformanceConfig: () => ({ fpsLimit: 30 as const, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0 }),
    changed: vi.fn(), log: vi.fn(), now: () => t,
  };
  const rt = new AccountRuntime(record(), host);
  rt.start();
  return { rt, host, client: () => clients[clients.length - 1], advance: (ms: number) => { t += ms; } };
}

beforeEach(() => { clients.length = 0; });

// ---------------------------------------------------------------- 1. snapshot só quando muda
describe('StatePusher: snapshot só quando muda', () => {
  const sink = () => ({ send: vi.fn() });

  it('manda o snapshot na primeira vez e tick sem carga enquanto nada muda', () => {
    const p = new StatePusher();
    const a = sink(); const b = sink();
    expect(p.push({ accounts: [{ id: 'x', gold: 1 }] }, [a, b])).toBe('full');
    expect(a.send).toHaveBeenLastCalledWith(STATE_UPDATE, { accounts: [{ id: 'x', gold: 1 }] });
    expect(p.push({ accounts: [{ id: 'x', gold: 1 }] }, [a, b])).toBe('tick');
    expect(a.send).toHaveBeenLastCalledWith(STATE_TICK);
    expect(b.send).toHaveBeenLastCalledWith(STATE_TICK);
    expect(p.push({ accounts: [{ id: 'x', gold: 2 }] }, [a])).toBe('full');
  });

  it('janela nova/recarregada (invalidate) recebe o snapshot inteiro mesmo sem mudança', () => {
    const p = new StatePusher();
    const a = sink();
    p.push({ v: 1 }, [a]);
    p.invalidate();
    expect(p.push({ v: 1 }, [a])).toBe('full');
  });

  it('mede bytes enviados e economizados; 60 s parados custam 1 envio em vez de 60', () => {
    const p = new StatePusher();
    const snap = { accounts: Array.from({ length: 4 }, (_, i) => ({ id: `a${i}`, bag: Array.from({ length: 200 }, (_, j) => ({ id: j, qty: j })) })) };
    const size = JSON.stringify(snap).length;
    for (let s = 0; s < 60; s++) p.push(structuredClone(snap), [sink()]);
    const st = p.takeStats();
    expect(st).toMatchObject({ full: 1, ticks: 59, bytesSent: size, bytesSaved: 59 * size });
    expect(p.takeStats()).toMatchObject({ full: 0, ticks: 0, bytesSent: 0, bytesSaved: 0 });
  });
});

// ---------------------------------------------------------------- 2. accounts.json agrupado
describe('DebouncedWriter: accounts.json agrupado', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('vários pedidos na janela viram uma gravação', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const w = new DebouncedWriter(write, 1_500);
    for (let i = 0; i < 10; i++) w.schedule();
    expect(write).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_500);
    expect(write).toHaveBeenCalledTimes(1);
    expect(w.pending).toBe(false);
  });

  it('um minuto de amostras (3 pedidos/s) grava no máximo 40 vezes em vez de 180', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const w = new DebouncedWriter(write, 1_500);
    for (let ms = 0; ms < 60_000; ms += 1_000) { w.schedule(); w.schedule(); w.schedule(); vi.advanceTimersByTime(1_000); }
    w.flush();
    expect(w.stats.requests).toBe(180);
    expect(w.stats.writes).toBeLessThanOrEqual(40);
  });

  it('now() grava na hora e cancela o pendente; flush só grava se houver pendência', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const w = new DebouncedWriter(write, 1_500);
    w.flush();
    expect(write).not.toHaveBeenCalled();
    w.schedule();
    w.now();
    expect(write).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(write).toHaveBeenCalledTimes(1);
    w.schedule();
    w.flush();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('token renovado grava na hora (persistNow), sem esperar a janela', () => {
    const { host, client } = setupRuntime();
    client().emit('token', 'novo');
    expect(host.persistNow).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------- 3. lives/manager: timer e ouvintes
describe('lives: withTimeout e firstOf', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('withTimeout cancela o timer quando a promessa termina', async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve(7), 20_000)).resolves.toBe(7);
    await expect(withTimeout(Promise.reject(new Error('x')), 20_000)).rejects.toThrow('x');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('withTimeout rejeita com tempo esgotado', async () => {
    vi.useFakeTimers();
    const p = withTimeout(new Promise(() => undefined), 20_000);
    vi.advanceTimersByTime(20_000);
    await expect(p).rejects.toThrow('tempo esgotado');
  });

  it('firstOf não deixa ouvinte sobrando a cada recarga', async () => {
    const wc = new EventEmitter();
    for (let i = 0; i < 5; i++) {
      const p = firstOf(wc as never, ['did-finish-load', 'did-fail-load']);
      wc.emit(i % 2 ? 'did-fail-load' : 'did-finish-load');
      await p;
    }
    expect(wc.listenerCount('did-finish-load')).toBe(0);
    expect(wc.listenerCount('did-fail-load')).toBe(0);
  });
});

// ---------------------------------------------------------------- 4. asset-cache com limite LRU
describe('pruneAssetCache: limite + LRU', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-assets-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const key = (i: number) => i.toString(16).padStart(40, '0');
  const put = (i: number, bytes: number, mtime: number) => {
    const bin = path.join(dir, `${key(i)}.bin`);
    fs.writeFileSync(bin, Buffer.alloc(bytes));
    fs.writeFileSync(path.join(dir, `${key(i)}.json`), '{}');
    fs.utimesSync(bin, mtime / 1000, mtime / 1000);
  };

  it('abaixo do teto não apaga nada', () => {
    for (let i = 0; i < 3; i++) put(i, 100, 1_000_000 + i);
    expect(pruneAssetCache(dir, null, { maxBytes: 10_000, maxEntries: 10 })).toMatchObject({ entries: 3, removed: 0 });
  });

  it('acima do teto apaga as menos usadas até 80% (bin + json juntos)', () => {
    const base = Date.now() - 86_400_000;
    for (let i = 0; i < 10; i++) put(i, 1_000, base + i * 1_000);
    const r = pruneAssetCache(dir, null, { maxBytes: 8_000, maxEntries: 100 });
    expect(r.removed).toBeGreaterThan(0);
    expect(r.bytes).toBeLessThanOrEqual(6_400);
    expect(fs.existsSync(path.join(dir, `${key(0)}.bin`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `${key(0)}.json`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `${key(9)}.bin`))).toBe(true);
  });

  it('uso nesta sessão protege a entrada antiga; teto de quantidade também vale', () => {
    const base = Date.now() - 86_400_000;
    for (let i = 0; i < 10; i++) put(i, 10, base + i * 1_000);
    const usage = new AssetUsage(() => Date.now());
    expect(usage.touch(key(0))).toBe(true);
    expect(usage.touch(key(0))).toBe(false);
    const r = pruneAssetCache(dir, usage, { maxBytes: 1e9, maxEntries: 5 });
    expect(r.entries).toBe(4);
    expect(fs.existsSync(path.join(dir, `${key(0)}.bin`))).toBe(true);
    expect(fs.existsSync(path.join(dir, `${key(1)}.bin`))).toBe(false);
  });

  it('apaga .tmp velhos e ignora arquivos estranhos', () => {
    const tmp = path.join(dir, `${key(1)}.bin.tmp`);
    fs.writeFileSync(tmp, 'x');
    const old = (Date.now() - 3_600_000) / 1000;
    fs.utimesSync(tmp, old, old);
    fs.writeFileSync(path.join(dir, 'outro.txt'), 'x');
    pruneAssetCache(dir, null);
    expect(fs.existsSync(tmp)).toBe(false);
    expect(fs.existsSync(path.join(dir, 'outro.txt'))).toBe(true);
  });
});

// ---------------------------------------------------------------- 5. wipe duplicado na Progressão
describe('runtime: nocaute conta uma vez na Progressão', () => {
  it('morte com wipe + evento wipe no mesmo nocaute chamam progression.onWipe uma vez; outro nocaute depois conta', () => {
    const { rt, client, advance } = setupRuntime();
    const spy = vi.spyOn(rt.progression, 'onWipe');
    client().emit('campo', 'rota-1');
    client().emit('batalha', { ev: [{ k: 'morte', quem: 'jogador', wipe: true }] });
    advance(2_000);
    client().emit('batalha', { ev: [{ k: 'wipe' }] });
    expect(spy).toHaveBeenCalledTimes(1);
    advance(WIPE_DEDUP_MS);
    client().emit('batalha', { ev: [{ k: 'wipe' }] });
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------- 6. gold/h sobrevive a reconexão curta
describe('gold/h: reconexão curta na mesma hunt mantém a amostra', () => {
  const kill = (gold: number) => ({ ev: [{ k: 'morte', quem: 'selvagem', ouro: gold }] });

  it('ConsumptionMeter: mesma hunt em < 5 min continua; tempo fora não conta', () => {
    const m = new ConsumptionMeter();
    const t0 = 1_000_000;
    m.ingestBattle(kill(100), t0);
    m.ingestBattle(kill(100), t0 + METER_MIN_MS);
    m.hold(t0 + METER_MIN_MS, 'rota-1');
    m.resume(t0 + METER_MIN_MS + 60_000, 'rota-1');
    expect(m.sampleSince).toBe(t0 + 60_000);
    expect(m.goldPerHour(t0 + METER_MIN_MS + 60_000)).toBeCloseTo(200 / (METER_MIN_MS / 3_600_000));
  });

  it('ConsumptionMeter: outra hunt, volta demorada ou sem hunt zeram', () => {
    const t0 = 1_000_000;
    const other = new ConsumptionMeter();
    other.ingestBattle(kill(100), t0);
    other.hold(t0 + 1_000, 'rota-1');
    other.resume(t0 + 2_000, 'rota-2');
    expect(other.sampleSince).toBeNull();

    const late = new ConsumptionMeter();
    late.ingestBattle(kill(100), t0);
    late.hold(t0 + 1_000, 'rota-1');
    late.resume(t0 + 1_000 + METER_RESUME_MS, 'rota-1');
    expect(late.sampleSince).toBeNull();

    const expired = new ConsumptionMeter();
    expired.ingestBattle(kill(100), t0);
    expired.hold(t0 + 1_000, 'rota-1');
    expired.start(t0 + 1_000 + METER_RESUME_MS); // nunca soube a hunt nova e passou do prazo
    expect(expired.sampleSince).toBe(t0 + 1_000 + METER_RESUME_MS);
    expect(expired.goldPerHour(t0 + 1_000 + METER_RESUME_MS + METER_MIN_MS)).toBe(0);

    const noHunt = new ConsumptionMeter();
    noHunt.ingestBattle(kill(100), t0);
    noHunt.hold(t0 + 1_000, null);
    expect(noHunt.sampleSince).toBeNull();
  });

  it('runtime: reconectar em 1 min na mesma hunt não zera a amostra; noutra hunt zera', () => {
    const { rt, client, advance } = setupRuntime();
    client().emit('campo', 'rota-1');
    client().emit('batalha', kill(500));
    const since = rt.economy.goldSampleSince();
    expect(since).not.toBeNull();
    advance(60_000);
    rt.reconnect();
    advance(30_000);
    client().emit('campo', 'rota-1');
    expect(rt.economy.goldSampleSince()).toBe(since! + 30_000);

    rt.reconnect();
    client().emit('campo', 'rota-9');
    expect(rt.economy.goldSampleSince()).toBeNull();
  });
});
