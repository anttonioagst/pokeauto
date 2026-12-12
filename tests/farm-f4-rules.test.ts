import { describe, expect, it } from 'vitest';
import type { VerifiedMarketRules } from '../shared/farm';
import {
  AUDIT_RULES_2026_12_11, FALLBACK_RULES_2026_11_30, RULE_PREMISES, feeForSale, feeRuleLabel, netAfterCosts, netForLot, normalizeMarketRules,
  resolveMarketRules, rulePremises,
} from '../electron/market/farm-rules';
import { marketTax, netProceeds, parseMarketRules } from '../electron/market/planner';
import { makeMarketRules } from './farm-f1-fixtures';

const A = AUDIT_RULES_2026_12_11;
const poke = { kind: 'pokemon' as const, id: 1 };
const item = { kind: 'item' as const, id: 7001 };

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

describe('F4 · taxas por lote em inteiros', () => {
  it('Pokémon em Gemas nas fronteiras 499/500/501 e 4999/5000/5001; 501 → 66', () => {
    const fees = [499, 500, 501, 4_999, 5_000, 5_001].map((g) => feeForSale(g, 'orb', 'pokemon', A));
    expect(fees).toEqual([65, 65, 66, 515, 515, 516]);
    expect(netForLot({ currency: 'orb', unitPrice: 501, qty: 1, asset: poke, rules: A })).toBe(435);
  });

  it('coincide com marketTax/netProceeds (Astra) em Coins e Gemas', () => {
    for (let g = 1; g <= 12_000; g += 7) {
      expect(feeForSale(g, 'gold', 'item', A)).toBe(marketTax(g, 'gold', 'item'));
      expect(feeForSale(g, 'gold', 'pokemon', A)).toBe(marketTax(g, 'gold', 'pokemon'));
      expect(feeForSale(g, 'orb', 'item', A)).toBe(marketTax(g, 'orb', 'item'));
      expect(feeForSale(g, 'orb', 'pokemon', A)).toBe(marketTax(g, 'orb', 'pokemon'));
      expect(netForLot({ currency: 'orb', unitPrice: g, qty: 1, asset: poke, rules: A })).toBe(netProceeds(g, 'orb', 'pokemon'));
    }
  });

  it('item em Gemas e em Coins: taxa uma vez por venda, lote distinto da unidade', () => {
    // 3 × 10 Gemas: lote 30 → ceil(4,5) = 5; por unidade seriam 3 × ceil(1,5) = 6.
    expect(netForLot({ currency: 'orb', unitPrice: 10, qty: 3, asset: item, rules: A })).toBe(25);
    expect(3 * netForLot({ currency: 'orb', unitPrice: 10, qty: 1, asset: item, rules: A })!).toBe(24);
    // Coins: 7 × 3 = 21 → floor(3,15) = 3; por unidade 7 × floor(0,45) = 0.
    expect(netForLot({ currency: 'gold', unitPrice: 3, qty: 7, asset: item, rules: A })).toBe(18);
    expect(feeForSale(501, 'gold', 'item', A)).toBe(75);
  });

  it('preço fracionário vira o inteiro anunciável (para baixo); quantidade inválida e Diamantes dão null', () => {
    expect(netForLot({ currency: 'gold', unitPrice: 100.9, qty: 2, asset: item, rules: A })).toBe(170);
    expect(netForLot({ currency: 'gold', unitPrice: 100, qty: 1.5, asset: item, rules: A })).toBeNull();
    expect(netForLot({ currency: 'gold', unitPrice: 100, qty: 0, asset: item, rules: A })).toBeNull();
    expect(netForLot({ currency: 'gold', unitPrice: 0.5, qty: 1, asset: item, rules: A })).toBeNull();
    expect(netForLot({ currency: 'diamonds', unitPrice: 100, qty: 1, asset: item, rules: A })).toBeNull();
    expect(feeRuleLabel('diamonds', 'item', A)).toBeNull();
  });

  it('custo faltante não vira zero', () => {
    expect(netAfterCosts(100, { listing: 5, evolution: null, mega: null }, ['listing'])).toBe(95);
    expect(netAfterCosts(100, { listing: 5, evolution: null, mega: null }, ['listing', 'evolution'])).toBeNull();
    expect(netAfterCosts(100, { listing: 0, evolution: 0, mega: null }, ['listing', 'evolution'])).toBe(100);
    expect(netAfterCosts(null, { listing: 0, evolution: 0, mega: 0 }, [])).toBeNull();
  });
});

describe('F4 · regras com origem e data', () => {
  it('fallback 30/11 e auditoria 11/12 versionados; floor em Coins é premissa', () => {
    expect(A.version).not.toBe(FALLBACK_RULES_2026_11_30.version);
    expect(A.origin).toBe('audit-2026-12-11');
    expect(FALLBACK_RULES_2026_11_30.orb.rounding).toBeNull();
    expect(rulePremises('gold', A)).toEqual([RULE_PREMISES.goldFloor]);
    expect(rulePremises('orb', FALLBACK_RULES_2026_11_30)).toEqual([RULE_PREMISES.orbCeilAssumed]);
    expect(rulePremises('orb', A)).toEqual([]);
    // Fallback sem arredondamento publicado: assume para cima (conservador), igual à auditoria nas faixas.
    expect(feeForSale(501, 'orb', 'pokemon', FALLBACK_RULES_2026_11_30)).toBe(66);
  });

  it('catálogo válido prevalece em Coins; inválido cai na auditoria; Gemas seguem a auditoria', () => {
    const cat = resolveMarketRules({ taxaGoldPct: 10 });
    expect(cat.origin).toBe('catalog');
    expect(cat.gold.feePct).toBe(10);
    expect(cat.version).toContain('audit-2026-12-11');
    expect(feeForSale(1_000, 'gold', 'item', cat)).toBe(100);
    expect(feeForSale(501, 'orb', 'pokemon', cat)).toBe(66);
    for (const bad of [null, {}, { taxaGoldPct: -1 }, { taxaGoldPct: 100 }, { taxaGoldPct: 'x' }]) {
      const r = resolveMarketRules(bad);
      expect(r.origin).toBe('audit-2026-12-11');
      expect(r.gold.feePct).toBe(15);
    }
    expect(parseMarketRules({ taxaGoldPct: 12 }).goldFeePct).toBe(12);
    expect(parseMarketRules({}).goldFeePct).toBeNull();
  });

  it('suporte de histórico só quando observado', () => {
    expect(resolveMarketRules(null).support).toEqual({ orbHistory: false, itemHistory: false });
    expect(resolveMarketRules(null, { itemHistory: true }).support).toEqual({ orbHistory: false, itemHistory: true });
  });

  it('normalizador: campo inválido vira null, faixas fora de ordem são descartadas', () => {
    const n = normalizeMarketRules({ gold: { feePct: 'abc' }, orb: { itemFeePct: 15, rounding: 'ceil', pokemonTiers: [{ upTo: 5_000, pct: 10 }, { upTo: 500, pct: 13 }, { upTo: null, pct: 7.5 }] } }, 'fallback-2026-11-30', '2026-11-30');
    expect(n.gold.feePct).toBeNull();
    expect(n.orb.pokemonTiers).toEqual([]);
    expect(feeForSale(100, 'gold', 'item', n)).toBeNull();
    expect(feeForSale(100, 'orb', 'pokemon', n)).toBeNull();
    const fx = normalizeMarketRules(makeMarketRules(), 'fallback-2026-11-30', '2026-12-11');
    expect(fx.orb.pokemonTiers).toHaveLength(3);
  });

  it('sem mutação das regras de entrada', () => {
    const r = deepFreeze(makeMarketRules('audit-2026-12-11')) as VerifiedMarketRules;
    expect(() => netForLot({ currency: 'orb', unitPrice: 501, qty: 1, asset: poke, rules: r })).not.toThrow();
    expect(() => resolveMarketRules(deepFreeze({ taxaGoldPct: 10 }), undefined, r)).not.toThrow();
    expect(() => normalizeMarketRules(r, 'audit-2026-12-11', '2026-12-11')).not.toThrow();
  });
});
