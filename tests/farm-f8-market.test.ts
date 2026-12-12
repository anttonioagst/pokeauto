import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DropProjection, FarmView, PriceEvidence } from '../shared/farm';
import { unavailable } from '../shared/farm';
import type { AccountView } from '../shared/types';
import { FarmMoves } from '../src/components/ActivityView';
import { MarketFarmPanel } from '../src/components/farm-market';
import {
  bossView, evidenceForAsset, evidenceState, fitText, groupPrices, lotNet, nameBook, panelState, projectionBasis, retainedPct,
} from '../src/components/farm-market/model';
import { CaptureRow, DropRow, originOf } from '../src/components/TrainerCard';
import {
  FX_ITEM, FX_SPECIES, T0, makeBossNoOdds, makeDropRules, makeFarmView, makeLegacyMarketWorth, makePrices, makeProjections, makeZeroPrice, lot,
} from './farm-f1-fixtures';

// useGameData usa useSyncExternalStore sem snapshot de servidor e busca JSON: nos testes estáticos entra um catálogo vazio.
vi.mock('../src/lib/gameIcons', async (orig) => {
  const m = await orig<typeof import('../src/lib/gameIcons')>();
  const empty = { itemIconByName: new Map(), itemIconById: new Map(), looktypeByName: new Map(), typesByName: new Map(), typesById: new Map(), atlas: null };
  return { ...m, useGameData: () => empty, loadGameData: () => {} };
});

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const priceOf = (i: number): PriceEvidence => makePrices()[i];
const account = (farm?: FarmView, extra: Partial<AccountView> = {}): Pick<AccountView, 'automation' | 'recentDrops' | 'recentCaptures' | 'farm'> =>
  ({ automation: { marketItems: [{ id: String(FX_ITEM.drop), name: 'Pedra do Fx' }, { id: String(FX_ITEM.stone), name: 'Pedra Rara Fx' }] } as AccountView['automation'], farm, ...extra });

describe('F8a · cenários de aceite do Mercado', () => {
  it('anúncio isolado: só anúncio, sem preço e sem prazo de venda inventado', () => {
    const ask = priceOf(3);
    expect(evidenceState(ask)).toMatchObject({ kind: 'ask-only', label: 'Só anúncio' });
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [ask] }) }));
    expect(out).toContain('Só anúncio');
    expect(out).toContain('não é preço de venda');
    expect(out).toContain('Nenhuma venda confirmada comparável');
    expect(out).toContain('Prazo de venda indisponível');
    // Anúncio com venda correlacionada ausente (sem 'no-link') nunca ganha prazo.
    const withSales = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [priceOf(0)] }) }));
    expect(withSales).not.toContain('Prazo de venda');
  });

  it('valor zero medido é diferente de desconhecido', () => {
    const zero = makeZeroPrice();
    expect(evidenceState(zero)).toMatchObject({ kind: 'zero', label: 'Zero medido' });
    expect(retainedPct(zero)).toBeNull();
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [zero] }) }));
    expect(out).toContain('Zero medido');
    expect(out).toMatch(/Mediana ponderada<\/dt><dd[^>]*>.*?<span class="pa-num">0<\/span>/);
    // Custos nulos viram "custo desconhecido", nunca 0.
    expect(out).toContain('custo desconhecido');
  });

  it('preço antigo fica marcado e preserva idade e cobertura', () => {
    const old: PriceEvidence = { ...priceOf(0), status: 'partial', gap: 'stale-price', ageMs: 100 * 3_600_000, quartiles: { q1: null, median: 1_100, q3: null }, uncertainty: { low: null, high: null, quality: 'low' } };
    expect(evidenceState(old).label).toBe('Preço antigo');
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [old] }) }));
    expect(out).toContain('Preço antigo');
    expect(out).toContain('há 4 d');
    expect(out).toContain('cobertura 80%');
  });

  it('duas moedas simultâneas ficam lado a lado, sem soma e sem repetir o item', () => {
    const prices = [...makePrices().slice(0, 2), { ...makePrices()[0], sales: { ...makePrices()[0].sales, n: 2 } }];
    const groups = groupPrices(prices);
    expect(groups).toHaveLength(1);
    expect(groups[0].byCurrency.map((p) => p.currency)).toEqual(['gold', 'orb']);
    expect(groups[0].duplicates).toBe(1);
    // A leitura repetida de Coins mantém a mais completa (8 vendas), não a de 2.
    expect(groups[0].byCurrency[0].sales.n).toBe(8);
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices }) }));
    expect(out.match(/data-asset="item:7001"/g)).toHaveLength(1);
    expect(out).toContain('data-currency="gold"');
    expect(out).toContain('data-currency="orb"');
    expect(out).toContain('sem soma');
  });

  it('evolução em Coins e venda em Gemas: o custo vai à própria moeda, fora do líquido', () => {
    const p = { ...priceOf(2), costs: { listing: 3, evolution: 12_000, mega: null }, costCurrency: { evolution: 'gold' as const } };
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [p] }) }));
    expect(out).toContain('em Coins, fora do líquido em Gemas');
    expect(out).toContain('Pokémon 9101');
    expect(out).toContain('relaxado: nível');
    expect(out).toContain('Shiny');
  });

  it('tabela parcial (sem preços) e leitura parcial têm estado próprio', () => {
    const partial = makeFarmView('partial');
    expect(panelState(partial)).toMatchObject({ kind: 'ok', partial: true });
    const out = html(createElement(MarketFarmPanel, { account: account(partial) }));
    expect(out).toContain('Leitura parcial');
    expect(out).toContain('Nenhum preço lido');
    expect(out).toContain('Sem cenário de boss');
    const mid = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [priceOf(0), { ...priceOf(1), status: 'partial', gap: 'ambiguous-interval' }] }) }));
    expect(mid).toContain('Semana incompleta');
  });

  it('sem campo, indisponível e aquecendo não inventam número', () => {
    expect(html(createElement(MarketFarmPanel, { account: account(undefined) }))).toContain('ainda não disponível');
    const un = { ...makeFarmView('unavailable'), prices: [], projections: [], boss: [] };
    expect(html(createElement(MarketFarmPanel, { account: account(un) }))).toContain('Leitura do farm indisponível');
    const warm = { ...makeFarmView('warming'), prices: [], projections: [], boss: [] };
    expect(html(createElement(MarketFarmPanel, { account: account(warm) }))).toContain('Aquecendo a leitura');
    const stale = { ...makeFarmView('ready'), stale: true, asOf: T0 };
    expect(html(createElement(MarketFarmPanel, { account: account(stale) }))).toContain('Último retrato');
  });

  it('sem odds: boss mantém observado e custo de oportunidade, sem prêmio esperado', () => {
    const out = html(createElement(MarketFarmPanel, { account: account(makeFarmView('ready')) }));
    expect(out).toContain('Cenário informativo · não executa nada');
    expect(out).toContain('sem odds confiáveis');
    expect(out).toContain('não calculável');
    expect(out).toContain('Rotação do boss não confirmada');
    expect(out).toContain('edição sem vínculo');
    expect(out).toContain('Vender tokens');
    expect(out).toContain('Usar em boss');
    expect(out).toContain('Bronze Boss Token');
  });

  it('sem estoque e estoque desconhecido são mensagens diferentes', () => {
    const none = { ...makeBossNoOdds(), quantity: 0 };
    const unk = { ...makeBossNoOdds(), quantity: null };
    expect(bossView(none, { qty: null, budget: {} }).stock).toBe('none');
    expect(bossView(unk, { qty: null, budget: {} }).stock).toBe('unknown');
    expect(html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), boss: [none] }) }))).toContain('Sem tokens em estoque');
    expect(html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), boss: [unk] }) }))).toContain('Estoque de tokens não informado');
  });
});

describe('F8a · lotes e orçamento locais', () => {
  it('só lotes declarados: quantidade sem lote não extrapola o líquido de outro', () => {
    const s = makeBossNoOdds();
    expect(bossView(s, { qty: 2, budget: {} }).lot?.net).toEqual({ gold: 108_000, orb: 1_780 });
    const v = bossView(s, { qty: 5, budget: {} });
    expect(v.lot).toBeNull();
    expect(v.noLotForQty).toBe(true);
    expect(v.forgone).toBeNull();
    expect(v.qtyOptions).toEqual([1, 2]);
  });

  it('diferencial só com odds conhecidas e para a quantidade do DTO', () => {
    const known = { ...makeBossNoOdds(), odds: 'known' as const, quantity: 2, differential: { gold: { ...unavailable('gold', 'no-odds'), value: -4_000, status: 'estimated' as const } } };
    expect(bossView(known, { qty: 2, budget: {} }).differentialShown).toBe(true);
    expect(bossView(known, { qty: 1, budget: {} }).differentialShown).toBe(false);
    expect(bossView(makeBossNoOdds(), { qty: 2, budget: {} }).differentialShown).toBe(false);
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), boss: [known] }) }));
    expect(out).toContain('Diferencial contra vender');
    expect(out).toContain('Prêmio líquido esperado');
  });

  it('orçamento por moeda: zero, estourado, sem orçamento e custo desconhecido', () => {
    const s = { ...makeBossNoOdds(), sellOptions: [lot(1, { gold: 100 }, { gold: 50 }), lot(2, { gold: 200 }, { orb: 5 }), lot(3, { gold: 300 }, { gold: null })] };
    expect(fitText(bossView(s, { qty: 1, budget: { gold: 100 } }).fit!).text).toBe('Cabe no orçamento');
    expect(fitText(bossView(s, { qty: 1, budget: { gold: 10 } }).fit!).text).toContain('Acima do orçamento em Coins');
    expect(fitText(bossView(s, { qty: 1, budget: { gold: 0 } }).fit!).text).toContain('Orçamento zero em Coins');
    // Custo em Gemas com orçamento só em Coins: moedas incompatíveis, não "cabe".
    expect(fitText(bossView(s, { qty: 2, budget: { gold: 999 } }).fit!).text).toContain('Sem orçamento declarado em Gemas');
    expect(fitText(bossView(s, { qty: 3, budget: { gold: 999 } }).fit!).text).toContain('Custo desconhecido em Coins');
  });

  it('lote do preço é o declarado, nunca recalculado', () => {
    expect(lotNet(priceOf(0))).toEqual({ qty: 1, net: 935 });
    expect(lotNet({ ...priceOf(0), net: { unit: 935, lotQty: null, lot: null } })).toBeNull();
    const five: PriceEvidence = { ...priceOf(0), net: { unit: 935, lotQty: 5, lot: 4_600 } };
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), prices: [five] }) }));
    expect(out).toContain('Líquido do lote de 5');
    expect(out).toContain('4.600');
  });
});

describe('F8a · projeções', () => {
  it('mostra a base (abates × chance × quantidade) e separa esperado de observado', () => {
    const [p] = makeProjections();
    const b = projectionBasis(p);
    expect(b).toMatchObject({ verifiable: true, kills: 600, chance: 0.01, qty: 1, chanceKind: 'base', applied: ['degrau ×2', 'Loot ×1,5'], notApplied: [] });
    const adjusted: DropProjection = { ...p, itemId: FX_ITEM.stone, rule: makeDropRules()[1] };
    expect(projectionBasis(adjusted)).toMatchObject({ chanceKind: 'adjusted', applied: [], notApplied: ['degrau ×2 (já na chance)'] });
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), projections: [p, adjusted] }) }));
    expect(out).toContain('Esperado (longo prazo)');
    expect(out).toContain('Observado nesta sessão');
    expect(out).toContain('zero observado, não é falta de dado');
    expect(out).toContain('(base)');
    expect(out).toContain('(já ajustada)');
    expect(out).toContain('degrau ×2 (já na chance)');
    expect(out).toContain('Líquido esperado em Coins');
    expect(out).not.toContain('Líquido esperado em Gemas');
  });

  it('sem odds ou sem catálogo a projeção fica só no observado', () => {
    const noOdds: DropProjection = { ...makeProjections()[0], itemId: FX_ITEM.bossToken, expected: unavailable('units/h', 'no-odds'), rule: { ...makeProjections()[0].rule!, chance: null, chanceKind: 'unknown' } };
    expect(projectionBasis(noOdds)).toMatchObject({ verifiable: false, why: 'Sem odds: o multiplicador não vira probabilidade' });
    const noRule: DropProjection = { ...noOdds, rule: null, gap: 'no-catalog' };
    expect(projectionBasis(noRule).why).toBe('Sem regra de drop no catálogo');
    const out = html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), projections: [noOdds, noRule] }) }));
    expect(out).toContain('Sem base verificável');
    expect(out).toContain('Fica só o observado');
    expect(html(createElement(MarketFarmPanel, { account: account({ ...makeFarmView('ready'), projections: [] }) }))).toContain('Sem projeção de drops');
  });
});

describe('F8a · feed normal e tooltip', () => {
  const detail = priceOf(0);
  const drop = { ts: T0, itemId: FX_ITEM.drop, name: 'Pedra do Fx', qty: 3, market: { worth: true, gold: 1_100, coins: 1_100, detail } };
  const cap = { ts: T0, speciesId: FX_SPECIES.target, name: 'Alvo Fx', level: 50, shiny: true, grade: 8, gradeSource: 'server', gradeLabel: 'ótimo', market: { worth: true, gems: 501, detail: priceOf(2) } };

  it('tooltip informa a origem correta (vendas, só anúncio, sem venda)', () => {
    expect(originOf(drop.market)).toContain('8 venda(s) confirmada(s) em 7 d');
    expect(originOf({ worth: true, detail: priceOf(3) })).toBe('origem: só anúncio, sem venda confirmada');
    expect(originOf({ worth: true, detail: { ...priceOf(3), ask: null } })).toBe('origem: sem venda confirmada');
    expect(originOf(makeLegacyMarketWorth())).toBeNull();
    expect(originOf({ worth: true, detail: makeZeroPrice() })).toContain('mediana zero medida');
  });

  it('linha do drop ganha a evidência por moeda da própria conta; sem farm nada muda', () => {
    const farm = makeFarmView('ready');
    const withFarm = html(createElement(DropRow, { d: drop as never, now: T0, farm }));
    expect(withFarm).toContain('Evidência de preço');
    expect(withFarm).toContain('data-currency="gold"');
    expect(withFarm).toContain('data-currency="orb"');
    const legacy = html(createElement(DropRow, { d: { ...drop, market: makeLegacyMarketWorth() } as never, now: T0 }));
    expect(legacy).not.toContain('Evidência de preço');
    expect(legacy).toContain('confiança média');
  });

  it('captura shiny em Gemas não mistura Coins e usa o ativo Pokémon', () => {
    const out = html(createElement(CaptureRow, { c: cap as never, now: T0, farm: makeFarmView('ready') }));
    expect(out).toContain('Evidência de preço');
    const list = evidenceForAsset(makeFarmView('ready'), cap.market.detail, { kind: 'pokemon', id: FX_SPECIES.target });
    expect(list.map((p) => p.currency)).toEqual(['orb']);
  });

  it('conta A não vaza evidência para a conta B', () => {
    const a = makeFarmView('ready', 'fx-main');
    const itemFor = (farm?: FarmView) => evidenceForAsset(farm, undefined, { kind: 'item', id: FX_ITEM.drop }).length;
    expect(itemFor(a)).toBe(2);
    expect(itemFor(undefined)).toBe(0);
    expect(itemFor({ ...makeFarmView('ready', 'fx-alt1'), prices: [] })).toBe(0);
  });
});

describe('F8a · Atividade', () => {
  it('mostra vendas por moeda e drops da leitura, sem somar moedas nem contas', () => {
    const base = makeFarmView('ready');
    const a = { id: 'a', label: 'Principal', automation: { marketItems: [] }, farm: { ...base, current: { ...base.current!, sales: { gold: 5_000, orb: 40 }, drops: [{ itemId: FX_ITEM.drop, qty: 4, by: 'event' as const }] } } } as unknown as AccountView;
    const b = { id: 'b', label: 'Segunda', automation: { marketItems: [] } } as unknown as AccountView;
    const out = html(createElement(FarmMoves, { accounts: [a, b] }));
    expect(out).toContain('Principal');
    expect(out).not.toContain('Segunda');
    expect(out).toContain('5.000');
    expect(out).toContain('alt="Gemas"');
    expect(out).toContain('Item 7001');
    expect(out).toContain('Não soma contas nem moedas');
    expect(html(createElement(FarmMoves, { accounts: [b] }))).toBe('');
  });
});

describe('F8a · nenhum controle de cenário toca a ponte', () => {
  const dir = path.join(__dirname, '..', 'src', 'components', 'farm-market');
  const files = fs.readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f));
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => { delete g.window; });

  it('renderizar com uma ponte que explode não a acessa', () => {
    let touched = 0;
    g.window = new Proxy({}, { get() { touched++; throw new Error('ponte acessada'); } });
    html(createElement(MarketFarmPanel, { account: account(makeFarmView('ready')) }));
    expect(touched).toBe(0);
  });

  it('o código do painel não referencia a ponte, IPC, compra, venda, anúncio ou inscrição', () => {
    for (const f of files) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/window\.pokeauto|pokeauto\b|ipcRenderer|\bapi\.|useApi|\.invoke\(|fetch\(|comprarLote|market\.(set|buy|sell|list)|autopilot\.|sniper\./);
      expect(src, f).not.toMatch(/from ['"][^'"]*(electron|\/store)['"]/);
    }
  });

  it('os únicos handlers do painel mexem em estado local (quantidade e orçamento)', () => {
    const boss = fs.readFileSync(path.join(dir, 'Boss.tsx'), 'utf8');
    const handlers = [...boss.matchAll(/on(Click|Change)=\{([^}]*)\}/g)].map((m) => m[2]);
    expect(handlers.length).toBeGreaterThan(0);
    for (const h of handlers) expect(h).toMatch(/setQty|setBudgetFor/);
    for (const f of files.filter((x) => x !== 'Boss.tsx')) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toMatch(/onClick|onChange|onSubmit/);
  });

  it('nameBook e panelState tolerantes a conta antiga', () => {
    expect(nameBook(undefined).item(5)).toBe('Item 5');
    expect(nameBook(undefined).item(70000)).toBe('Bronze Boss Token');
    expect(panelState(undefined).kind).toBe('no-farm');
  });
});
