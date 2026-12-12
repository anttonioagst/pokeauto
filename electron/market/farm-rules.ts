// F4 · Regras do Mercado verificadas, com origem e data, e líquido por lote em inteiros.
// Puro: sem Electron, sem rede. As taxas seguem marketTax/netProceeds (planner.ts, já corrigidos na Astra);
// aqui elas ganham procedência (catálogo do welcome, auditoria de 11/12 ou fallback de 30/11) e lote.
//
// Precedência: catálogo válido > auditoria 11/12 > fallback 30/11. Arredondamento de Coins (floor) é premissa local:
// a fonte auditada só confirma o arredondamento para cima das Gemas, uma vez por venda.
// Diamantes não têm regra de mercado conhecida: nenhuma taxa, nenhum líquido, nenhuma conversão.
import type { Currency, NetForLot, NetForLotInput, NormalizeMarketRules, PriceEvidence, VerifiedMarketRules } from '../../shared/farm';

type Dict = Record<string, unknown>;
const obj = (v: unknown): Dict | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Dict : null);
const pct = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n < 100 ? n : null;
};

/** Auditoria de 11/12 (taxa-mercado.mjs): Gemas com ceil em pontos-base uma vez por venda; Coins 15% com floor local. */
export const AUDIT_RULES_2026_12_11: VerifiedMarketRules = Object.freeze({
  origin: 'audit-2026-12-11',
  verifiedAt: '2026-12-11',
  version: 'market-rules/audit-2026-12-11',
  gold: { feePct: 15, rounding: 'floor' },
  orb: { itemFeePct: 15, rounding: 'ceil', pokemonTiers: [{ upTo: 500, pct: 13 }, { upTo: 5_000, pct: 10 }, { upTo: null, pct: 7.5 }] },
  support: { orbHistory: false, itemHistory: false },
}) as VerifiedMarketRules;

/** Blog de 30/11: mesmas faixas, sem regra de arredondamento publicada (fica null; o cálculo assume ceil, conservador). */
export const FALLBACK_RULES_2026_11_30: VerifiedMarketRules = Object.freeze({
  origin: 'fallback-2026-11-30',
  verifiedAt: '2026-11-30',
  version: 'market-rules/fallback-2026-11-30',
  gold: { feePct: 15, rounding: 'floor' },
  orb: { itemFeePct: 15, rounding: null, pokemonTiers: [{ upTo: 500, pct: 13 }, { upTo: 5_000, pct: 10 }, { upTo: null, pct: 7.5 }] },
  support: { orbHistory: false, itemHistory: false },
}) as VerifiedMarketRules;

/** Premissas documentadas que acompanham cada regra (vão para notes do PriceEvidence). */
export const RULE_PREMISES = {
  goldFloor: 'arredondamento de Coins para baixo é premissa local (não confirmado na fonte)',
  orbCeilAssumed: 'arredondamento de Gemas não publicado nesta regra; assumido para cima, uma vez por venda',
} as const;

function normTiers(v: unknown): { upTo: number | null; pct: number }[] {
  if (!Array.isArray(v)) return [];
  const out: { upTo: number | null; pct: number }[] = [];
  for (const raw of v) {
    const t = obj(raw);
    const p = pct(t?.pct);
    const up = t?.upTo === null ? null : Number(t?.upTo);
    if (!t || p === null || (up !== null && !(Number.isSafeInteger(up) && up > 0))) return [];
    out.push({ upTo: up, pct: p });
  }
  // Faixas crescentes, só a última aberta.
  for (let i = 0; i < out.length; i++) {
    const last = i === out.length - 1;
    if (last !== (out[i].upTo === null)) return [];
    if (i > 0 && !last && out[i].upTo! <= out[i - 1].upTo!) return [];
  }
  return out;
}

/**
 * Normaliza regras com procedência. `origin: 'catalog'` lê o welcome.mercado (hoje só `taxaGoldPct` é conhecido);
 * as demais origens aceitam o formato do próprio VerifiedMarketRules. Campo inválido vira null (não verificado), nunca zero.
 */
export const normalizeMarketRules: NormalizeMarketRules = (raw, origin, verifiedAt) => {
  const r = obj(raw);
  if (origin === 'catalog') {
    const gold = pct(r?.taxaGoldPct);
    return {
      origin, verifiedAt, version: `market-rules/catalog@${verifiedAt}`,
      gold: { feePct: gold, rounding: gold === null ? null : 'floor' },
      orb: { itemFeePct: null, rounding: null, pokemonTiers: [] },
      support: { orbHistory: false, itemHistory: false },
    };
  }
  const g = obj(r?.gold);
  const o = obj(r?.orb);
  const support = obj(r?.support);
  const goldPct = pct(g?.feePct);
  return {
    origin, verifiedAt,
    version: typeof r?.version === 'string' && r.version ? r.version : `market-rules/${origin}`,
    gold: { feePct: goldPct, rounding: goldPct === null ? null : g?.rounding === 'ceil' ? 'ceil' : g?.rounding === 'floor' ? 'floor' : null },
    orb: { itemFeePct: pct(o?.itemFeePct), rounding: o?.rounding === 'ceil' ? 'ceil' : null, pokemonTiers: normTiers(o?.pokemonTiers) },
    support: { orbHistory: support?.orbHistory === true, itemHistory: support?.itemHistory === true },
  };
};

/**
 * Regras efetivas: o que o catálogo validar prevalece; o resto vem da auditoria de 11/12. Sem catálogo, a auditoria inteira.
 * O suporte de histórico vem de quem observou a resposta (market-history.ts), nunca presumido.
 */
export function resolveMarketRules(catalogMercado: unknown, support?: Partial<VerifiedMarketRules['support']>, base: VerifiedMarketRules = AUDIT_RULES_2026_12_11): VerifiedMarketRules {
  const cat = normalizeMarketRules(catalogMercado, 'catalog', base.verifiedAt);
  const sup = { orbHistory: support?.orbHistory === true, itemHistory: support?.itemHistory === true };
  if (cat.gold.feePct === null) return { ...base, gold: { ...base.gold }, orb: { ...base.orb, pokemonTiers: base.orb.pokemonTiers.map((t) => ({ ...t })) }, support: sup };
  return {
    origin: 'catalog', verifiedAt: base.verifiedAt,
    version: `market-rules/catalog(gold ${cat.gold.feePct}%)+${base.origin}`,
    gold: cat.gold,
    orb: { ...base.orb, pokemonTiers: base.orb.pokemonTiers.map((t) => ({ ...t })) },
    support: sup,
  };
}

const bp = (p: number) => Math.round(p * 100);

/**
 * Taxa de UMA venda (o lote inteiro), em inteiros da própria moeda. null = regra desconhecida ou entrada inválida.
 * Coins: floor (premissa). Gemas: soma das faixas em pontos-base e arredonda uma vez.
 */
export function feeForSale(gross: number, currency: Currency, kind: PriceEvidence['asset']['kind'], rules: VerifiedMarketRules): number | null {
  if (!Number.isSafeInteger(gross) || gross <= 0) return null;
  if (currency === 'gold') {
    const p = rules.gold.feePct;
    if (p === null) return null;
    const raw = gross * bp(p);
    return rules.gold.rounding === 'ceil' ? Math.ceil(raw / 10_000) : Math.floor(raw / 10_000);
  }
  if (currency !== 'orb') return null; // Diamantes: sem regra.
  if (kind === 'item') {
    const p = rules.orb.itemFeePct;
    return p === null ? null : Math.ceil(gross * bp(p) / 10_000);
  }
  const tiers = rules.orb.pokemonTiers;
  if (!tiers.length) return null;
  let sum = 0;
  let floor = 0;
  for (const t of tiers) {
    const top = t.upTo === null ? gross : Math.min(gross, t.upTo);
    if (top > floor) sum += (top - floor) * bp(t.pct);
    if (t.upTo === null || gross <= t.upTo) break;
    floor = t.upTo;
  }
  return Math.ceil(sum / 10_000);
}

/** Rótulo curto e estável da regra usada (vai em PriceEvidence.fee.rule). */
export function feeRuleLabel(currency: Currency, kind: PriceEvidence['asset']['kind'], rules: VerifiedMarketRules): string | null {
  if (currency === 'gold') return rules.gold.feePct === null ? null : `gold-${rules.gold.feePct}-${rules.gold.rounding ?? 'floor'}`;
  if (currency !== 'orb') return null;
  if (kind === 'item') return rules.orb.itemFeePct === null ? null : `orb-item-${rules.orb.itemFeePct}-${rules.orb.rounding ?? 'ceil-assumed'}`;
  return rules.orb.pokemonTiers.length ? `orb-pokemon-tiered-${rules.orb.rounding ?? 'ceil-assumed'}` : null;
}

/** Premissas da regra aplicada, para as notas. */
export function rulePremises(currency: Currency, rules: VerifiedMarketRules): string[] {
  if (currency === 'gold' && rules.gold.feePct !== null && rules.gold.rounding !== 'ceil') return [RULE_PREMISES.goldFloor];
  if (currency === 'orb' && rules.orb.rounding === null) return [RULE_PREMISES.orbCeilAssumed];
  return [];
}

/** Preço de anúncio é inteiro por unidade: o preço de referência é arredondado para baixo antes do lote. */
export const listingUnitPrice = (unitPrice: number): number | null =>
  Number.isFinite(unitPrice) && unitPrice >= 1 ? Math.floor(unitPrice) : null;

/**
 * Líquido do lote inteiro: preço inteiro × quantidade, taxa aplicada uma vez. Inteiro. null = regra desconhecida,
 * moeda sem regra (Diamantes), quantidade não inteira ou preço inválido. Nunca cobra imposto por unidade.
 */
export const netForLot: NetForLot = (input: NetForLotInput) => {
  const unit = listingUnitPrice(input.unitPrice);
  if (unit === null || !Number.isSafeInteger(input.qty) || input.qty < 1) return null;
  const gross = unit * input.qty;
  if (!Number.isSafeInteger(gross)) return null;
  const fee = feeForSale(gross, input.currency, input.asset.kind, input.rules);
  return fee === null ? null : gross - fee;
};

/** Líquido depois de custos aplicáveis. Algum custo pedido desconhecido (null/ausente) → null, nunca tratado como zero. */
export function netAfterCosts(net: number | null, costs: PriceEvidence['costs'], which: readonly (keyof PriceEvidence['costs'])[]): number | null {
  if (net === null) return null;
  let out = net;
  for (const k of which) {
    const c = costs[k];
    if (c === null || c === undefined || !Number.isFinite(c) || c < 0) return null;
    out -= c;
  }
  return out;
}
