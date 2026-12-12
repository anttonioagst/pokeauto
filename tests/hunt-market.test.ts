import { describe, expect, it, vi } from 'vitest';
import { HUNT_CONFIRM_MS, HUNT_MAX_ATTEMPTS, HuntSwitcher, type HuntLock, describeGameError, huntLock, huntShortcutUrl, isHuntWaitError, parseGameError } from '../electron/pokeidle/hunt';
import {
  askSamples, evaluateDropSale, listingBlock, parseItemCatalog, parseMarketItemReply, parseMarketMedias, parseMarketRules, pickMarketDrops, supplyInputs,
} from '../electron/market/planner';
import type { EstadoState } from '../electron/pokeidle/protocol';

const est = (e: Record<string, unknown>): EstadoState => ({ pokemons: {}, dex: {}, ...e });

describe('huntLock (regra de avisoTrocaDeHuntBloqueada do app.js)', () => {
  it('trava de combate pelo centroLivreEm enquanto está numa hunt', () => {
    expect(huntLock(est({ huntSlug: 'bellsprout', centroLivreEm: 1500 }), 0, 1000)).toEqual({ ms: 500, reason: 'combate' });
    expect(huntLock(est({ huntSlug: 'bellsprout', centroLivreEm: 900 }), 0, 1000)).toEqual({ ms: 0, reason: null });
    expect(huntLock(est({ huntSlug: 'bellsprout', noCentro: true, centroLivreEm: 5000 }), 0, 1000).ms).toBe(0);
    expect(huntLock(est({ centroLivreEm: 5000 }), 0, 1000).ms).toBe(0); // fora de hunt não há trava de combate
  });
  it('trava de troca pelo trocaLivreEm do evento {k:"hunt"}', () => {
    expect(huntLock(est({ huntSlug: 'x' }), 11_000, 1000)).toEqual({ ms: 10_000, reason: 'troca' });
  });
});

describe('recusas do servidor', () => {
  it('lê {t:"erro", chave, params, msg} e traduz', () => {
    const e = parseGameError({ t: 'erro', chave: 'hunt.trocaEspera', params: { s: 7 } })!;
    expect(isHuntWaitError(e)).toBe(true);
    expect(describeGameError(e)).toBe('Troca de hunt em espera: libera em 7 s.');
    expect(describeGameError(parseGameError({ t: 'erro', chave: 'x.y', msg: 'Nível insuficiente' })!)).toBe('Nível insuficiente');
    expect(isHuntWaitError(parseGameError({ t: 'erro', chave: 'hunt.nivel' })!)).toBe(false);
    expect(parseGameError({ t: 'estado' })).toBeNull();
  });
  it('atalho de URL oficial', () => {
    expect(huntShortcutUrl('https://pokeidle.io/', 'pidgey')).toBe('https://pokeidle.io/app?hunt=pidgey');
  });
});

function switcher(lock: HuntLock = { ms: 0, reason: null }) {
  let t = 1_000_000;
  let current: string | null = 'bellsprout';
  let lk = lock;
  const sent: string[] = [];
  const logs: string[] = [];
  const sw = new HuntSwitcher({ send: (s) => { sent.push(s); return true; }, now: () => t, lock: () => lk, log: (_k, m) => logs.push(m) });
  return {
    sw, sent, logs,
    at: (dt: number) => { t += dt; sw.tick(current); },
    setLock: (l: HuntLock) => { lk = l; },
    arrive: (slug: string) => { current = slug; sw.onHuntChanged(slug); },
  };
}

describe('HuntSwitcher', () => {
  it('confirma só quando estado.huntSlug vira o slug pedido', () => {
    const h = switcher();
    expect(h.sw.request('pidgey', 'bellsprout').state).toBe('sent');
    expect(h.sent).toEqual(['pidgey']);
    h.at(1000);
    expect(h.sw.status?.state).toBe('sent');
    h.arrive('pidgey');
    expect(h.sw.status).toMatchObject({ state: 'confirmed', message: 'Hunt trocada para pidgey.' });
  });

  it('com trava de combate espera sem enviar e mostra o tempo; envia quando acaba', () => {
    const h = switcher({ ms: 4200, reason: 'combate' });
    const st = h.sw.request('pidgey', 'bellsprout');
    expect(st).toMatchObject({ state: 'waiting', message: 'Aguardando fim do combate (5s).' });
    expect(h.sent).toEqual([]);
    h.setLock({ ms: 0, reason: null });
    h.at(2000);
    expect(h.sent).toEqual([]);
    h.at(3000);
    expect(h.sent).toEqual(['pidgey']);
  });

  it('recusa de trava logo depois do envio reagenda pelo params.s; desiste após o teto de tentativas', () => {
    const h = switcher();
    h.sw.request('pidgey', 'bellsprout');
    for (let i = 1; i < HUNT_MAX_ATTEMPTS; i++) {
      expect(h.sw.onError({ chave: 'mapa.travaCombate', params: { s: 3 }, msg: '' })).toBe(true);
      expect(h.sw.status?.state).toBe('waiting');
      expect(h.sw.status?.message).toMatch(/^Aguardando fim do combate \(4s\)/);
      h.at(4000);
      expect(h.sent).toHaveLength(i + 1);
    }
    h.sw.onError({ chave: 'mapa.travaCombate', params: { s: 3 }, msg: '' });
    expect(h.sw.status).toMatchObject({ state: 'failed' });
    expect(h.sw.status?.message).toMatch(/Desisti após 5 tentativas/);
  });

  it('recusa que não é trava falha na hora; erro fora da janela não é atribuído', () => {
    const h = switcher();
    h.sw.request('pidgey', 'bellsprout');
    expect(h.sw.onError({ chave: 'hunt.nivel', params: {}, msg: 'Nível insuficiente' })).toBe(true);
    expect(h.sw.status).toMatchObject({ state: 'failed', message: 'Nível insuficiente' });
    const g = switcher();
    g.sw.request('pidgey', 'bellsprout');
    g.at(6000);
    expect(g.sw.onError({ chave: 'mapa.travaCombate', params: {}, msg: '' })).toBe(false);
  });

  it('sem confirmação em 12 s reenvia; já na hunt pedida confirma sem enviar', () => {
    const h = switcher();
    h.sw.request('pidgey', 'bellsprout');
    h.at(HUNT_CONFIRM_MS + 1);
    expect(h.sw.status?.state).toBe('waiting');
    h.at(1);
    expect(h.sent).toEqual(['pidgey', 'pidgey']);
    const g = switcher();
    expect(g.sw.request('bellsprout', 'bellsprout').state).toBe('confirmed');
    expect(g.sent).toEqual([]);
  });
});

describe('Autopilot respeita a trava de hunt', () => {
  it('switchHunt não envia hunt.select durante a trava', async () => {
    const { AutopilotEngine } = await import('../electron/autopilot/engine');
    const { MetricsTracker } = await import('../electron/pokeidle/protocol');
    const send = vi.fn(() => true);
    let lock = { ms: 3000, reason: 'combate' as const };
    const eng = new AutopilotEngine(
      { send, now: () => 1e12, getEstado: () => est({}), getCatalogs: () => ({}), metrics: new MetricsTracker(), log: () => undefined, huntLock: () => lock },
      { mode: 'manual' } as never,
    );
    const sw = (eng as unknown as { switchHunt(s: string, r: string): boolean }).switchHunt.bind(eng);
    (eng as unknown as { cfg: { cooldownSec: number } }).cfg = { cooldownSec: 0 } as never;
    expect(sw('pidgey', 'teste')).toBe(false);
    expect(send).not.toHaveBeenCalled();
    lock = { ms: 0, reason: null as never };
    expect(sw('pidgey', 'teste')).toBe(true);
    expect(send).toHaveBeenCalledWith({ t: 'hunt.select', slug: 'pidgey' });
  });
});

describe('mercado: formatos do app.js (receberMercado)', () => {
  it('aba item: anúncios por unidade, sem os seus', () => {
    const r = parseMarketItemReply({ t: 'market', aba: 'item', itemId: 42, moeda: 'gold', linhas: [
      { id: 1, vendedor: 'Fulano', qtd: 3, preco: 1000, moeda: 'gold' },
      { id: 2, vendedor: 'Eu', qtd: 1, preco: 10, moeda: 'gold' },
      { id: 3, vendedor: 'X', qtd: 1, preco: 0 },
      { id: 4, vendedor: 'Y', qtd: 1, preco: 900, moeda: 'orb' },
      { id: 5, vendedor: 'Z', qtd: 2, preco: 1100 },
    ] })!;
    expect(r).toMatchObject({ itemId: '42', currency: 'gold' });
    expect(askSamples(r, 'eu')).toEqual([1000, 1100]);
    expect(parseMarketItemReply({ t: 'market', aba: 'vitrine' })).toBeNull();
  });
  it('aba medias: média e unidades por moeda', () => {
    const m = parseMarketMedias({ t: 'market', aba: 'medias', dias: 7, medias: { 42: { gold: { media: 950, unidades: 12 } }, 7: { orb: { media: 0 } } } }, 5)!;
    expect(m).toEqual({ at: 5, days: 7, items: { 42: { gold: { avg: 950, units: 12 } } } });
  });
  it('anúncios fora da curva não seguram: o preço sai da média vendida; abaixo do mínimo do mercado vai ao NPC', () => {
    const base = { itemId: '42', name: 'Fire Stone', qty: 2, npcPrice: 100, marketPrices: [3000, 3100, 2900], currency: 'gold' as const, discountPct: 2, minProfitPct: 5, minSamples: 3 };
    expect(evaluateDropSale({ ...base, referencePrice: 1000 })).toMatchObject({ action: 'sell', source: 'average', unitPrice: 980 });
    expect(evaluateDropSale({ ...base, referencePrice: 2500 })).toMatchObject({ action: 'sell', unitPrice: 2450 });
    expect(evaluateDropSale({ ...base })).toMatchObject({ action: 'sell', source: 'asks', unitPrice: 2940 });
    expect(evaluateDropSale({ ...base, minUnitPrice: 5000 }).action).toBe('npc');
  });
  it('vendas confirmadas valem mais que a média e que os anúncios', () => {
    const base = { itemId: '42', name: 'Leaf Stone', qty: 2, npcPrice: 100, marketPrices: [686000, 700000, 490000], currency: 'gold' as const, discountPct: 2, minProfitPct: 5, minSamples: 3 };
    const d = evaluateDropSale({ ...base, referencePrice: 93121, soldPrices: [90000, 95000, 100000, 80000] });
    expect(d).toMatchObject({ action: 'sell', source: 'sales', medianPrice: 92500, unitPrice: 90650 });
    // poucas vendas: cai para a média vendida
    expect(evaluateDropSale({ ...base, referencePrice: 93121, soldPrices: [90000] })).toMatchObject({ source: 'average', unitPrice: 91258 });
    // média com poucas unidades vendidas não serve; só anúncios sobram
    expect(evaluateDropSale({ ...base, referencePrice: 93121, referenceUnits: 1 })).toMatchObject({ source: 'asks' });
  });
  it('backtest com acerto baixo segura; amostra pequena não decide', () => {
    const base = { itemId: '42', name: 'Leaf Stone', qty: 1, npcPrice: 100, marketPrices: [], currency: 'gold' as const, discountPct: 2, minProfitPct: 5, minSamples: 3, soldPrices: [1000, 1000, 1000] };
    expect(evaluateDropSale({ ...base, backtest: { accuracyPct: 30, evaluated: 12, reliable: true } })).toMatchObject({ action: 'hold' });
    expect(evaluateDropSale({ ...base, backtest: { accuracyPct: 30, evaluated: 4, reliable: false } }).action).toBe('sell');
    expect(evaluateDropSale({ ...base, backtest: { accuracyPct: 80, evaluated: 12, reliable: true } }).reason).toMatch(/backtest 80% em 12/);
  });
});

describe('mercado: seleção de itens e regras', () => {
  const catalog = parseItemCatalog([
    { id: 1, name: 'Potion', category: 'heal', npcPrice: 50 },
    { id: 2, name: 'Super Potion', category: 'heal', npcPrice: 120 },
    { id: 3, name: 'Revive', category: 'revive', npcPrice: 300 },
    { id: 10, name: 'Fire Stone', category: 'stone', npcPrice: 500 },
    { id: 11, name: 'Bug Wing', category: 'loot', npcPrice: 20 },
    { id: 12, name: 'Boss Token', category: 'loot', npcPrice: 0 },
    { id: 'x' },
  ]);
  it('só negociáveis, sem insumos e sem os travados pela automação', () => {
    const estado = { items: { 1: 99, 3: 5, 10: 4, 11: 500, 12: 2 }, automation: { itensPresos: { 10: 1 } } };
    const tradable = parseMarketRules({ catalogo: [{ id: 10 }, { id: 12 }], reanuncioMin: 30, precoMinGold: 10 }).tradable!;
    expect(pickMarketDrops(estado, catalog, { limit: 5, tradable }).map((d) => [d.name, d.qty])).toEqual([['Fire Stone', 3], ['Boss Token', 2]]);
    expect(pickMarketDrops(estado, catalog, { limit: 5 }).map((d) => d.name)).toContain('Bug Wing'); // sem catálogo do mercado, o runtime não chama
  });
  it('1 anúncio por item, 30 min para re-anunciar, teto de 20', () => {
    const rules = parseMarketRules({ catalogo: [{ id: 1 }], reanuncioMin: 30 });
    const listed = new Map<string, number>([['10', 0]]);
    expect(listingBlock(listed, '10', 29 * 60_000, rules)).toMatch(/1 anúncio por item/);
    expect(listingBlock(listed, '10', 31 * 60_000, rules)).toBeNull();
    const many = new Map(Array.from({ length: 20 }, (_, i) => [String(100 + i), 1000] as [string, number]));
    expect(listingBlock(many, '10', 2000, rules)).toMatch(/limite de 20/);
    expect(parseMarketRules(null)).toMatchObject({ tradable: null, relistMin: 30 });
  });
  it('insumos: poção/revive mais barata com o estoque somado', () => {
    const s = supplyInputs({ items: { 1: 3, 2: 4, 3: 1 } }, catalog, { minPotions: 20, minRevives: 5, qty: 50 });
    expect(s).toEqual([
      { id: '1', name: 'Potion (poções)', kind: 'item', current: 7, min: 20, buyQty: 50, unitCost: 50 },
      { id: '3', name: 'Revive (revives)', kind: 'item', current: 1, min: 5, buyQty: 50, unitCost: 300 },
    ]);
  });
});

describe('resets da wiki (ObjectivesPanel)', () => {
  it('passe 03:00 UTC, raid segunda 23:00 UTC, showdown quarta 23:00 UTC', async () => {
    const { GAME_RESETS, nextUtcAt } = await import('../src/components/ObjectivesPanel');
    const now = Date.UTC(2026, 11, 11, 4, 0); // sexta 01:00 BRT
    expect(new Date(nextUtcAt(now, 3)).toISOString()).toBe('2026-12-12T03:00:00.000Z');
    const [passe, raid, showdown] = GAME_RESETS.map((r) => new Date(r.next(now)).toISOString());
    expect(passe).toBe('2026-12-12T03:00:00.000Z');
    expect(raid).toBe('2026-12-14T23:00:00.000Z'); // segunda 20:00 BRT
    expect(showdown).toBe('2026-12-16T23:00:00.000Z'); // quarta 20:00 BRT
    expect(nextUtcAt(Date.UTC(2026, 11, 14, 23, 0), 23, 1)).toBe(Date.UTC(2026, 11, 21, 23, 0)); // no instante exato vai para a próxima
  });
});
