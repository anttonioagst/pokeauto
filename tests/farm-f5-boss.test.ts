import { describe, expect, it } from 'vitest';
import { FARM_LIMITS, measured } from '../shared/farm';
import type { CompareBoss } from '../shared/farm';
import { BRONZE_BOSS_TOKEN_ID, bossEditionKey, compareBoss, compareBossDetailed } from '../electron/farm/projections';
import type { BossOdds, CompareBossInputF5 } from '../electron/farm/projections';
import { HOUR, MIN, T0, makeBossObservations, makeMarketRules } from './farm-f1-fixtures';
import { TOKEN, deepFreeze, itemPrice, makeFakeNetForLot } from './farm-f5-helpers';

/** 2026-12-11 18:00 BRT = 21:00Z. */
const SIX_PM_BRT = Date.UTC(2026, 11, 11, 21, 0, 0);
const PRIZE = { tm: 7201, z: 7202, mega: 7203, ticket: 7204 };

function input(over: Partial<CompareBossInputF5> = {}): CompareBossInputF5 {
  return {
    tokenItemId: TOKEN, quantity: 2, observed: makeBossObservations(), nowServerTs: SIX_PM_BRT,
    prices: [itemPrice(TOKEN, 'gold', 55_000), itemPrice(TOKEN, 'orb', 900)], netForLot: makeFakeNetForLot().fn,
    marketRules: makeMarketRules(), ...over,
  };
}

const odds = (over: Partial<BossOdds> = {}): BossOdds => ({
  source: 'catalog', bossLevel: 650, version: 'fx-odds-v1',
  entries: [{ itemId: PRIZE.tm, kind: 'tm-aoe', chance: 0.5, qtyPerSuccess: 1 }], ...over,
});

describe('F5 · edição sazonal às 18h BRT pela hora do servidor', () => {
  it('17h59 ainda é a edição da véspera; 18h00 abre a do dia', () => {
    expect(bossEditionKey(SIX_PM_BRT - MIN)).toBe('2026-12-10@18h');
    expect(bossEditionKey(SIX_PM_BRT)).toBe('2026-12-11@18h');
    expect(bossEditionKey(Number.NaN)).toBeNull();
  });

  it('o cenário atual usa a chave da hora do servidor', () => {
    expect(compareBossDetailed(input({ nowServerTs: SIX_PM_BRT - MIN }))[0].editionKey).toBe('2026-12-10@18h');
    expect(compareBossDetailed(input())[0].editionKey).toBe('2026-12-11@18h');
  });
});

describe('F5 · venda versus boss sem odds', () => {
  it('mantém só observado e a alternativa de venda, por moeda e sem somar', () => {
    const [cur, ...hist] = compareBossDetailed(input());
    expect(cur.current).toBe(true);
    expect(cur.odds).toBe('unknown');
    expect(cur.gap).toBe('no-odds');
    expect(cur.expectedNet.gold).toMatchObject({ value: null, gap: 'no-odds' });
    expect(cur.differential.orb).toMatchObject({ value: null, gap: 'no-odds' });
    // Venda do lote de 2: 110.000 − floor(16.500) = 93.500; Gemas 1.800 − ceil(270) = 1.530.
    expect(cur.forgoneSale).toEqual({ gold: 93_500, orb: 1_530 });
    expect(cur.sellOptions.map((o) => o.qty)).toEqual([1, 2]);
    expect(cur.sellOptions[1].net).toEqual({ gold: 93_500, orb: 1_530 });
    expect(cur.rotation).toBe('unknown');
    expect(cur.notes).toContain('rotação de bosses não confirmada');
    // Observações viram histórico; a sem vínculo fica sem edição e nunca entra no grupo atual.
    expect(cur.observed).toEqual([]);
    expect(hist.map((h) => h.editionKey).sort()).toEqual(['2026-12-11@18h', null].sort());
    expect(hist.every((h) => h.odds === 'unknown' && h.current === false)).toBe(true);
  });

  it('observado abundante não vira odds (sem derivar de relatos)', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ editionKey: '2026-12-11@18h', bossLevel: 650, at: SIX_PM_BRT + i, drops: [{ itemId: PRIZE.tm, qty: 1, by: 'event' as const }], tokensObserved: 1 }));
    const res = compareBossDetailed(input({ observed: many }));
    expect(res.every((s) => s.odds === 'unknown')).toBe(true);
    expect(res[0].expectedNet.gold!.value).toBeNull();
  });

  it('token sem preço: só quantidade, nenhum lote inventado', () => {
    const [cur] = compareBossDetailed(input({ prices: [] }));
    expect(cur.sellOptions).toEqual([]);
    expect(cur.quantity).toBe(2);
    expect(cur.forgoneSale).toEqual({ gold: null });
    expect(cur.notes.join(' ')).toContain('token sem preço');
  });

  it('quantidade não escolhida não gera lote', () => {
    const [cur] = compareBossDetailed(input({ quantity: null, odds: odds(), tokensPerUse: 1 }));
    expect(cur.quantity).toBeNull();
    expect(cur.sellOptions).toEqual([]);
    expect(cur.gap).toBe('invalid-input');
  });
});

describe('F5 · uso em boss com odds confiáveis', () => {
  const prizePrices = [itemPrice(PRIZE.tm, 'gold', 100_000), itemPrice(PRIZE.tm, 'orb', 2_000)];
  const base = () => input({
    odds: odds(), tokensPerUse: 1, minutesPerUse: 10, eligibility: { eligible: true },
    prices: [itemPrice(TOKEN, 'gold', 55_000), itemPrice(TOKEN, 'orb', 900), ...prizePrices], prizeLotQty: { [PRIZE.tm]: 1 },
    farmNetPerHour: { gold: measured(30_000, 'gold/h') },
  });

  it('drops líquidos menos extras e diferencial contra venda sacrificada uma vez', () => {
    const [cur] = compareBossDetailed({ ...base(), extrasPerUse: { gold: 1_000 } });
    // Prêmio: 100.000 − 15.000 = 85.000 × 0,5 = 42.500 por entrada; 2 entradas − extras 2.000 = 83.000.
    expect(cur.expectedNet.gold!.value).toBeCloseTo(83_000, 6);
    expect(cur.differential.gold!.value).toBeCloseTo(83_000 - 93_500, 6);
    // Gemas: 2.000 − 300 = 1.700 × 0,5 × 2 = 1.700; sem extra em Gemas.
    expect(cur.expectedNet.orb!.value).toBeCloseTo(1_700, 6);
    expect(cur.differential.orb!.value).toBeCloseTo(1_700 - 1_530, 6);
    expect(cur.usesPossible).toBe(2);
    expect(cur.tokensConsumed).toBe(2);
    expect(cur.odds).toBe('known');
    expect(cur.oddsSource).toBe('catalog');
  });

  it('tempo e custo de oportunidade à parte, sem descontar do diferencial', () => {
    const [cur] = compareBossDetailed(base());
    expect(cur.opportunityCostMs).toBe(20 * MIN);
    expect(cur.opportunityCost.gold!.value).toBeCloseTo(10_000, 6);
    expect(cur.differential.gold!.value).toBeCloseTo(85_000 - 93_500, 6);
  });

  it('extra desconhecido, inelegível, tokens insuficientes e odds manuais', () => {
    expect(compareBossDetailed({ ...base(), extrasPerUse: { gold: null } })[0].expectedNet.gold!.gap).toBe('unknown-cost');
    const inel = compareBossDetailed({ ...base(), eligibility: { eligible: false, reason: 'nível abaixo do exigido' } })[0];
    expect(inel.gap).toBe('below-requirement');
    expect(inel.forgoneSale.gold).toBe(93_500);
    const short = compareBossDetailed({ ...base(), tokensPerUse: 3 })[0];
    expect(short.usesPossible).toBe(0);
    expect(short.gap).toBe('below-requirement');
    const manual = compareBossDetailed({ ...base(), odds: odds({ source: 'manual' }) })[0];
    expect(manual.manualInputs).toBe(true);
    expect(manual.notes).toContain('odds digitadas manualmente');
    const bad = compareBossDetailed({ ...base(), odds: odds({ entries: [{ itemId: PRIZE.tm, kind: 'tm-aoe', chance: 1.2, qtyPerSuccess: 1 }] }) })[0];
    expect(bad.odds).toBe('unknown');
    expect(bad.gap).toBe('invalid-input');
  });

  it('prêmio sem preço numa moeda deixa só aquela moeda indisponível', () => {
    const [cur] = compareBossDetailed({ ...base(), prices: [itemPrice(TOKEN, 'gold', 55_000), itemPrice(TOKEN, 'orb', 900), prizePrices[0]] });
    expect(cur.expectedNet.gold!.value).toBeCloseTo(85_000, 6);
    expect(cur.expectedNet.orb).toMatchObject({ value: null, gap: 'no-price' });
  });

  it('distingue TM AoE, Z-Move, Mega Stone e tickets', () => {
    const obs = [{ editionKey: '2026-12-11@18h', bossLevel: 650, at: SIX_PM_BRT + HOUR, tokensObserved: 1, drops: [
      { itemId: PRIZE.tm, qty: 1, by: 'event' as const }, { itemId: PRIZE.z, qty: 1, by: 'event' as const },
      { itemId: PRIZE.mega, qty: 1, by: 'event' as const }, { itemId: PRIZE.ticket, qty: 2, by: 'event' as const }, { itemId: 7299, qty: 1, by: 'event' as const },
    ] }];
    const [cur] = compareBossDetailed({ ...base(), observed: obs, prizeKinds: { [PRIZE.z]: 'z-move', [PRIZE.mega]: 'mega-stone', [PRIZE.ticket]: 'ticket' } });
    expect(cur.observed).toHaveLength(1);
    expect(Object.fromEntries(cur.prizes.map((p) => [p.itemId, p.kind]))).toEqual({
      [PRIZE.tm]: 'tm-aoe', [PRIZE.z]: 'z-move', [PRIZE.mega]: 'mega-stone', [PRIZE.ticket]: 'ticket', 7299: 'unknown',
    });
  });
});

describe('F5 · compareBoss: forma', () => {
  it('pura, serializável, limitada e compatível com F1', () => {
    const fn: CompareBoss = compareBoss;
    const i = deepFreeze(input({ lotQuantities: [3, 4, 5, 6, 7, 8, 9, 10], quantity: 20 }));
    const a = fn(i);
    expect(fn(i)).toEqual(a);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    expect(a[0].sellOptions.length).toBeLessThanOrEqual(FARM_LIMITS.maxLotOptions);
    const obs = Array.from({ length: 20 }, (_, k) => ({ editionKey: `2026-11-${String(k + 1).padStart(2, '0')}@18h`, bossLevel: 650, at: T0 - k * 24 * HOUR, drops: [], tokensObserved: null }));
    expect(fn(input({ observed: obs })).length).toBeLessThanOrEqual(FARM_LIMITS.maxBossScenarios);
    expect(BRONZE_BOSS_TOKEN_ID).toBe(70000);
  });
});
