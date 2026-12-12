import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { DEFAULT_CONFIG, Store } from '../electron/store';
import type { AccountRecord, AppConfig, ArchivedAccountRecord } from '../shared/types';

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

const { AccountRuntime, ultraJs } = await import('../electron/runtime');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pa-ux-'));
/** Codec de mentira: prova que o token vai cifrado para o disco e volta decifrado. */
const codec = { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.replace(/^enc:/, '') };

const record = (over: Partial<AccountRecord> = {}): AccountRecord => ({
  id: 'a1', label: 'Ash', mode: 'visual', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: 1, ...over,
});

describe('Store: contas arquivadas', () => {
  it('arquiva e restaura sem perder sessão nem configurações', () => {
    const dir = tmp();
    const s = new Store(dir, codec);
    const acc = record({ nick: 'ash', token: 'tok-123', sessionKey: 'sessao', dispositivo: 'dev-1', muted: true });
    s.saveAccounts([acc]);

    // Arquivar: sai das ativas e vai para o arquivo, com o token cifrado em disco.
    const arch: ArchivedAccountRecord = { ...s.loadAccounts()[0], archivedAt: 1234 };
    s.saveAccounts([]);
    s.saveArchivedAccounts([arch]);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'accounts-archived.json'), 'utf8'));
    expect(raw[0].token).toBe('enc:tok-123');
    expect(s.loadAccounts()).toEqual([]);

    // Reabrir o app: o arquivo volta decifrado e completo.
    const s2 = new Store(dir, codec);
    const [back] = s2.loadArchivedAccounts();
    expect(back).toMatchObject({ id: 'a1', nick: 'ash', token: 'tok-123', sessionKey: 'sessao', dispositivo: 'dev-1', muted: true, archivedAt: 1234 });

    // Restaurar: volta às ativas igual a antes.
    const { archivedAt: _at, ...rec } = back;
    s2.saveArchivedAccounts([]);
    s2.saveAccounts([rec]);
    expect(s2.loadArchivedAccounts()).toEqual([]);
    expect(s2.loadAccounts()[0]).toMatchObject({ id: 'a1', token: 'tok-123', sessionKey: 'sessao', dispositivo: 'dev-1', active: true });
  });

  it('arquivo ausente, corrompido ou com lixo vira lista vazia', () => {
    const dir = tmp();
    const s = new Store(dir);
    expect(s.loadArchivedAccounts()).toEqual([]);
    fs.writeFileSync(path.join(dir, 'accounts-archived.json'), '{nope');
    expect(s.loadArchivedAccounts()).toEqual([]);
    fs.writeFileSync(path.join(dir, 'accounts-archived.json'), JSON.stringify([null, { id: 'x' }, { ...record({ id: 'b2' }), archivedAt: 5 }]));
    expect(s.loadArchivedAccounts().map((a) => a.id)).toEqual(['b2']);
  });

  it('conta salva sem o campo active continua ligada; desligada continua desligada', () => {
    const dir = tmp();
    const s = new Store(dir);
    const { active: _a, ...legacy } = record();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify([legacy, record({ id: 'b2', active: false })]));
    expect(s.loadAccounts().map((a) => a.active)).toEqual([true, false]);
  });
});

describe('Store: desempenho do Modo Visual', () => {
  it('config antiga ganha reducedMotionVisual e ultraGameMode desligados', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ performance: { fpsLimit: 15, ecoAfterMin: 5, lightAfterMin: 0, autoReloadMin: 60 } }));
    const perf = new Store(dir).loadConfig().performance;
    expect(perf).toMatchObject({ fpsLimit: 15, ecoAfterMin: 5, lightAfterMin: 0, autoReloadMin: 60, reducedMotionVisual: false, ultraGameMode: false });
    expect(DEFAULT_CONFIG.performance).toMatchObject({ reducedMotionVisual: false, ultraGameMode: false });
  });

  it('guarda os dois toggles e descarta valores que não são booleanos', () => {
    const dir = tmp();
    const s = new Store(dir);
    s.saveConfig({ ...s.loadConfig(), performance: { ...DEFAULT_CONFIG.performance, reducedMotionVisual: true, ultraGameMode: true } });
    expect(new Store(dir).loadConfig().performance).toMatchObject({ reducedMotionVisual: true, ultraGameMode: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ performance: { reducedMotionVisual: 'sim', ultraGameMode: 1 } }));
    expect(new Store(dir).loadConfig().performance).toMatchObject({ reducedMotionVisual: false, ultraGameMode: false });
  });
});

// ---------- AccountRuntime ----------

type Perf = AppConfig['performance'];

function fakeView() {
  let attached = false;
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: vi.fn(() => attached),
    attach: vi.fn(() => { attached = true; }),
    sendCommand: vi.fn(async () => ({})),
  });
  const storage = new Map<string, string>();
  const wc = Object.assign(new EventEmitter(), {
    loadURL: vi.fn(async () => undefined),
    reload: vi.fn(),
    isDestroyed: vi.fn(() => false),
    setBackgroundThrottling: vi.fn(),
    setFrameRate: vi.fn(),
    setAudioMuted: vi.fn(),
    debugger: dbg,
    storage,
    // Executa só o script do ULTRA contra um localStorage de mentira; o resto devolve false.
    executeJavaScript: vi.fn(async (js: string) => {
      if (!js.includes('cfg-ultra')) return false;
      const localStorage = {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => { storage.set(k, v); },
        removeItem: (k: string) => { storage.delete(k); },
      };
      return new Function('localStorage', `return ${js}`)(localStorage);
    }),
  });
  return { webContents: wc, setVisible: vi.fn() };
}

function setup(perf: Partial<Perf> = {}, over: Partial<AccountRecord> = {}) {
  const cfg: Perf = { fpsLimit: 30, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0, ...perf };
  const views: ReturnType<typeof fakeView>[] = [];
  const host = {
    persist: vi.fn(),
    createView: vi.fn(() => { const v = fakeView(); views.push(v); return v as never; }),
    attachView: vi.fn(),
    destroyView: vi.fn(),
    alert: vi.fn(),
    getStalledMinutes: () => 0,
    getPerformanceConfig: () => cfg,
    changed: vi.fn(),
    log: vi.fn(),
  };
  const rt = new AccountRuntime(record(over), host);
  rt.start();
  return { rt, host, cfg, views };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { clients.length = 0; });

describe('AccountRuntime: desligar e religar', () => {
  it('desligar fecha a janela e mantém sessão e configurações; religar abre de novo', () => {
    const t = setup({}, { nick: 'ash', token: 'tok', sessionKey: 'sk', dispositivo: 'dev' });
    expect(t.views).toHaveLength(1);
    t.rt.setActive(false);
    expect(t.host.destroyView).toHaveBeenCalledWith(t.views[0]);
    expect(t.rt.view).toBeNull();
    expect(t.rt.record).toMatchObject({ active: false, nick: 'ash', token: 'tok', sessionKey: 'sk', dispositivo: 'dev', mode: 'visual' });
    expect(t.rt.toView()).toMatchObject({ active: false, statusDetail: 'desligada', hasSession: true });
    expect(t.host.persist).toHaveBeenCalled();

    // Desligada: trocar de modo ou reconectar não abre nada.
    t.rt.goVisual();
    t.rt.reconnect();
    expect(t.views).toHaveLength(1);
    expect(clients).toHaveLength(0);

    t.rt.setActive(true);
    expect(t.rt.record.active).toBe(true);
    expect(t.views).toHaveLength(2);
    expect(t.rt.view).toBe(t.views[1]);
  });

  it('em Modo Leve, desligar para o WebSocket e religar reconecta', () => {
    const t = setup({}, { mode: 'light', nick: 'ash', token: 'tok', sessionKey: 'sk', dispositivo: 'dev' });
    expect(clients).toHaveLength(1);
    expect(clients[0].started).toBe(1);
    t.rt.setActive(false);
    expect(clients[0].stopped).toBe(1);
    expect(t.rt.client).toBeNull();
    expect(t.rt.record.mode).toBe('light');
    t.rt.setActive(true);
    expect(clients).toHaveLength(2);
    expect(clients[1].started).toBe(1);
    expect(t.views).toHaveLength(0);
  });

  it('conta salva desligada não abre nada ao iniciar o app', async () => {
    const t = setup({}, { active: false });
    expect(t.views).toHaveLength(0);
    expect(clients).toHaveLength(0);
    expect(t.rt.toView().active).toBe(false);
    expect(await t.rt.goLight()).toMatchObject({ ok: false });
  });
});

describe('AccountRuntime: silenciar', () => {
  it('aplica o mudo na janela, guarda no registro e reaplica ao reabrir', () => {
    const t = setup();
    const wc = t.views[0].webContents;
    expect(wc.setAudioMuted).toHaveBeenLastCalledWith(false);
    t.rt.setMuted(true);
    expect(wc.setAudioMuted).toHaveBeenLastCalledWith(true);
    expect(t.rt.record.muted).toBe(true);
    expect(t.rt.toView().muted).toBe(true);
    t.rt.setActive(false);
    t.rt.setActive(true);
    expect(t.views[1].webContents.setAudioMuted).toHaveBeenLastCalledWith(true);
    t.rt.setMuted(false);
    expect(t.views[1].webContents.setAudioMuted).toHaveBeenLastCalledWith(false);
    expect('muted' in t.rt.record).toBe(false);
  });
});

describe('AccountRuntime: Modo Visual mais leve', () => {
  it('reduzir animações emula prefers-reduced-motion só quando muda', () => {
    const t = setup();
    const dbg = t.views[0].webContents.debugger;
    expect(dbg.attach).not.toHaveBeenCalled();
    t.cfg.reducedMotionVisual = true;
    t.rt.applyPerformance();
    t.rt.applyPerformance();
    expect(dbg.attach).toHaveBeenCalledTimes(1);
    expect(dbg.sendCommand).toHaveBeenCalledTimes(1);
    expect(dbg.sendCommand).toHaveBeenLastCalledWith('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    t.cfg.reducedMotionVisual = false;
    t.rt.applyPerformance();
    expect(dbg.sendCommand).toHaveBeenLastCalledWith('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
  });

  it('já nasce reduzido quando a opção está ligada ao abrir a janela', () => {
    const t = setup({ reducedMotionVisual: true });
    expect(t.views[0].webContents.debugger.sendCommand).toHaveBeenCalledWith('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  });

  it('ULTRA grava cfg-ultra no load e recarrega só se mudou', async () => {
    const t = setup({ ultraGameMode: true });
    const wc = t.views[0].webContents;
    wc.emit('did-finish-load');
    await flush();
    expect(wc.storage.get('cfg-ultra')).toBe('1');
    expect(wc.reload).toHaveBeenCalledTimes(1);
    wc.emit('did-finish-load');
    await flush();
    expect(wc.reload).toHaveBeenCalledTimes(1);
  });

  it('ligar ou desligar o ULTRA com a janela aberta grava e recarrega', async () => {
    const t = setup();
    const wc = t.views[0].webContents;
    wc.emit('did-finish-load');
    await flush();
    expect(wc.storage.has('cfg-ultra')).toBe(false);
    expect(wc.reload).not.toHaveBeenCalled();
    t.cfg.ultraGameMode = true;
    t.rt.applyPerformance();
    await flush();
    expect(wc.storage.get('cfg-ultra')).toBe('1');
    expect(wc.reload).toHaveBeenCalledTimes(1);
    t.rt.applyPerformance();
    await flush();
    expect(wc.reload).toHaveBeenCalledTimes(1);
    t.cfg.ultraGameMode = false;
    t.rt.applyPerformance();
    await flush();
    expect(wc.storage.has('cfg-ultra')).toBe(false);
    expect(wc.reload).toHaveBeenCalledTimes(2);
  });

  it('ultraJs devolve false quando já está no valor pedido', () => {
    const store = new Map<string, string>([['cfg-ultra', '1']]);
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
    expect(new Function('localStorage', `return ${ultraJs(true)}`)(ls)).toBe(false);
    expect(new Function('localStorage', `return ${ultraJs(false)}`)(ls)).toBe(true);
    expect(store.has('cfg-ultra')).toBe(false);
  });
});
