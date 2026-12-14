// Ciclo do Mercado no runtime (Modo Leve) com cliente falso: preço pelas vendas reais, simulação sem envio.
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import type { AccountRecord } from '../shared/types';

const sent: Record<string, unknown>[] = [];
let client: (EventEmitter & { estado: Record<string, unknown>; catalogs: Record<string, unknown> }) | null = null;

vi.mock('../electron/pokeidle/ws-client', async () => {
  const { EventEmitter: EE } = await import('node:events');
  const { emptyEstado } = await import('../electron/pokeidle/protocol');
  class FakeClient extends EE {
    estado: Record<string, unknown> = { ...emptyEstado(), gold: 1_000_000, items: { 10: 2, 11: 1 } };
    catalogs: Record<string, unknown> = {
      itensNossos: [{ id: 10, name: 'Leaf Stone', category: 'stone', npcPrice: 500 }, { id: 11, name: 'Fire Stone', category: 'stone', npcPrice: 500 }],
      mercado: { catalogo: [{ id: 10 }, { id: 11 }], reanuncioMin: 30, precoMinGold: 10 },
    };
    isOnline = true;
    constructor() { super(); client = this as never; }
    start() {}
    stop() {}
    send(m: Record<string, unknown>) { sent.push(m); return true; }
  }
  return { PokeIdleClient: FakeClient };
});

const { AccountRuntime } = await import('../electron/runtime');

function setup(market: Partial<AccountRecord['market']> = {}) {
  let now = 1_796_971_181_000;
  const host = {
    persist: vi.fn(), createView: vi.fn(), attachView: vi.fn(), destroyView: vi.fn(), alert: vi.fn(),
    getStalledMinutes: () => 0,
    getPerformanceConfig: () => ({ fpsLimit: 30, ecoAfterMin: 0, lightAfterMin: 0, autoReloadMin: 0, reducedMotionVisual: false, ultraGameMode: false }),
    changed: vi.fn(), log: vi.fn(), now: () => now,
  };
  const record: AccountRecord = {
    id: 'a1', label: 'Ash', mode: 'light', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: 1,
    nick: 'ash', token: 'tok', dispositivo: 'dev',
    market: { enabled: true, dryRun: true, discountPct: 2, minSamples: 3, minProfitPct: 5, minGoldReserve: 0, maxSpendPerRun: 0, autoSellDrops: true, autoRestockSupplies: false, maxListingsPerDay: 10, maxSpendPerDay: 0, saleReserves: { 10: 0, 11: 0 }, ...market },
  };
  sent.length = 0;
  const rt = new AccountRuntime(record, host as never);
  rt.start();
  rt.tick(now); // agenda a primeira rodada (90 s depois de ficar online)
  const advance = (ms: number) => { now += ms; rt.tick(now); };
  const msgs = (t: string) => sent.filter((m) => m.t === t);
  const reply = (m: Record<string, unknown>) => client!.emit('message', m);
  return { rt, advance, msgs, reply, now: () => now, decisions: () => rt.decisions.map((d) => d.message) };
}

const asks = (itemId: number, prices: number[]) => ({ t: 'market', aba: 'item', itemId, moeda: 'gold', linhas: prices.map((p, i) => ({ id: i + 1, vendedor: `v${i}`, qtd: 1, preco: p, moeda: 'gold' })) });

describe('Mercado no Modo Leve', () => {
  it('pede anúncios e vendas reais; anuncia pela mediana das vendas, não pelos anúncios fora da curva (simulação)', () => {
    const t = setup();
    t.advance(91_000);
    expect(t.msgs('market.medias')).toHaveLength(1);
    expect(t.msgs('market.item').map((m) => m.itemId)).toEqual([10, 11]);
    const hist = t.msgs('market.historicoGlobal');
    expect(hist).toHaveLength(1); // só 1 sonda de vendas até o jogo confirmar que aceita o pedido
    expect(hist[0]).toMatchObject({ tipo: 'item', moeda: 'gold', busca: 'Leaf Stone', pagina: 0 });
    t.reply({ t: 'market', aba: 'medias', dias: 7, medias: { 10: { gold: { media: 93121, unidades: 40 } } } });
    t.reply(asks(10, [686000, 700000, 490000]));
    expect(t.decisions().some((d) => d.includes('Leaf Stone') && d.includes('anunciaria'))).toBe(false); // espera as vendas
    t.reply({ t: 'market', aba: 'historicoGlobal', seq: hist[0].seq, linhas: [
      { id: 1, tipo: 'item', itemId: 10, qtd: 1, bruto: 90000, moeda: 'gold', em: t.now() - 3_600_000 },
      { id: 2, tipo: 'item', itemId: 10, qtd: 2, bruto: 190000, moeda: 'gold', em: t.now() - 7_200_000 },
      { id: 3, tipo: 'item', itemId: 10, qtd: 1, bruto: 100000, moeda: 'gold', em: t.now() - 9_000_000 },
    ] });
    const msg = t.decisions().find((d) => d.includes('anunciaria Leaf Stone'))!;
    expect(msg).toMatch(/^\[simulação\] anunciaria Leaf Stone ×2 a 93100\/un \(nada enviado ao jogo\) — mediana de 3 vendas 95000/);
    expect(msg).toMatch(/liquidez em aquecimento \(2h de 168h cobertas, pelo menos 3 venda\(s\) em 7 dias\)/);
    expect(t.msgs('market.criar')).toHaveLength(0);
    expect(t.rt.toView().automation.status.market).toMatch(/^Simulação\. Simulação: anunciaria Leaf Stone ×2 a 93100\/un \(pelas vendas reais\)\. Nada foi enviado ao jogo\./);
  });

  it('sem resposta à consulta de vendas: segue pela média vendida e para de pedir', () => {
    const t = setup();
    t.advance(91_000);
    t.reply({ t: 'market', aba: 'medias', dias: 7, medias: { 10: { gold: { media: 93121, unidades: 40 } } } });
    t.reply(asks(10, [686000, 700000, 490000]));
    t.advance(21_000);
    expect(t.decisions().find((d) => d.includes('anunciaria Leaf Stone'))).toMatch(/a 91258\/un .*média vendida do jogo 93121/);
    expect(t.decisions().some((d) => d.includes('não respondeu à consulta de vendas'))).toBe(true);
    sent.length = 0;
    t.advance(10 * 60_000);
    expect(t.msgs('market.historicoGlobal')).toHaveLength(0);
    expect(t.msgs('market.item').length).toBeGreaterThan(0);
  });

  it('recusa do jogo à consulta de vendas: avalia na hora pela média e não insiste', () => {
    const t = setup();
    t.advance(91_000);
    t.reply({ t: 'market', aba: 'medias', dias: 7, medias: { 10: { gold: { media: 93121, unidades: 40 } } } });
    t.reply(asks(10, [686000, 700000, 490000]));
    client!.emit('erro', { chave: 'market.tipoInvalido', msg: 'tipo inválido' });
    expect(t.decisions().find((d) => d.includes('anunciaria Leaf Stone'))).toMatch(/média vendida do jogo/);
    expect(t.decisions().some((d) => d.includes('recusou a consulta de vendas'))).toBe(true);
  });

  it('com o jogo respondendo, pede vendas de mais de um item por rodada e respeita a rajada', () => {
    const t = setup();
    t.advance(91_000);
    const h = t.msgs('market.historicoGlobal')[0];
    t.reply({ t: 'market', aba: 'historicoGlobal', seq: h.seq, linhas: [] });
    t.reply(asks(10, [1000, 1000, 1000]));
    sent.length = 0;
    t.advance(10 * 60_000);
    // medias + 2 × (item + historico) = 5 ≤ rajada de 6; Leaf Stone já tem vendas frescas? não: 10 min < 30 min de cache
    expect(t.msgs('market.item').length + t.msgs('market.historicoGlobal').length + t.msgs('market.medias').length).toBeLessThanOrEqual(5);
    expect(t.msgs('market.historicoGlobal').map((m) => m.busca)).toEqual(['Fire Stone']);
  });
});

it('protects build materials until a reserve is set and respects locked stock', async () => {
  const { pickMarketDrops } = await import('../electron/market/planner');
  const state = { items: { 40: 12 }, automation: { itensPresos: { 40: 6 } } };
  const catalog = [{ id: '40', name: 'Earth Stone', category: 'stone', npcPrice: 0 }];
  const tradable = new Set(['40']);
  expect(pickMarketDrops(state, catalog, { limit: 1, tradable, reserves: {} })).toEqual([]);
  expect(pickMarketDrops(state, catalog, { limit: 1, tradable, reserves: { 40: 8 } })[0]?.qty).toBe(4);
  expect(pickMarketDrops(state, catalog, { limit: 1, tradable, reserves: { 40: 0 } })[0]?.qty).toBe(6);
});
