// F2 · trilha somente leitura do socket e normalizador ordenado. Socket local de loopback, sem rede externa.
import { describe, expect, it } from 'vitest';
import type { FarmEvent } from '../shared/farm';
import { FarmNormalizer, FarmTrail, attachTrail, readContext } from '../electron/farm/measurement';
import type { MeasurementEvent } from '../electron/farm/measurement';
import type { WsWireEntry } from '../electron/pokeidle/protocol';
import { MetricsTracker } from '../electron/pokeidle/protocol';
import { FX_SLUGS, T0 } from './farm-f1-fixtures';
import { Harness, baseEstado, kill } from './farm-f2-harness';

const kinds = (evs: readonly MeasurementEvent[]) => evs.map((e) => (e.kind === 'combat' ? `combat:${e.outcome}` : e.kind));

describe('F2 · normalizador', () => {
  it('mantém a ordem do lote e marca geração, lote e posição', () => {
    const h = new Harness();
    h.welcome();
    const evs = h.battle(kill(), { k: 'hunt', slug: FX_SLUGS.b }, kill(), { k: 'bola', ballId: 9001 });
    expect(kinds(evs)).toEqual(['combat:kill', 'arrival-confirmed', 'combat:kill', 'use']);
    expect(evs.map((e) => e.order)).toEqual([0, 1, 2, 3]);
    expect(new Set(evs.map((e) => e.batchId)).size).toBe(1);
    expect(evs.every((e) => e.generation === 1)).toBe(true);
    expect(evs[0].kind === 'combat' && evs[0].slug).toBe(FX_SLUGS.a);
    expect(evs[2].kind === 'combat' && evs[2].slug).toBe(FX_SLUGS.b);
  });

  it('welcome emite contexto, chegada e âncoras dos contadores; estado igual não repete contexto', () => {
    const h = new Harness();
    const evs = h.welcome();
    expect(kinds(evs)).toEqual(['state', 'arrival-confirmed', 'counter', 'counter', 'counter']);
    expect(kinds(h.delta({ gold: 5 }))).toEqual([]);
  });

  it('Centro e outra área viram interrupções; a volta vira chegada pelo estado', () => {
    const h = new Harness();
    h.welcome();
    expect(kinds(h.delta({ noCentro: true }))).toEqual(['state', 'interrupt']);
    const back = h.delta({ noCentro: false });
    expect(kinds(back)).toEqual(['state', 'arrival-confirmed']);
    expect(back[1].kind === 'arrival-confirmed' && back[1].origin).toBe('state');
    const torre = h.delta({ torre: { andar: 1 } });
    expect(torre.find((e) => e.kind === 'interrupt')).toMatchObject({ why: 'other-area' });
  });

  it('boosts: pausado não conta, expiração em relógio local, multiplicador nunca presumido', () => {
    const ctx = readContext({ servidorAgora: T0, loja: { boosts: { xp: T0 + 1000, loot: T0 - 1 }, boostsPausados: { shiny: 5000 } } }, T0, 250);
    expect(ctx.boosts).toEqual([{ id: 'boost:xp', kind: 'xp', multiplier: null, expiresAt: T0 + 1250, source: 'state' }]);
  });

  it('campo ausente na entrada não vira chave de contexto', () => {
    expect(readContext({ gold: 1 }, T0, 0)).toEqual({});
  });

  it('nova geração interrompe; geração antiga é descartada', () => {
    const n = new FarmNormalizer();
    n.normalize({ generation: 2, receivedAt: T0, batchId: '2:1', messages: [{ msg: { t: 'campo.init', huntSlug: FX_SLUGS.a } }] });
    expect(n.normalize({ generation: 1, receivedAt: T0, batchId: '1:9', messages: [{ msg: { t: 'batalha', ev: [kill()] } }] })).toEqual([]);
    const next = n.normalize({ generation: 3, receivedAt: T0, batchId: '3:1', messages: [{ msg: { t: 'batalha', ev: [kill()] } }] });
    expect(kinds(next)).toEqual(['interrupt', 'combat:kill']);
    // Depois da queda o slug é desconhecido até reconfirmar: o abate não é atribuído por aproximação.
    expect(next[1].kind === 'combat' && next[1].slug).toBeNull();
  });

  it('safari não é combate; morte própria com wipe vira morte + wipe', () => {
    const n = new FarmNormalizer();
    const evs = n.normalize({ generation: 1, receivedAt: T0, messages: [{ t: 'batalha', ev: [{ k: 'morte', safari: true }, { k: 'morte', lado: 'time', todos: true }] }] });
    expect(kinds(evs)).toEqual(['combat:death', 'combat:wipe']);
  });

  it('venda em moeda desconhecida fica sem valor; sem moeda vale gold (regra de insights.ts)', () => {
    const n = new FarmNormalizer();
    const evs = n.normalize({ generation: 1, receivedAt: T0, messages: [{ t: 'batalha', ev: [{ k: 'marketVendido', valor: 5, moeda: 'xyz' }, { k: 'marketVendido', valor: 7 }] }] });
    expect(evs.map((e) => e.kind === 'move' && e.money)).toEqual([{}, { gold: 7 }]);
  });
});

describe('F2 · trilha', () => {
  it('entrega congelado, com origem da confirmação e lote; assinante que lança não derruba os outros', () => {
    const trail = new FarmTrail();
    const got: [readonly MeasurementEvent[], unknown][] = [];
    trail.subscribe(() => { throw new Error('bug'); });
    trail.subscribe((evs, origin) => got.push([evs, origin]));
    trail.push({ generation: 1, seq: 1, receivedAt: T0, msg: { t: 'campo.init', huntSlug: FX_SLUGS.a } });
    expect(got[0][1]).toEqual({ batchId: '1:1', confirmation: 'echo' });
    expect(Object.isFrozen(got[0][0])).toBe(true);
    expect(Object.isFrozen(got[0][0][0])).toBe(true);
    expect(trail.faultCount).toBe(1);
  });

  it('a vista do contrato filtra uso e contador', () => {
    const trail = new FarmTrail();
    const only: FarmEvent[] = [];
    trail.contract().subscribe((evs) => only.push(...evs));
    trail.push({ generation: 1, seq: 1, receivedAt: T0, msg: { t: 'welcome', estado: baseEstado() }, estado: baseEstado() });
    trail.push({ generation: 1, seq: 2, receivedAt: T0, msg: { t: 'batalha', ev: [kill(), { k: 'bola', ballId: 1 }] } });
    expect(only.map((e) => e.kind)).toEqual(['state', 'arrival-confirmed', 'combat']);
  });

  it('desligar a assinatura para de entregar', () => {
    const trail = new FarmTrail();
    let n = 0;
    const off = trail.subscribe(() => { n++; });
    trail.push({ generation: 1, seq: 1, receivedAt: T0, msg: { t: 'campo.init', huntSlug: 'x' } });
    off();
    trail.push({ generation: 1, seq: 2, receivedAt: T0, msg: { t: 'campo.init', huntSlug: 'y' } });
    expect(n).toBe(1);
  });
});

describe('F2 · ws-client tapWire (socket de loopback)', () => {
  it('ordem do socket, geração por socket, sem reemitir batalha, queda marcada e tap desligável', async () => {
    const { WebSocketServer } = await import('ws');
    const { PokeIdleClient } = await import('../electron/pokeidle/ws-client');
    const wss = new WebSocketServer({ port: 0 });
    const port = (wss.address() as { port: number }).port;
    let conns = 0;
    wss.on('connection', (sock) => {
      conns++;
      sock.send(JSON.stringify({ t: 'welcome', estado: { huntSlug: FX_SLUGS.a, level: 80 } }));
      sock.send('{"t":"campo","x":1}');
      sock.send(JSON.stringify({ t: 'batalha', ev: [{ k: 'morte', quem: 'selvagem', xpTreinador: 5 }] }));
      sock.send(JSON.stringify({ t: 'campo.init', huntSlug: FX_SLUGS.b }));
      sock.send(JSON.stringify({ t: 'estado', estado: { level: 81 } }));
      sock.send('{"t":"vivo"}');
      if (conns === 1) setTimeout(() => sock.close(4000), 20);
    });
    let clock = T0;
    const c = new PokeIdleClient({ nick: 'n', token: 't', dispositivo: 'd', url: `ws://127.0.0.1:${port}`, now: () => ++clock });
    const wire: WsWireEntry[] = [];
    const battles: unknown[] = [];
    c.on('batalha', (m) => battles.push(m));
    const trail = new FarmTrail();
    const evs: MeasurementEvent[] = [];
    trail.subscribe((e) => evs.push(...e));
    const offTrail = attachTrail(c, trail);
    const off = c.tapWire((e) => { wire.push(e); });
    const second = new Promise<void>((res) => c.on('message', (m) => { if (m.t === 'vivo' && conns === 2) res(); }));
    c.start();
    await second;
    off();
    offTrail();
    c.stop();
    wss.close();
    const types = wire.map((e) => (e.status ? `#${e.status}` : String(e.msg!.t)));
    expect(types).toEqual(['welcome', 'batalha', 'campo.init', 'estado', '#disconnected', 'welcome', 'batalha', 'campo.init', 'estado']);
    expect(wire.map((e) => e.generation)).toEqual([1, 1, 1, 1, 1, 2, 2, 2, 2]);
    expect(wire.filter((e) => e.generation === 2).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(wire[3].estado).toMatchObject({ huntSlug: FX_SLUGS.a, level: 81 });
    expect(battles).toHaveLength(2);
    expect(evs.some((e) => e.kind === 'interrupt' && e.why === 'disconnect')).toBe(true);
    expect(c.generation).toBe(2);
  });
});

describe('F2 · MetricsTracker preservado', () => {
  it('mesma contagem de antes para abate, morte própria, wipe e safari', () => {
    const m = new MetricsTracker(T0);
    const out = m.ingestBattle({ ev: [kill(), { k: 'morte', quem: 'time', wipe: true }, { k: 'morte', safari: true }, { k: 'morte', lado: 'jogador' }] }, T0 + 1);
    expect(m.kills).toBe(1);
    expect(m.wipes).toBe(1);
    expect(m.goldTotal).toBe(50);
    expect(out.map((e) => e.kind)).toEqual(['wipe']);
  });
});
