// Peças comuns das projeções de F5. Puro: sem Electron, sem relógio real, sem I/O.
import { FARM_LIMITS, unavailable } from '../../../shared/farm';
import type { Currency, GapCode, NetForLot, PriceEvidence, Reading, ReadingSource, ReadingUnit, VerifiedMarketRules } from '../../../shared/farm';

export const F5_VERSION = 'farm-f5-2026-12-11' as const;

/** Mínimo de vendas confirmadas para o preço sustentar um líquido. Mesmo piso do avaliador (MIN_REFS = 3). */
export const F5_MIN_PRICE_SALES = 3;
/** Venda mais recente mais velha que isso deixa o preço antigo: mostra unidades/h e ressalva, sem líquido. */
export const F5_MAX_PRICE_AGE_MS = 7 * 24 * 3_600_000;

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function clip(text: string): string {
  return text.length <= FARM_LIMITS.maxReasonChars ? text : `${text.slice(0, FARM_LIMITS.maxReasonChars - 1)}…`;
}

export function gap(unit: ReadingUnit, code: GapCode, reason: string): Reading {
  return unavailable(unit, code, clip(reason));
}

export function estimate(value: number, unit: ReadingUnit, reason: string, version: string, source: ReadingSource = 'derived'): Reading {
  return { value, unit, source, status: 'estimated', reason: clip(reason), version };
}

/** Número curto em PT-BR para o texto da base (sem arredondar o valor do Reading). */
export function fmt(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString('pt-BR');
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
}

/** Leitura usável como número (medida ou estimada, com valor). */
export function usable(r: Reading | null | undefined): r is Reading & { value: number } {
  return !!r && isNum(r.value) && (r.status === 'measured' || r.status === 'estimated');
}

export const perHourUnit: Record<Currency, ReadingUnit> = { gold: 'gold/h', orb: 'orb/h', diamonds: 'diamonds/h' };
export const moneyUnit: Record<Currency, ReadingUnit> = { gold: 'gold', orb: 'orb', diamonds: 'diamonds' };

export type PriceVerdict =
  | { ok: true; unitPrice: number; evidence: PriceEvidence }
  | { ok: false; code: GapCode; reason: string };

/**
 * Decide se um PriceEvidence sustenta um líquido. Só venda confirmada (mediana); oferta e média nunca entram.
 * Preço fraco (poucas vendas, qualidade baixa, parcial) ou antigo devolve lacuna com ressalva.
 */
export function judgePrice(p: PriceEvidence | undefined, now: number | null): PriceVerdict {
  if (!p) return { ok: false, code: 'no-price', reason: 'sem preço nesta moeda' };
  if (p.status === 'unavailable' || !isNum(p.median)) return { ok: false, code: p.gap ?? 'no-price', reason: 'sem venda confirmada (oferta não é preço)' };
  if (p.median < 0) return { ok: false, code: 'invalid-input', reason: 'preço negativo' };
  if (p.sales.n < F5_MIN_PRICE_SALES) return { ok: false, code: 'stale-price', reason: `preço fraco: ${p.sales.n} venda(s), mínimo ${F5_MIN_PRICE_SALES}` };
  if (p.status === 'partial' || p.uncertainty.quality === 'low') return { ok: false, code: 'stale-price', reason: 'preço fraco: cobertura ou qualidade baixa' };
  const age = isNum(p.ageMs) ? p.ageMs : now !== null && isNum(p.sales.lastSaleAt) ? now - p.sales.lastSaleAt : null;
  if (age === null) return { ok: false, code: 'stale-price', reason: 'idade da venda desconhecida' };
  if (age > F5_MAX_PRICE_AGE_MS) return { ok: false, code: 'stale-price', reason: `preço antigo: última venda há ${Math.floor(age / 86_400_000)} dia(s)` };
  return { ok: true, unitPrice: p.median, evidence: p };
}

/** Líquido por unidade a partir do lote declarado: líquido do lote ÷ quantidade. Imposto uma vez, no lote. */
export function netPerUnitFromLot(
  netForLot: NetForLot, rules: VerifiedMarketRules | null | undefined, currency: Currency,
  asset: PriceEvidence['asset'], unitPrice: number, lotQty: number | null | undefined,
): { ok: true; perUnit: number; lotNet: number; lotQty: number } | { ok: false; code: GapCode; reason: string } {
  if (!rules) return { ok: false, code: 'invalid-input', reason: 'regras de mercado não informadas' };
  if (!isNum(lotQty) || lotQty <= 0 || !Number.isInteger(lotQty)) return { ok: false, code: 'invalid-input', reason: 'sem lote declarado para o líquido' };
  const lotNet = netForLot({ currency, unitPrice, qty: lotQty, asset, rules });
  if (!isNum(lotNet)) return { ok: false, code: 'unknown-cost', reason: 'regra de taxa desconhecida nesta moeda' };
  return { ok: true, perUnit: lotNet / lotQty, lotNet, lotQty };
}

export function pricesFor(prices: readonly PriceEvidence[] | undefined, kind: PriceEvidence['asset']['kind'], id: number): Map<Currency, PriceEvidence> {
  const out = new Map<Currency, PriceEvidence>();
  for (const p of prices ?? []) {
    if (p.asset.kind !== kind || p.asset.id !== id) continue;
    // Uma evidência por moeda: a primeira vence (o main já ordena); nunca mistura moedas.
    if (!out.has(p.currency)) out.set(p.currency, p);
  }
  return out;
}
