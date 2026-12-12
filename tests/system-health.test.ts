import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { externalUrlFor, isAppPermissionAllowed, isGamePermissionAllowed } from '../electron/security';
import { cacheTrimPlan, dirSize, trimCaches, type CacheSession } from '../electron/cache-guard';
import { createErrorLogger, describeError } from '../electron/crash-log';
import { Store, readJson, writeJsonAtomic } from '../electron/store';

describe('permissões', () => {
  it('jogo: só permissões de jogo e só no pokeidle.io por https', () => {
    expect(isGamePermissionAllowed('clipboard-sanitized-write', 'https://pokeidle.io/app')).toBe(true);
    expect(isGamePermissionAllowed('fullscreen', 'https://www.pokeidle.io/')).toBe(true);
    expect(isGamePermissionAllowed('fullscreen', 'http://pokeidle.io/')).toBe(false);
    expect(isGamePermissionAllowed('fullscreen', 'https://evilpokeidle.io/')).toBe(false);
    expect(isGamePermissionAllowed('fullscreen', 'https://pokeidle.io.evil.com/')).toBe(false);
    for (const p of ['media', 'geolocation', 'notifications', 'openExternal', 'clipboard-read', 'midiSysex', 'hid', 'usb', 'serial', 'display-capture']) {
      expect(isGamePermissionAllowed(p, 'https://pokeidle.io/app')).toBe(false);
    }
    expect(isGamePermissionAllowed('fullscreen', undefined)).toBe(false);
    expect(isGamePermissionAllowed('fullscreen', 'lixo')).toBe(false);
  });

  it('jogo: acesso a cookies em iframe de login (Google) por https', () => {
    const login = 'https://accounts.google.com/';
    const game = 'https://pokeidle.io/';
    expect(isGamePermissionAllowed('storage-access', login, game)).toBe(true);
    expect(isGamePermissionAllowed('storage-access', login)).toBe(false);
    expect(isGamePermissionAllowed('storage-access', 'http://accounts.google.com/', game)).toBe(false);
    expect(isGamePermissionAllowed('storage-access', 'https://example.org/', game)).toBe(false);
    expect(isGamePermissionAllowed('storage-access', login, 'https://example.org/')).toBe(false);
    expect(isGamePermissionAllowed('top-level-storage-access', login, game)).toBe(false);
  });

  it('interface do app: só copiar', () => {
    expect(isAppPermissionAllowed('clipboard-sanitized-write')).toBe(true);
    expect(isAppPermissionAllowed('media')).toBe(false);
    expect(isAppPermissionAllowed('notifications')).toBe(false);
  });

  it('nova janela da interface: https vai para fora, o resto é negado', () => {
    expect(externalUrlFor('https://kick.com/x')).toBe('https://kick.com/x');
    expect(externalUrlFor('http://kick.com/x')).toBeNull();
    expect(externalUrlFor('file:///etc/passwd')).toBeNull();
    expect(externalUrlFor('javascript:alert(1)')).toBeNull();
    expect(externalUrlFor('nada')).toBeNull();
  });
});

describe('limpeza de cache das partições', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-cache-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('plano: limpa só o que passou do limite', () => {
    expect(cacheTrimPlan({ http: 10, code: 10 }, { http: 5, code: 50 })).toEqual({ http: true, code: false });
    expect(cacheTrimPlan({ http: 0, code: 0 })).toEqual({ http: false, code: false });
    expect(cacheTrimPlan({ http: 1.3e9, code: 5.4e8 })).toEqual({ http: true, code: true });
  });

  it('dirSize soma recursivo e devolve 0 para pasta ausente', async () => {
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a', 'x.bin'), Buffer.alloc(100));
    fs.writeFileSync(path.join(dir, 'a', 'b', 'y.bin'), Buffer.alloc(50));
    expect(await dirSize(dir)).toBe(150);
    expect(await dirSize(path.join(dir, 'nao-existe'))).toBe(0);
  });

  it('mede o Code Cache em disco, limpa o que passou e segue quando uma partição falha', async () => {
    fs.mkdirSync(path.join(dir, 'Code Cache', 'js'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Code Cache', 'js', 'f'), Buffer.alloc(300));
    const calls: string[] = [];
    const ok: CacheSession = {
      getCacheSize: async () => 2000,
      clearCache: async () => { calls.push('http'); },
      clearCodeCaches: async () => { calls.push('code'); },
      storagePath: dir,
    };
    const broken: CacheSession = { ...ok, getCacheSize: async () => { throw new Error('x'); } };
    const small: CacheSession = { ...ok, getCacheSize: async () => 1, storagePath: null };
    const r = await trimCaches([
      { partition: 'broken', session: broken },
      { partition: 'big', session: ok },
      { partition: 'small', session: small },
    ], { http: 1000, code: 100 });
    expect(r).toEqual([
      { partition: 'big', http: 2000, code: 300, clearedHttp: true, clearedCode: true },
      { partition: 'small', http: 1, code: 0, clearedHttp: false, clearedCode: false },
    ]);
    expect(calls).toEqual(['http', 'code']);
  });
});

describe('erros não tratados do processo principal', () => {
  it('registra com descrição e pilha', () => {
    const out: Record<string, unknown>[] = [];
    const log = createErrorLogger((_t, d) => out.push(d), () => 0);
    log('uncaughtException', new Error('boom'));
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('uncaughtException');
    expect(String(out[0].error)).toContain('boom');
    expect(describeError({ a: 1 })).toBe('{"a":1}');
    expect(describeError(undefined)).toBe('undefined');
  });

  it('erro repetido não vira uma linha por vez e há teto por minuto', () => {
    let t = 0;
    const out: Record<string, unknown>[] = [];
    const log = createErrorLogger((_t, d) => out.push(d), () => t);
    for (let i = 0; i < 1000; i++) log('unhandledRejection', new Error('mesmo'));
    expect(out.length).toBeLessThanOrEqual(20);
    expect(out[0].error).toContain('mesmo');
    out.length = 0;
    t = 120_000;
    for (let i = 0; i < 100; i++) log('unhandledRejection', new Error(`e${i}`));
    expect(out).toHaveLength(20);
    t = 240_000;
    out.length = 0;
    log('uncaughtException', new Error('depois'));
    expect(out[0]).toEqual({ kind: 'suppressed', count: 80 });
    expect(out[1].error).toContain('depois');
  });

  it('falha no próprio log não lança', () => {
    const log = createErrorLogger(() => { throw new Error('disco cheio'); });
    expect(() => log('uncaughtException', new Error('x'))).not.toThrow();
  });
});

describe('persistência: escrita atômica com cópia de segurança', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-store-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('não deixa .tmp para trás e guarda a versão anterior em .bak', () => {
    const f = path.join(dir, 'a.json');
    writeJsonAtomic(f, { v: 1 }, { backup: true });
    expect(fs.existsSync(`${f}.bak`)).toBe(false);
    writeJsonAtomic(f, { v: 2 }, { backup: true });
    expect(readJson(f, null)).toEqual({ v: 2 });
    expect(JSON.parse(fs.readFileSync(`${f}.bak`, 'utf8'))).toEqual({ v: 1 });
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('arquivo corrompido: guarda a cópia, recupera do .bak e devolve o .bak ao lugar', () => {
    const f = path.join(dir, 'a.json');
    writeJsonAtomic(f, { v: 1 }, { backup: true });
    writeJsonAtomic(f, { v: 2 }, { backup: true });
    fs.writeFileSync(f, '{"v": 2, "corta'); // queda no meio da gravação de outro programa / disco cheio
    expect(readJson(f, null)).toEqual({ v: 1 });
    expect(readJson(f, null)).toEqual({ v: 1 }); // o principal voltou a ser legível
    expect(fs.readdirSync(dir).some((n) => n.startsWith('a.json.corrupt-'))).toBe(true);
  });

  it('corrompido sem .bak: fallback, e o corrompido fica guardado', () => {
    const f = path.join(dir, 'b.json');
    fs.writeFileSync(f, 'não é json');
    expect(readJson(f, [])).toEqual([]);
    const kept = fs.readdirSync(dir).find((n) => n.startsWith('b.json.corrupt-'));
    expect(kept && fs.readFileSync(path.join(dir, kept), 'utf8')).toBe('não é json');
  });

  it('ausente: fallback sem criar nada', () => {
    expect(readJson(path.join(dir, 'x.json'), 7)).toBe(7);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('Store: contas sobrevivem a um accounts.json corrompido', () => {
    const s = new Store(dir);
    const rec = (id: string) => ({ id, label: id, mode: 'visual' as const, active: true, autopilot: undefined as never, createdAt: 1 });
    s.saveAccounts([rec('a1')]);
    s.saveAccounts([rec('a1'), rec('a2')]);
    fs.writeFileSync(path.join(dir, 'accounts.json'), '');
    expect(s.loadAccounts().map((a) => a.id)).toEqual(['a1']);
  });
});

describe('ws-client: conexão que nunca completa o handshake', () => {
  it('desiste no tempo limite e agenda reconexão (antes ficava em "conectando" para sempre)', async () => {
    const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
    const sockets: net.Socket[] = [];
    const server = net.createServer((s) => { sockets.push(s); }); // aceita o TCP e nunca responde
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}`, handshakeTimeoutMs: 150 });
    const statuses: string[] = [];
    const reconnecting = new Promise<void>((res) => c.on('status', (s) => { statuses.push(s); if (s === 'reconnecting') res(); }));
    c.start();
    await reconnecting;
    c.stop();
    for (const s of sockets) s.destroy();
    server.close();
    expect(statuses[0]).toBe('connecting');
    expect(statuses).toContain('reconnecting');
  });
});

describe('ws-client: ouvinte que lança', () => {
  it('vira evento fault e as mensagens seguintes continuam chegando', async () => {
    const { WebSocketServer } = await import('ws');
    const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
    const wss = new WebSocketServer({ port: 0 });
    const port = (wss.address() as { port: number }).port;
    wss.on('connection', (sock) => { sock.send('{"t":"welcome","estado":{"ouro":1}}'); sock.send('{"t":"vivo"}'); });
    const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}` });
    const faults: unknown[] = [];
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    c.on('fault', (e) => faults.push(e));
    c.on('welcome', () => { throw new Error('bug num ouvinte'); });
    const got = new Promise<void>((res) => c.on('message', (m) => { if (m.t === 'vivo') res(); }));
    c.start();
    await got;
    const online = c.isOnline;
    c.stop();
    process.off('uncaughtException', onUncaught);
    wss.close();
    expect(uncaught).toEqual([]);
    expect(faults).toHaveLength(1);
    expect((faults[0] as Error).message).toBe('bug num ouvinte');
    expect(online).toBe(true);
  });
});
