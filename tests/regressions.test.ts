import { describe, expect, it } from 'vitest';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { MetricsTracker, emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';
import { isTrustedUrl } from '../electron/security';

const HUNTS = [
  { slug: 'a', nome: 'A', nivelMin: 1 },
  { slug: 'b', nome: 'B', nivelMin: 10 },
];

function mk(cfg = {}, sendOk: () => boolean = () => true) {
  let now = 1_000_000;
  const sent: Record<string, unknown>[] = [];
  let metrics = new MetricsTracker(now);
  const engine = new AutopilotEngine(
    {
      send: (m) => { if (!sendOk()) return false; sent.push(m); return true; },
      now: () => now,
      getEstado: () => mergeEstado(emptyEstado(), { cheio: true, nivel: 5 }),
      getCatalogs: () => ({ hunts: HUNTS }),
      get metrics() { return metrics; },
      log: () => undefined,
    },
    { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', benchmarkSec: 10, lockMin: 1, cooldownSec: 5, ...cfg },
  );
  return { engine, sent, adv: (ms: number) => { now += ms; }, setMetrics: (m: MetricsTracker) => { metrics = m; }, get now() { return now; } };
}

describe('engine: métricas trocadas pelo runtime', () => {
  it('lê a instância atual de metrics (getter)', () => {
    const t = mk();
    t.engine.tick();                 // seleciona 'a' (único candidato nível 5)
    t.engine.onHuntChanged('a');
    t.setMetrics(new MetricsTracker(t.now)); // startClient() troca a instância
    const m = new MetricsTracker(t.now);
    t.setMetrics(m);
    for (let i = 0; i < 9; i++) { t.adv(1000); m.addXp(t.now, 100); }
    t.adv(2000);
    t.engine.tick();
    expect(t.engine.status().benchmarks.a).toBeGreaterThan(0);
  });
});

describe('engine: lock expirado com 1 candidato', () => {
  it('reinicia a medição e não trava', () => {
    const t = mk();
    t.engine.tick();
    t.engine.onHuntChanged('a');
    t.adv(11_000); t.engine.tick();          // benchmark conclui → lock
    expect(t.engine.status().phase).toBe('locked');
    t.adv(61_000); t.engine.tick();          // lock expira
    t.adv(11_000); t.engine.tick();          // nova medição precisa completar
    expect(t.engine.status().phase).toBe('locked');
    expect(t.engine.status().benchmarks.a).toBeDefined();
  });
});

describe('engine: troca pendente', () => {
  it('não trava se o hunt.select não saiu; tenta de novo no próximo tick', () => {
    let ok = true;
    let now = 1_000_000;
    const sent: Record<string, unknown>[] = [];
    const engine = new AutopilotEngine(
      {
        send: (m) => { if (!ok) return false; sent.push(m); return true; },
        now: () => now,
        getEstado: () => mergeEstado(emptyEstado(), { cheio: true, nivel: 20 }),
        getCatalogs: () => ({ hunts: HUNTS }),
        metrics: new MetricsTracker(now),
        log: () => undefined,
      },
      { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', benchmarkSec: 10, lockMin: 1, cooldownSec: 5 },
    );
    engine.tick();                                   // candidatos: b, a → seleciona b
    engine.onHuntChanged('b'); now += 11_000; engine.tick(); engine.tick(); // mede b; próximo tick seleciona a
    expect(sent.at(-1)).toEqual({ t: 'hunt.select', slug: 'a' });
    engine.onHuntChanged('a'); now += 11_000;
    ok = false;                                      // envio falha ao fechar benchmark (b é a melhor? empate → 1º)
    engine.tick();
    expect(engine.status().phase).not.toBe('locked');
    ok = true; now += 6_000; engine.tick();
    expect(sent.at(-1)).toEqual({ t: 'hunt.select', slug: 'b' });
    expect(engine.status().phase).not.toBe('locked'); // Astra 09: a trava só começa no campo.init
    engine.onHuntChanged('b');
    expect(engine.status().phase).toBe('locked');
  });
});

describe('isTrustedUrl', () => {
  const idx = '/app/dist/index.html';
  it('dev: origem exata', () => {
    expect(isTrustedUrl('http://localhost:5173/x', 'http://localhost:5173', idx)).toBe(true);
    expect(isTrustedUrl('http://localhost:5173.evil.com/', 'http://localhost:5173', idx)).toBe(false);
    expect(isTrustedUrl('http://localhost:51730/', 'http://localhost:5173', idx)).toBe(false);
  });
  it('Windows: drive, espaços, relatório e origem local', () => {
    const file = 'C:\\Program Files\\PokeAuto\\index.html';
    expect(isTrustedUrl('file:///C:/Program%20Files/PokeAuto/index.html?mode=floating', undefined, file)).toBe(true);
    expect(isTrustedUrl('file:///D:/Program%20Files/PokeAuto/index.html', undefined, file)).toBe(false);
    expect(isTrustedUrl('file://remote/C:/Program%20Files/PokeAuto/index.html', undefined, file)).toBe(false);
    expect(isTrustedUrl('file:///C:/Program%20Files%5CPokeAuto/index.html', undefined, file)).toBe(false);
  });
  it('prod: só o index.html', () => {
    expect(isTrustedUrl('file:///app/dist/index.html', undefined, idx)).toBe(true);
    expect(isTrustedUrl('file:///etc/passwd', undefined, idx)).toBe(false);
    expect(isTrustedUrl('https://pokeidle.io', undefined, idx)).toBe(false);
    expect(isTrustedUrl(undefined, undefined, idx)).toBe(false);
  });
});

describe('ws-client: frame não-objeto', () => {
  it('ignora null/array/primitivo sem lançar', async () => {
    const { WebSocketServer } = await import('ws');
    const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
    const wss = new WebSocketServer({ port: 0 });
    const port = (wss.address() as { port: number }).port;
    wss.on('connection', (sock) => { for (const f of ['null', '[1]', '42', '"x"', '{"t":"vivo"}']) sock.send(f); });
    const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}` });
    const errors: unknown[] = [];
    const onUncaught = (e: unknown) => errors.push(e);
    process.on('uncaughtException', onUncaught);
    const got = new Promise<void>((res) => c.on('message', (m) => { if (m.t === 'vivo') res(); }));
    c.start();
    await got;
    c.stop();
    process.off('uncaughtException', onUncaught);
    wss.close();
    expect(errors).toEqual([]);
  });
});

describe('ws-client: frames campo', () => {
  it('descarta {"t":"campo",...} mas mantém campo.init e hunt em batalha.ev', async () => {
    const { WebSocketServer } = await import('ws');
    const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
    const wss = new WebSocketServer({ port: 0 });
    const port = (wss.address() as { port: number }).port;
    wss.on('connection', (sock) => {
      for (const f of [
        '{"t":"campo","x":1}',
        '{"t":"campo.init","huntSlug":"route-1"}',
        '{"t":"batalha","ev":[{"k":"hunt","slug":"route-2"}]}',
        '{"t":"vivo"}',
      ]) sock.send(f);
    });
    const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}` });
    const types: string[] = [];
    const slugs: string[] = [];
    c.on('campo', (s) => slugs.push(s));
    const got = new Promise<void>((res) => c.on('message', (m) => { types.push(String(m.t)); if (m.t === 'vivo') res(); }));
    c.start();
    await got;
    c.stop();
    wss.close();
    expect(types).not.toContain('campo');
    expect(slugs).toEqual(['route-1', 'route-2']);
  });
});

describe('ws-client: hunt atual vem de estado.huntSlug', () => {
  it('emite campo quando estado.huntSlug muda, sem repetir', async () => {
    const { WebSocketServer } = await import('ws');
    const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
    const wss = new WebSocketServer({ port: 0 });
    const port = (wss.address() as { port: number }).port;
    wss.on('connection', (sock) => {
      for (const f of [
        '{"t":"welcome","hunts":[],"estado":{"huntSlug":"rattata"}}',
        '{"t":"estado","huntSlug":"rattata","level":9}',
        '{"t":"estado","huntSlug":"pidgey"}',
        '{"t":"vivo"}',
      ]) sock.send(f);
    });
    const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}` });
    const slugs: string[] = [];
    c.on('campo', (s) => slugs.push(s));
    const got = new Promise<void>((res) => c.on('message', (m) => { if (m.t === 'vivo') res(); }));
    c.start();
    await got;
    c.stop();
    wss.close();
    expect(slugs).toEqual(['rattata', 'pidgey']);
  });
});

describe('engine: time parado no Centro Pokémon', () => {
  function mkCentro(estado: Record<string, unknown>) {
    let now = 1_000_000;
    const sent: Record<string, unknown>[] = [];
    let e = mergeEstado(emptyEstado(), { cheio: true, nivel: 5, ...estado });
    const engine = new AutopilotEngine(
      {
        send: (m) => { sent.push(m); return true; },
        now: () => now,
        getEstado: () => e,
        getCatalogs: () => ({ hunts: HUNTS }),
        metrics: new MetricsTracker(now),
        log: () => undefined,
      },
      { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', benchmarkSec: 10, lockMin: 1, cooldownSec: 5 },
    );
    return { engine, sent, adv: (ms: number) => { now += ms; }, set: (patch: Record<string, unknown>) => { e = mergeEstado(e, patch); } };
  }

  it('cura a equipe e depois volta para a hunt', () => {
    const t = mkCentro({ noCentro: true });
    t.engine.onHuntChanged('a');
    t.engine.tick();
    expect(t.sent).toEqual([{ t: 'centro.curar' }]);
    t.adv(2_000); t.engine.tick();
    expect(t.sent).toHaveLength(1); // espera a cura
    t.adv(4_000); t.engine.tick();
    expect(t.sent[1]).toEqual({ t: 'hunt.select', slug: 'a' });
    t.adv(1_000); t.engine.tick();
    expect(t.sent).toHaveLength(2); // sem spam enquanto o servidor responde
  });

  it('não mexe em quem está em casa ou fora do Centro', () => {
    const casa = mkCentro({ noCentro: true, casa: { dentro: true } });
    casa.engine.tick();
    expect(casa.sent.some((m) => m.t === 'centro.curar')).toBe(false);
    const fora = mkCentro({ noCentro: false });
    fora.engine.tick();
    expect(fora.sent.some((m) => m.t === 'centro.curar')).toBe(false);
  });

  it('modo manual não cura sozinho', () => {
    const t = mkCentro({ noCentro: true });
    t.engine.setConfig({ ...DEFAULT_AUTOPILOT, mode: 'manual' });
    t.engine.tick();
    expect(t.sent).toEqual([]);
  });
});

describe('engine: Centro conta como wipe', () => {
  it('duas quedas no Centro na mesma hunt põem a hunt em quarentena', () => {
    let now = 1_000_000;
    let e = mergeEstado(emptyEstado(), { cheio: true, nivel: 5, noCentro: false });
    const metrics = new MetricsTracker(now);
    const engine = new AutopilotEngine(
      { send: () => true, now: () => now, getEstado: () => e, getCatalogs: () => ({ hunts: HUNTS }), metrics, log: () => undefined },
      { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', wipesToQuarantine: 2 },
    );
    engine.onHuntChanged('a');
    for (let i = 0; i < 2; i++) {
      // Combate de verdade na hunt antes de cair no Centro.
      for (let k = 0; k < 3; k++) { now += 10_000; metrics.addXp(now, 50); engine.tick(); }
      e = mergeEstado(e, { noCentro: true }); engine.tick(); now += 10_000;
      e = mergeEstado(e, { noCentro: false }); engine.tick(); now += 10_000;
    }
    expect(engine.isQuarantined('a')).toBe(true);
  });

  it('ir ao Centro sem combate na hunt (troca de tela, sessão reaberta) não conta como wipe', () => {
    let now = 1_000_000;
    let e = mergeEstado(emptyEstado(), { cheio: true, nivel: 5, noCentro: false });
    const engine = new AutopilotEngine(
      { send: () => true, now: () => now, getEstado: () => e, getCatalogs: () => ({ hunts: HUNTS }), metrics: new MetricsTracker(now), log: () => undefined },
      { ...DEFAULT_AUTOPILOT, mode: 'meta-rush', wipesToQuarantine: 2 },
    );
    engine.onHuntChanged('a');
    for (let i = 0; i < 3; i++) {
      e = mergeEstado(e, { noCentro: true }); engine.tick(); now += 40_000;
      e = mergeEstado(e, { noCentro: false }); engine.tick(); now += 40_000;
    }
    expect(engine.isQuarantined('a')).toBe(false);
  });
});
