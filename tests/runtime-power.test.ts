import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import type { AccountRecord, AppConfig } from '../shared/types';

const clients: { started: number; stopped: number }[] = [];
vi.mock('../electron/pokeidle/ws-client', async () => {
  const { EventEmitter: EE } = await import('node:events');
  const { emptyEstado } = await import('../electron/pokeidle/protocol');
  class FakeClient extends EE {
    estado = emptyEstado(); catalogs = {}; isOnline = false;
    meta = { started: 0, stopped: 0 };
    constructor() { super(); clients.push(this.meta); }
    start() { this.meta.started++; }
    stop() { this.meta.stopped++; }
    send() { return false; }
  }
  return { PokeIdleClient: FakeClient };
});

const { AccountRuntime } = await import('../electron/runtime');
type Perf = AppConfig['performance'];

function fakeView(loggedIn: () => boolean) {
  const wc = Object.assign(new EventEmitter(), {
    loadURL: vi.fn(async () => undefined),
    reload: vi.fn(),
    isDestroyed: vi.fn(() => false),
    setBackgroundThrottling: vi.fn(),
    setFrameRate: vi.fn(),
    executeJavaScript: vi.fn(async (js: string) => {
      if (!js.includes('id-dispositivo')) return false;
      return loggedIn() ? { dispositivo: 'dev-1', found: { sessionKey: 'sk', nick: 'ash', token: 'tok' } } : { dispositivo: null, found: null };
    }),
  });
  return { webContents: wc, setVisible: vi.fn() };
}

function setup(perf: Partial<Perf> = {}, loggedIn = true) {
  let now = 1_000_000;
  let login = loggedIn;
  const cfg: Perf = { fpsLimit: 30, ecoAfterMin: 2, lightAfterMin: 5, autoReloadMin: 0, ...perf };
  const views: ReturnType<typeof fakeView>[] = [];
  const destroyed: unknown[] = [];
  const host = {
    persist: vi.fn(),
    createView: vi.fn(() => { const v = fakeView(() => login); views.push(v); return v as never; }),
    attachView: vi.fn(),
    destroyView: vi.fn((v: unknown) => { destroyed.push(v); }),
    alert: vi.fn(),
    getStalledMinutes: () => 0,
    getPerformanceConfig: () => cfg,
    now: () => now,
    changed: vi.fn(),
    log: vi.fn(),
  };
  const record: AccountRecord = { id: 'a1', label: 'A', mode: 'visual', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: 0 };
  const rt = new AccountRuntime(record, host);
  rt.start();
  const min = (m: number) => { now += m * 60_000; return now; };
  const settle = async () => { await rt.pending; await Promise.resolve(); };
  return { rt, host, cfg, views, destroyed, min, settle, get now() { return now; }, setLogin: (v: boolean) => { login = v; } };
}

beforeEach(() => { clients.length = 0; });

describe('economia máxima', () => {
  it('entra em ecoMode após ecoAfterMin fora da tela e sai ao voltar', () => {
    const t = setup();
    const wc = t.views[0].webContents;
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(1));
    expect(t.rt.ecoMode).toBe(false);
    t.rt.tick(t.min(1));
    expect(t.rt.ecoMode).toBe(true);
    expect(wc.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
    expect(wc.setFrameRate).toHaveBeenLastCalledWith(1);
    expect(t.rt.toView().ecoMode).toBe(true);
    t.rt.setOnScreen(true, t.now);
    expect(t.rt.ecoMode).toBe(false);
    expect(wc.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    expect(wc.setFrameRate).toHaveBeenLastCalledWith(30);
  });

  it('ecoAfterMin 0 desliga; conta na tela nunca economiza', () => {
    const t = setup({ ecoAfterMin: 0, lightAfterMin: 0 });
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(60));
    expect(t.rt.ecoMode).toBe(false);
    const u = setup();
    u.rt.setOnScreen(true, u.now);
    u.rt.tick(u.min(60));
    expect(u.rt.ecoMode).toBe(false);
  });
});

describe('Modo Leve automático', () => {
  it('após lightAfterMin fora da tela destrói a view e inicia o client', async () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(4));
    expect(t.rt.record.mode).toBe('visual');
    t.rt.tick(t.min(1));
    await t.settle();
    expect(t.rt.record.mode).toBe('light');
    expect(t.rt.autoLight).toBe(true);
    expect(t.rt.view).toBeNull();
    expect(t.destroyed).toHaveLength(1);
    expect(clients.at(-1)?.started).toBe(1);
    expect(t.rt.toView().autoLight).toBe(true);
  });

  it('ao voltar à tela volta ao visual mantendo nick/token/dispositivo', async () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(5));
    await t.settle();
    expect(t.rt.autoLight).toBe(true);
    t.rt.setOnScreen(true, t.now);
    expect(t.rt.record.mode).toBe('visual');
    expect(t.rt.autoLight).toBe(false);
    expect(t.rt.view).not.toBeNull();
    expect(t.views).toHaveLength(2);
    expect(t.rt.record).toMatchObject({ nick: 'ash', token: 'tok', dispositivo: 'dev-1', sessionKey: 'sk' });
    expect(clients.at(-1)?.stopped).toBe(1);
  });

  it('Modo Leve manual NÃO volta sozinho ao visual', async () => {
    const t = setup();
    expect((await t.rt.goLight()).ok).toBe(true);
    expect(t.rt.autoLight).toBe(false);
    t.rt.setOnScreen(true, t.now);
    expect(t.rt.record.mode).toBe('light');
    expect(t.rt.view).toBeNull();
  });

  it('sem login: aplica backoff de 60s e não chama executeJavaScript a cada tick', async () => {
    const t = setup({}, false);
    const exec = t.views[0].webContents.executeJavaScript;
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(5));
    await t.settle();
    const first = exec.mock.calls.length;
    expect(first).toBe(1);
    expect(t.rt.record.mode).toBe('visual');
    for (let i = 0; i < 5; i++) { t.rt.tick(t.min(0) + 10_000 * (i + 1)); await t.settle(); }
    expect(exec.mock.calls.length).toBe(first);
    t.setLogin(true);
    t.rt.tick(t.now + 61_000);
    await t.settle();
    expect(exec.mock.calls.length).toBe(first + 1);
    expect(t.rt.autoLight).toBe(true);
  });

  it('voltar à tela durante a extração cancela a entrada automática', async () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(5));
    t.rt.setOnScreen(true, t.now);
    await t.settle();
    expect(t.rt.record.mode).toBe('visual');
    expect(t.rt.autoLight).toBe(false);
    expect(t.rt.view).not.toBeNull();
  });
});

describe('revisão: corridas e persistência', () => {
  it('ficar fora da tela de novo durante a extração (offScreenSince mudou) cancela o Modo Leve', async () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(5));
    t.rt.setOnScreen(true, t.now);
    t.rt.setOnScreen(false, t.min(1));
    await t.settle();
    expect(t.rt.record.mode).toBe('visual');
    expect(t.rt.autoLight).toBe(false);
  });

  it('lightAfterMin desligado durante a extração cancela o Modo Leve', async () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(5));
    t.cfg.lightAfterMin = 0;
    await t.settle();
    expect(t.rt.record.mode).toBe('visual');
  });

  it('autoLight persiste no record e reabrir após reiniciar restaura o visual', async () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(5));
    await t.settle();
    expect(t.rt.record.autoLight).toBe(true);
    const rec = structuredClone(t.rt.record);
    const t2 = setup();
    const rt2 = new AccountRuntime(rec, t2.host as never);
    rt2.start();
    expect(rt2.record.mode).toBe('light');
    rt2.setOnScreen(true, t2.now);
    expect(rt2.record.mode).toBe('visual');
    expect(rt2.record.autoLight).toBeUndefined();
  });

  it('goLight manual limpa autoLight do record', async () => {
    const t = setup();
    t.rt.record.autoLight = true;
    await t.rt.goLight();
    expect(t.rt.record.autoLight).toBeUndefined();
  });

  it('desativar ecoAfterMin com ecoMode ativo desliga a economia', () => {
    const t = setup();
    t.rt.setOnScreen(false, t.now);
    t.rt.tick(t.min(2));
    expect(t.rt.ecoMode).toBe(true);
    t.cfg.ecoAfterMin = 0;
    t.rt.tick(t.min(1));
    expect(t.rt.ecoMode).toBe(false);
    expect(t.views[0].webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
  });
});

describe('recarga periódica', () => {
  it('recarrega no intervalo configurado', () => {
    const t = setup({ autoReloadMin: 30, ecoAfterMin: 0, lightAfterMin: 0 });
    const wc = t.views[0].webContents;
    t.rt.tick(t.min(29));
    expect(wc.reload).not.toHaveBeenCalled();
    t.rt.tick(t.min(1));
    expect(wc.reload).toHaveBeenCalledTimes(1);
    t.rt.tick(t.min(10));
    expect(wc.reload).toHaveBeenCalledTimes(1);
    t.rt.tick(t.min(20));
    expect(wc.reload).toHaveBeenCalledTimes(2);
  });

  it('não recarrega com 0 nem em Modo Leve', async () => {
    const off = setup({ autoReloadMin: 0, ecoAfterMin: 0, lightAfterMin: 0 });
    off.rt.tick(off.min(600));
    expect(off.views[0].webContents.reload).not.toHaveBeenCalled();
    const t = setup({ autoReloadMin: 30, ecoAfterMin: 0, lightAfterMin: 0 });
    const wc = t.views[0].webContents;
    await t.rt.goLight();
    t.rt.tick(t.min(120));
    expect(wc.reload).not.toHaveBeenCalled();
  });
});

describe('fpsLimit', () => {
  it.each([[15, 15], [30, 30], [60, 60], [0, 60]])('fpsLimit %i → frameRate %i e sem throttling', (limit, fps) => {
    const t = setup({ fpsLimit: limit as Perf['fpsLimit'] });
    const wc = t.views[0].webContents;
    expect(wc.setFrameRate).toHaveBeenLastCalledWith(fps);
    expect(wc.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
  });

  it('applyPerformance reaplica após mudança de config', () => {
    const t = setup({ fpsLimit: 30 });
    t.cfg.fpsLimit = 15;
    t.rt.applyPerformance();
    expect(t.views[0].webContents.setFrameRate).toHaveBeenLastCalledWith(15);
  });

  it('tolera view destruída ou sem setFrameRate', () => {
    const t = setup();
    const wc = t.views[0].webContents as unknown as Record<string, unknown>;
    delete wc.setFrameRate;
    expect(() => t.rt.applyPerformance()).not.toThrow();
    (wc.isDestroyed as ReturnType<typeof vi.fn>).mockReturnValue(true);
    expect(() => t.rt.applyPerformance()).not.toThrow();
  });
});

it('alerta após mais de 90 s offline uma vez por queda e rearma ao reconectar', async () => {
  const t = setup();
  await t.rt.goLight();
  const client = t.rt.client!;
  client.emit('status', 'online');
  client.emit('status', 'reconnecting');
  t.rt.tick(t.min(1.5));
  expect(t.host.alert).not.toHaveBeenCalled();
  client.emit('status', 'reconnecting');
  t.rt.tick(t.min(1));
  t.rt.tick(t.min(1));
  expect(t.host.alert.mock.calls.map(c => c[0])).toEqual(['disconnected']);
  client.emit('status', 'online');
  t.rt.tick(t.min(2));
  client.emit('status', 'reconnecting');
  t.rt.tick(t.min(2));
  expect(t.host.alert.mock.calls.map(c => c[0])).toEqual(['disconnected', 'disconnected']);
});

it('expõe gemas, lugar e PvP e entrega os novos alertas ao host', async () => {
  const t = setup();
  await t.rt.goLight();
  const client = t.rt.client!;
  Object.assign(client.estado, { orbs: 8, safari: { dentro: true }, pvp: { pontos: 103 } });
  client.emit('pvp', { fila: { na: true } });
  expect(t.rt.toView()).toMatchObject({ orbs: 8, place: 'safari', pvp: { points: 103, queued: true } });
  client.emit('batalha', { ev: [
    { k: 'autoHuntSemItens' }, { k: 'leilaoSuperado' }, { k: 'capturado', pokemon: { nota: 7.2 } },
  ] });
  expect(t.host.alert.mock.calls.map(c => c[0])).toEqual(['no_items', 'outbid', 'high_grade']);
});
