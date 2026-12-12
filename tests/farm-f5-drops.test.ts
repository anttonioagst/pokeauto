import { describe, expect, it } from 'vitest';
import { FARM_LIMITS, measured, unavailable } from '../shared/farm';
import type { DropRule, ProjectDrops, Reading } from '../shared/farm';
import { projectDrops, projectDropsDetailed } from '../electron/farm/projections';
import type { ProjectDropsInputF5 } from '../electron/farm/projections';
import { FX_ITEM, FX_SPECIES, HOUR, MIN, T0, makeDropRules, makeMarketRules, makeTier } from './farm-f1-fixtures';
import { deepFreeze, itemPrice, makeFakeNetForLot } from './farm-f5-helpers';

const kph = (v: number | null): Reading => (v === null ? unavailable('kills/h', 'not-observed') : measured(v, 'kills/h', 'event'));

function input(over: Partial<ProjectDropsInputF5> = {}): ProjectDropsInputF5 {
  return {
    killsPerHour: kph(600), rules: makeDropRules(), observed: [], observedMs: 30 * MIN, lotQty: {},
    netForLot: makeFakeNetForLot().fn, rulesVersion: 'test-rules', marketRules: makeMarketRules(), now: T0, ...over,
  };
}
const one = (i: ProjectDropsInputF5, itemId: number = FX_ITEM.drop) => projectDropsDetailed(i).find((p) => p.itemId === itemId)!;
const ruleWith = (over: Partial<DropRule>): DropRule => ({ ...makeDropRules()[0], ...over });

describe('F5 · projectDrops: unidades/h', () => {
  it('600 kills/h × 0,01 × tier 2 × bônus 1,5 × 1 = 18/h, com zero observado à parte', () => {
    const p = one(input());
    expect(p.expected.value).toBeCloseTo(18, 10);
    expect(p.expected).toMatchObject({ unit: 'units/h', status: 'estimated', source: 'derived', version: 'test-rules' });
    expect(p.expected.reason).toContain('600 abates/h');
    expect(p.applied).toEqual(['tier', 'loot']);
    // Zero observado é medido, não ausência.
    expect(p.observed).toMatchObject({ value: 0, status: 'measured', unit: 'units/h' });
    expect(p.gap).toBe('no-price');
  });

  it('chance já ajustada não dobra', () => {
    const p = one(input(), FX_ITEM.stone);
    expect(p.expected.value).toBeCloseTo(600 * 0.004, 10);
    expect(p.applied).toEqual([]);
  });

  it('sem chance: multiplicador nunca vira probabilidade', () => {
    const p = one(input(), FX_ITEM.bossToken);
    expect(p.expected).toMatchObject({ value: null, status: 'unavailable', gap: 'no-odds' });
  });

  it('rejeita probabilidade inválida e unidade ambígua', () => {
    for (const chance of [1.5, -0.1, Number.NaN]) {
      expect(one(input({ rules: [ruleWith({ chance })] })).expected.gap).toBe('invalid-input');
    }
    expect(one(input({ rules: [ruleWith({ chanceKind: 'unknown', chance: 0.01 })] })).expected.gap).toBe('invalid-input');
    expect(one(input({ killsPerHour: { ...kph(600), unit: 'kills' } })).expected.gap).toBe('invalid-input');
    // Efetiva acima de 1 = regra incoerente.
    expect(one(input({ rules: [ruleWith({ chance: 0.5 })] })).expected.gap).toBe('invalid-input');
    // Duas regras do mesmo item.
    expect(one(input({ rules: [ruleWith({}), ruleWith({})] })).expected.gap).toBe('invalid-input');
  });

  it('modificador não comprovado ou de inclusão desconhecida não entra', () => {
    const mods = (loot: Partial<DropRule['modifiers'][number]>) =>
      [{ id: 'tier' as const, multiplier: 2, alreadyIncluded: false, proven: true }, { id: 'loot' as const, multiplier: 1.5, alreadyIncluded: false, proven: true, ...loot }];
    const unproven = one(input({ rules: [ruleWith({ modifiers: mods({ proven: false }) })] }));
    expect(unproven.expected.value).toBeCloseTo(12, 10);
    expect(unproven.notes.join(' ')).toContain('não comprovado');
    expect(one(input({ rules: [ruleWith({ modifiers: mods({ alreadyIncluded: null }) })] })).expected.value).toBeCloseTo(12, 10);
    expect(one(input({ rules: [ruleWith({ modifiers: mods({ alreadyIncluded: true }) })] })).expected.value).toBeCloseTo(12, 10);
  });

  it('Loot só no item que o lista e só com boost ativo quando boosts são informados', () => {
    const tierOnly = ruleWith({ itemId: 7100, modifiers: [{ id: 'tier', multiplier: 2, alreadyIncluded: false, proven: true }] });
    const res = projectDropsDetailed(input({ rules: [makeDropRules()[0], tierOnly] }));
    expect(res.find((p) => p.itemId === 7100)!.expected.value).toBeCloseTo(12, 10);
    expect(one(input({ boosts: [] })).expected.value).toBeCloseTo(12, 10);
    expect(one(input({ boosts: [{ id: 'l', kind: 'loot', multiplier: 1.5, expiresAt: T0 - 1, source: 'state' }] })).expected.value).toBeCloseTo(12, 10);
    expect(one(input({ boosts: [{ id: 'l', kind: 'loot', multiplier: 1.5, expiresAt: T0 + HOUR, source: 'state' }] })).expected.value).toBeCloseTo(18, 10);
  });

  it('tier só aplica com tier confirmado pelo servidor', () => {
    expect(one(input({ tier: makeTier({ current: null, requested: 3 }) })).expected.value).toBeCloseTo(9, 10);
    expect(one(input({ tier: makeTier() })).expected.value).toBeCloseTo(18, 10);
  });

  it('catálogo incompleto: item só observado e quantidade desconhecida', () => {
    const res = projectDropsDetailed(input({ observed: [{ itemId: 7999, qty: 2, by: 'event' }], observedMs: HOUR }));
    const extra = res.find((p) => p.itemId === 7999)!;
    expect(extra.expected.gap).toBe('no-catalog');
    expect(extra.observed).toMatchObject({ value: 2, status: 'measured' });
    expect(one(input({ rules: [ruleWith({ quantityPerSuccess: null })] })).expected.gap).toBe('no-catalog');
  });

  it('observado: uma fonte por item, amostra curta marcada, sem tempo = indisponível', () => {
    const p = one(input({ observedMs: 20 * MIN, observed: [
      { itemId: FX_ITEM.drop, qty: 2, by: 'event' }, { itemId: FX_ITEM.drop, qty: 5, by: 'counter-delta' },
    ] }));
    expect(p.observed.value).toBeCloseTo(6, 10); // 2 em 20 min, depósito não soma
    expect(p.observed.shortSample).toBe(true);
    expect(one(input({ observedMs: 0 })).observed.status).toBe('unavailable');
  });

  it('abates elegíveis por espécie: sem medida por espécie, sem projeção', () => {
    const r = ruleWith({ eligibleSpecies: [FX_SPECIES.target] });
    expect(one(input({ rules: [r] })).expected.gap).toBe('not-observed');
    expect(one(input({ rules: [r], eligibleKillsPerHour: { [FX_SPECIES.target]: kph(300) } })).expected.value).toBeCloseTo(9, 10);
  });

  it('pedras exigem espécie, participação, tipo, estágio e chance', () => {
    const stoneRule = ruleWith({ itemId: FX_ITEM.stone, chanceKind: 'adjusted', chance: 0.004, modifiers: [] });
    const facts = { speciesId: FX_SPECIES.target, participationEligible: true, type: 'fire', stage: 1 };
    const ok = one(input({ rules: [stoneRule], stones: { [FX_ITEM.stone]: facts } }), FX_ITEM.stone);
    expect(ok.expected.value).toBeCloseTo(2.4, 10);
    const missing = one(input({ rules: [stoneRule], stones: { [FX_ITEM.stone]: { ...facts, type: null, stage: null } } }), FX_ITEM.stone);
    expect(missing.expected).toMatchObject({ gap: 'no-catalog' });
    expect(missing.expected.reason).toContain('tipo');
    expect(one(input({ rules: [stoneRule], stones: { [FX_ITEM.stone]: { ...facts, participationEligible: false } } }), FX_ITEM.stone).expected.gap).toBe('below-requirement');
  });

  it('kills/h indisponível: sem expectativa, observado continua', () => {
    const p = one(input({ killsPerHour: kph(null), observed: [{ itemId: FX_ITEM.drop, qty: 1, by: 'event' }] }));
    expect(p.expected.status).toBe('unavailable');
    expect(p.observed.value).toBeCloseTo(2, 10);
  });
});

describe('F5 · projectDrops: líquido por lote declarado', () => {
  it('lote declarado → líquido do lote ÷ qtd × unidades/h; Coins e Gemas lado a lado', () => {
    const net = makeFakeNetForLot();
    const p = one(input({
      netForLot: net.fn, lotQty: { [FX_ITEM.drop]: 10 },
      prices: [itemPrice(FX_ITEM.drop, 'gold', 1_100), itemPrice(FX_ITEM.drop, 'orb', 40)],
    }));
    // 11.000 − floor(1.650) = 9.350 → 935/un × 18 = 16.830
    expect(p.netPerHour.gold).toMatchObject({ unit: 'gold/h', status: 'estimated', source: 'sale' });
    expect(p.netPerHour.gold!.value).toBeCloseTo(16_830, 6);
    // 400 − ceil(60) = 340 → 34/un × 18 = 612
    expect(p.netPerHour.orb!.value).toBeCloseTo(612, 6);
    expect(Object.keys(p.netPerHour).sort()).toEqual(['gold', 'orb']);
    expect(net.calls.every((c) => c.qty === 10)).toBe(true);
    expect(p.gap).toBeUndefined();
  });

  it('não cobra imposto sobre taxa horária fracionária', () => {
    const net = makeFakeNetForLot();
    const p = one(input({ netForLot: net.fn, lotQty: { [FX_ITEM.drop]: 3 }, prices: [itemPrice(FX_ITEM.drop, 'gold', 101)] }));
    // Lote de 3: 303 − floor(45,45) = 258 → 86/un × 18 = 1.548 (taxar 18/h daria 1.546).
    expect(p.netPerHour.gold!.value).toBeCloseTo(1_548, 6);
    expect(net.calls.map((c) => c.qty)).toEqual([3]);
  });

  it('preço fraco, antigo, só anúncio ou ausente mantém unidades/h com ressalva', () => {
    const weak = one(input({ lotQty: { [FX_ITEM.drop]: 1 }, prices: [itemPrice(FX_ITEM.drop, 'gold', 1_000, { sales: { n: 2, windowDays: 7, coverage: 0.5, lastSaleAt: T0, lastPrice: 1_000 } })] }));
    expect(weak.expected.value).toBeCloseTo(18, 10);
    expect(weak.netPerHour.gold).toMatchObject({ value: null, gap: 'stale-price' });
    expect(weak.notes.join(' ')).toContain('vale só unidades/h');
    const old = one(input({ lotQty: { [FX_ITEM.drop]: 1 }, prices: [itemPrice(FX_ITEM.drop, 'gold', 1_000, { ageMs: 30 * 24 * HOUR })] }));
    expect(old.netPerHour.gold!.gap).toBe('stale-price');
    const askOnly = one(input({ lotQty: { [FX_ITEM.drop]: 1 }, prices: [itemPrice(FX_ITEM.drop, 'gold', 0, { median: null, status: 'unavailable', gap: 'no-link' })] }));
    expect(askOnly.netPerHour.gold!.gap).toBe('no-link');
    const none = one(input());
    expect(none.netPerHour.gold!.gap).toBe('no-price');
    expect(none.expected.value).toBeCloseTo(18, 10);
  });

  it('sem lote declarado ou sem regras de mercado não há líquido', () => {
    const prices = [itemPrice(FX_ITEM.drop, 'gold', 1_100)];
    expect(one(input({ prices })).netPerHour.gold!.gap).toBe('invalid-input');
    expect(one(input({ prices, lotQty: { [FX_ITEM.drop]: 10 }, marketRules: null })).netPerHour.gold!.gap).toBe('invalid-input');
  });

  it('preço zero observado dá líquido zero, distinto de ausência', () => {
    const p = one(input({ lotQty: { [FX_ITEM.drop]: 1 }, prices: [itemPrice(FX_ITEM.drop, 'gold', 0)] }));
    expect(p.netPerHour.gold).toMatchObject({ value: 0, status: 'estimated' });
  });
});

describe('F5 · projectDrops: forma', () => {
  it('pura, serializável, limitada e compatível com a assinatura de F1', () => {
    const fn: ProjectDrops = projectDrops;
    const i = deepFreeze(input({ lotQty: { [FX_ITEM.drop]: 10 }, prices: [itemPrice(FX_ITEM.drop, 'gold', 1_100)] }));
    const a = fn(i);
    expect(fn(i)).toEqual(a);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    const many = Array.from({ length: 40 }, (_, k) => ruleWith({ itemId: 8000 + k }));
    expect(projectDropsDetailed(input({ rules: many }))).toHaveLength(FARM_LIMITS.maxProjections);
    for (const p of a) {
      for (const r of [p.expected, p.observed, ...Object.values(p.netPerHour)]) {
        expect(r!.unit).toBeTruthy();
        if (r!.status === 'unavailable') expect(r!.gap).toBeTruthy();
        expect((r!.reason ?? '').length).toBeLessThanOrEqual(FARM_LIMITS.maxReasonChars);
      }
    }
  });
});
