// Cenários locais de farm: filtros puros que o renderer pode rodar sobre lotes e custos JÁ precificados pelo main.
//
// Regras deste arquivo:
//  - Puro e sem Electron: importa só tipos de ./farm. Seguro no renderer.
//  - Nunca recalcula preço, taxa ou líquido: só compara e filtra o que veio no DTO.
//  - Moedas nunca se somam nem se convertem. Um custo em Gemas não cabe num orçamento em Coins.
//  - `null` = desconhecido (nunca vira zero); chave ausente = moeda não envolvida.
//  - Lotes não se extrapolam: a quantidade pedida precisa existir como lote declarado.
import type { Currency, LotOption, Money } from './farm';

export const SCENARIO_CURRENCIES: readonly Currency[] = ['gold', 'orb', 'diamonds'];

export type BudgetFit =
  | 'fits'            // todo custo conhecido e dentro do orçamento da mesma moeda
  | 'over-budget'     // alguma moeda passa do orçamento
  | 'budget-zero'     // orçamento da moeda exigida é zero
  | 'mixed-currency'  // custo numa moeda sem orçamento declarado (moedas incompatíveis)
  | 'unknown-cost'    // algum custo desconhecido (null): não cabe por presunção
  | 'free';           // nenhum custo declarado em moeda alguma

export interface BudgetCheck {
  fit: BudgetFit;
  /** Moedas que decidiram o resultado (para a interface apontar a moeda certa). */
  currencies: Currency[];
  /** Sobra por moeda envolvida; null quando o custo é desconhecido ou a moeda não tem orçamento. */
  remaining: Money;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Moedas com custo declarado (chave presente, inclusive null). */
export function involvedCurrencies(cost: Money): Currency[] {
  return SCENARIO_CURRENCIES.filter((c) => Object.prototype.hasOwnProperty.call(cost, c) && cost[c] !== undefined);
}

/**
 * Confere um custo contra o orçamento, moeda por moeda. A ordem de gravidade é fixa:
 * custo desconhecido > moeda sem orçamento > orçamento zero > acima do orçamento > cabe.
 */
export function checkBudget(cost: Money, budget: Money): BudgetCheck {
  const cur = involvedCurrencies(cost);
  const remaining: Money = {};
  if (cur.length === 0) return { fit: 'free', currencies: [], remaining };
  const unknown: Currency[] = [], mixed: Currency[] = [], zero: Currency[] = [], over: Currency[] = [];
  for (const c of cur) {
    const need = cost[c];
    const have = budget[c];
    if (!isNum(need) || need < 0) { unknown.push(c); remaining[c] = null; continue; }
    if (!isNum(have) || have < 0) { mixed.push(c); remaining[c] = null; continue; }
    remaining[c] = have - need;
    if (need === 0) continue;
    if (have === 0) zero.push(c);
    else if (need > have) over.push(c);
  }
  if (unknown.length) return { fit: 'unknown-cost', currencies: unknown, remaining };
  if (mixed.length) return { fit: 'mixed-currency', currencies: mixed, remaining };
  if (zero.length) return { fit: 'budget-zero', currencies: zero, remaining };
  if (over.length) return { fit: 'over-budget', currencies: over, remaining };
  return { fit: 'fits', currencies: cur, remaining };
}

/** Filtra itens com custo pelo orçamento. Mantém a ordem de entrada e devolve o motivo de cada exclusão. */
export function filterByBudget<T extends { cost: Money }>(items: readonly T[], budget: Money): {
  within: T[];
  excluded: { item: T; check: BudgetCheck }[];
} {
  const within: T[] = [];
  const excluded: { item: T; check: BudgetCheck }[] = [];
  for (const item of items) {
    const check = checkBudget(item.cost, budget);
    if (check.fit === 'fits' || check.fit === 'free') within.push(item);
    else excluded.push({ item, check });
  }
  return { within, excluded };
}

/** Lote com a quantidade exata. Sem lote declarado não há valor: nunca escalar o líquido de outro lote. */
export function lotForQty(options: readonly LotOption[], qty: number): LotOption | null {
  if (!isNum(qty) || qty <= 0) return null;
  return options.find((o) => o.qty === qty) ?? null;
}

export type LotComparison =
  | { status: 'ok'; currency: Currency; better: 'a' | 'b' | 'tie'; diff: number }
  | { status: 'unknown'; currency: Currency; reason: 'a-unknown' | 'b-unknown' | 'both-unknown' };

/**
 * Compara o líquido de dois lotes numa ÚNICA moeda. Coins e Gemas nunca se cruzam; para comparar a outra moeda,
 * chame de novo. Lotes de quantidades diferentes podem ser comparados, mas a diferença é do lote, não por unidade.
 */
export function compareLots(a: LotOption, b: LotOption, currency: Currency): LotComparison {
  const va = a.net[currency];
  const vb = b.net[currency];
  const ka = isNum(va), kb = isNum(vb);
  if (!ka || !kb) return { status: 'unknown', currency, reason: !ka && !kb ? 'both-unknown' : !ka ? 'a-unknown' : 'b-unknown' };
  const diff = (va as number) - (vb as number);
  return { status: 'ok', currency, better: diff > 0 ? 'a' : diff < 0 ? 'b' : 'tie', diff };
}

/**
 * Melhor lote por moeda, só entre os que cabem no orçamento. Um resultado por moeda, nunca somados.
 * Moeda sem nenhum líquido conhecido fica `null`.
 */
export function bestLotPerCurrency(options: readonly LotOption[], budget: Money): Partial<Record<Currency, LotOption | null>> {
  const { within } = filterByBudget(options, budget);
  const out: Partial<Record<Currency, LotOption | null>> = {};
  for (const c of SCENARIO_CURRENCIES) {
    const withValue = options.some((o) => Object.prototype.hasOwnProperty.call(o.net, c));
    if (!withValue) continue;
    let best: LotOption | null = null;
    for (const o of within) {
      const v = o.net[c];
      if (!isNum(v)) continue;
      if (!best || v > (best.net[c] as number)) best = o;
    }
    out[c] = best;
  }
  return out;
}
