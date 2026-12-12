// Avaliação de preço do Mercado: contas puras sobre vendas da Tabela de preços do jogo.
// Porte de radar-nucleo.js (Multideck, MIT). Sem Electron, sem DOM.

export type VerdictId = 'exceptional' | 'great' | 'good' | 'fair' | 'expensive';
export type Verdict = VerdictId | 'insufficient';
export type Currency = 'orb' | 'gold';

/** preço ÷ valor estimado. EXCEPCIONAL ainda exige ≥ MIN_REFS_EXCEPTIONAL vendas. */
export const VERDICTS: { id: VerdictId; name: string; upTo: number }[] = [
  { id: 'exceptional', name: 'EXCEPCIONAL', upTo: 0.65 },
  { id: 'great', name: 'ÓTIMO', upTo: 0.8 },
  { id: 'good', name: 'BOM', upTo: 0.92 },
  { id: 'fair', name: 'JUSTO', upTo: 1.08 },
  { id: 'expensive', name: 'CARO', upTo: Infinity },
];
export const MIN_REFS = 3;
export const MIN_REFS_EXCEPTIONAL = 6;
export const HALF_LIFE_DAYS = 7;
const DAY = 86_400_000;

export const verdictName = (v: Verdict): string => (v === 'insufficient' ? 'POUCAS VENDAS' : VERDICTS.find((x) => x.id === v)?.name ?? v);

type Dict = Record<string, unknown>;
export interface Profile { sp: number; sh: boolean; pot: number; tm: boolean; lv: number; grade: number | null }
export interface Sale extends Profile { price: number; currency: Currency; at: number }
export interface Evaluation { verdict: Verdict; n: number; value?: number; range?: [number, number]; pct?: number }

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null;

/** O que importa para comparar preço: espécie, shiny, potência, TM elemental, nível e nota. */
export function pokemonProfile(card: unknown, gradeOf?: (c: Dict) => number | null): Profile | null {
  if (!isObj(card) || !(Number(card.speciesId) > 0)) return null;
  let grade: number | null = null;
  try { grade = gradeOf ? gradeOf(card) : Number.isFinite(Number(card.nota)) && card.nota != null ? Number(card.nota) : null; } catch { grade = null; }
  return {
    sp: Number(card.speciesId),
    sh: !!card.shiny,
    pot: Math.min(5, Math.max(1, Number(card.potencia) || 1)),
    tm: !!card.tmElemental,
    lv: Math.max(1, Number(card.level) || 1),
    grade: grade !== null && Number.isFinite(grade) ? grade : null,
  };
}

/** Linha de `market.historicoGlobal` → venda reduzida (sem vendedor/comprador). */
export function reduceSale(row: unknown, gradeOf?: (c: Dict) => number | null): Sale | null {
  if (!isObj(row) || row.tipo !== 'pokemon' || !isObj(row.ficha) || row.ficha.leilao === true) return null;
  const p = pokemonProfile(row.ficha, gradeOf);
  const qty = Math.max(1, Number(row.qtd) || 1);
  const price = Number(row.bruto) / qty;
  const at = Number(row.em);
  if (!p || !(price > 0) || !Number.isFinite(at) || (row.moeda !== 'orb' && row.moeda !== 'gold')) return null;
  return { ...p, price, currency: row.moeda, at };
}

// Degraus de tolerância: começa estrito e abre até achar MIN_REFS vendas. Exportados: são a tolerância explícita
// que o PriceEvidence registra (nota em pontos absolutos; nível em max(lvAbs, lv × lvPct)).
export const COMPARABLE_STEPS: readonly { grade: number; lvAbs: number; lvPct: number }[] = [
  { grade: 0.35, lvAbs: 8, lvPct: 0.12 },
  { grade: 0.7, lvAbs: 15, lvPct: 0.25 },
  { grade: 1.2, lvAbs: 25, lvPct: 0.4 },
];

export function findComparables(target: Profile, currency: Currency, sales: Sale[]): Sale[] {
  const base = (sales ?? []).filter((v) => v && v.sp === target.sp && v.sh === target.sh && v.pot === target.pot && v.tm === target.tm && v.currency === currency);
  let out: Sale[] = [];
  for (const d of COMPARABLE_STEPS) {
    const tol = Math.max(d.lvAbs, target.lv * d.lvPct);
    out = base.filter((v) => Math.abs(v.lv - target.lv) <= tol && (target.grade == null || v.grade == null || Math.abs(v.grade - target.grade) <= d.grade));
    if (out.length >= MIN_REFS) return out;
  }
  return out;
}

/** Venda recente e parecida pesa mais (meia-vida de 7 dias). */
export function comparableWeight(v: Sale, target: Profile, now: number): number {
  const age = Math.max(0, (now - v.at) / DAY);
  const recency = 0.5 ** (age / HALF_LIFE_DAYS);
  const dg = target.grade == null || v.grade == null ? 0 : Math.abs(v.grade - target.grade);
  const dl = Math.abs(v.lv - target.lv) / target.lv;
  return recency / (1 + dg * 2 + dl);
}

/** Quantil ponderado (q de 0 a 1). */
export function weightedQuantile(pairs: { v: number; w: number }[], q: number): number | null {
  const l = pairs.filter((p) => p.w > 0).sort((a, b) => a.v - b.v);
  if (!l.length) return null;
  const total = l.reduce((s, p) => s + p.w, 0);
  let acc = 0;
  for (const p of l) {
    acc += p.w;
    if (acc >= q * total - total * 1e-9) return p.v;
  }
  return l[l.length - 1].v;
}

/** Quanto vale: mediana ponderada e faixa 25%–75% das vendas parecidas. */
export function estimateValue(target: Profile, currency: Currency, sales: Sale[], now: number): { n: number; value: number | null; p25?: number | null; p75?: number | null } {
  const refs = findComparables(target, currency, sales.filter((s) => s.at < now));
  if (refs.length < MIN_REFS) return { n: refs.length, value: null };
  const pairs = refs.map((v) => ({ v: v.price, w: comparableWeight(v, target, now) }));
  return { n: refs.length, value: weightedQuantile(pairs, 0.5), p25: weightedQuantile(pairs, 0.25), p75: weightedQuantile(pairs, 0.75) };
}

function verdictOf(ratio: number, n: number): Verdict {
  for (const v of VERDICTS) {
    if (ratio <= v.upTo) return v.id === 'exceptional' && n < MIN_REFS_EXCEPTIONAL ? 'great' : v.id;
  }
  return 'expensive';
}

const pctOf = (ratio: number) => Math.round((ratio - 1) * 1000) / 10; // −23,5 = 23,5% abaixo do mercado

/** Avalia um anúncio de pokémon: preço por unidade, na moeda do anúncio. */
export function evaluateListing(target: Profile | null, price: number, currency: Currency, sales: Sale[], now: number): Evaluation {
  if (!target || !(price > 0)) return { verdict: 'insufficient', n: 0 };
  const e = estimateValue(target, currency, sales, now);
  if (e.value == null || !(e.value > 0)) return { verdict: 'insufficient', n: e.n };
  const ratio = price / e.value;
  return { verdict: verdictOf(ratio, e.n), value: e.value, range: [e.p25 ?? e.value, e.p75 ?? e.value], n: e.n, pct: pctOf(ratio) };
}

/** Item: compara com a média de 7 dias do próprio jogo (`market.medias`). */
export function evaluateItem(price: number, avg: number, units: number): Evaluation {
  const n = Number(units) || 0;
  if (!(price > 0) || !(avg > 0)) return { verdict: 'insufficient', n };
  const ratio = price / avg;
  return { verdict: verdictOf(ratio, n), value: avg, n, pct: pctOf(ratio) };
}

/** Walk-forward em Coins. Vendas simultâneas só entram na referência após o grupo inteiro. */
export function backtestPriceConfidence(sales: readonly Sale[], evalOpts: { speciesId?: number } = {}) {
  return backtestPriceConfidenceIn(sales, 'gold', evalOpts);
}

/** O mesmo walk-forward numa moeda só: Gemas nunca entram na referência de Coins e vice-versa. */
export function backtestPriceConfidenceIn(sales: readonly Sale[], currency: Currency, evalOpts: { speciesId?: number } = {}) {
  const ordered = sales.filter((s) => s.currency === currency && Number.isFinite(s.at) &&
    Number.isFinite(s.price) && s.price > 0 && (evalOpts.speciesId == null || s.sp === evalOpts.speciesId))
    .sort((a, b) => a.at - b.at);
  const previous = new Map<number, Sale[]>();
  let hits = 0;
  let evaluated = 0;
  for (let start = 0; start < ordered.length;) {
    let end = start;
    while (end < ordered.length && ordered[end].at === ordered[start].at) {
      const sale = ordered[end++];
      const { value } = estimateValue(sale, currency, previous.get(sale.sp) ?? [], sale.at);
      if (value == null) continue;
      evaluated++;
      if (Math.abs(value - sale.price) <= sale.price * 0.25) hits++;
    }
    for (const sale of ordered.slice(start, end)) {
      const refs = previous.get(sale.sp) ?? [];
      refs.push(sale);
      previous.set(sale.sp, refs);
    }
    start = end;
  }
  return { hits, evaluated, unmatched: ordered.length - evaluated, accuracyPct: evaluated ? 100 * hits / evaluated : null, reliable: evaluated >= 10 };
}

/** Dois intervalos observados. Cada lado precisa de três vendas e pelo menos 20% da amostra. */
export function detectPriceClusters(prices: number[]): [[number, number], [number, number]] | null {
  const sorted = prices.filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
  const minCount = Math.max(3, Math.ceil(sorted.length / 5));
  const last = sorted.length - 1;
  for (let i = minCount; i <= sorted.length - minCount; i++) {
    const low = sorted[i - 1], high = sorted[i];
    const gap = high - low;
    // O vazio deve superar a largura de cada grupo e representar um salto material.
    if (gap >= low * 0.25 && gap > Math.max(low - sorted[0], sorted[last] - high)) {
      return [[sorted[0], low], [high, sorted[last]]];
    }
  }
  return null;
}

// ---------------------------------------------------------------- comparáveis com procedência (F4)
// Mesmas regras de findComparables, com o que foi relaxado, o que faltou e a forma quando conhecida.

/** Venda reduzida com identidade e o que se sabe da ficha. Continua sendo um Sale para os consumidores antigos. */
export interface SaleDetail extends Sale {
  /** ID da linha do histórico; null = sem ID (dedupe não é exata). */
  id: number | null;
  /** Forma, só quando um leitor autorizado a forneceu; ausente = não lida. */
  form?: string | null;
  /** A ficha trouxe IVs utilizáveis (a nota pode sair da fórmula oficial). */
  ivKnown: boolean;
  /** Nota aproximada (régua de referência ou sem linhagem); null = sem nota. */
  gradeApprox: boolean | null;
}

export interface GradeInfo { nota: number; approximate: boolean }

const hasIvs = (c: Dict): boolean => {
  const ivs = isObj(c.ivs) ? c.ivs : null;
  if (ivs && Object.values(ivs).some((v) => v !== null && v !== '' && Number.isFinite(Number(v)))) return true;
  const iv = c.iv ?? c.ivTotal;
  return iv != null && Number.isFinite(Number(iv));
};

/**
 * `reduceSale` com ID, IV e procedência da nota. `gradeInfo` deve reaproveitar pokemonNotaInfo (nota.ts) e a nota do servidor.
 * `formOf` não tem leitor padrão: nenhum campo de forma do servidor foi validado com amostra, então a forma fica ausente.
 */
export function reduceSaleDetailed(row: unknown, opts: { gradeInfo?: (c: Dict) => GradeInfo | null; formOf?: (c: Dict) => string | null | undefined } = {}): SaleDetail | null {
  let info: GradeInfo | null = null;
  const base = reduceSale(row, opts.gradeInfo ? (c) => (info = opts.gradeInfo!(c))?.nota ?? null : undefined);
  if (!base) return null;
  const r = row as Dict;
  const card = r.ficha as Dict;
  const id = Number(r.id);
  const form = opts.formOf ? opts.formOf(card) : undefined;
  const gi = info as GradeInfo | null;
  return {
    ...base,
    id: r.id != null && Number.isFinite(id) ? id : null,
    ...(form !== undefined ? { form } : {}),
    ivKnown: hasIvs(card),
    gradeApprox: base.grade === null ? null : gi ? gi.approximate : false,
  };
}

export interface ComparableTarget extends Profile { form?: string | null }
export type Relaxation = 'level' | 'grade' | 'form';

export interface ComparableSearch<S extends Sale> {
  refs: S[];
  /** Degrau usado (0 = estrito). */
  step: number;
  relaxed: Relaxation[];
  tolerance: { level: number; grade: number | null };
  /** Comparáveis aceitos sem o dado (contam como lacuna, não como igual). */
  missing: { grade: number; form: number; ivs: number };
  /** Excluídos por forma conhecida e diferente. */
  divergentForm: number;
}

/**
 * Mesma espécie, shiny, potência, TM e moeda; nível e nota com tolerância por degrau (COMPARABLE_STEPS). Com forma do alvo
 * conhecida, forma diferente nunca entra; forma desconhecida só entra relaxando 'form', depois de esgotar os degraus.
 * Sem forma no alvo, o resultado é o mesmo de findComparables.
 */
export function findComparablesDetailed<S extends Sale & { form?: string | null; ivKnown?: boolean }>(
  target: ComparableTarget, currency: Currency, sales: readonly S[], minRefs = MIN_REFS,
): ComparableSearch<S> {
  const base = (sales ?? []).filter((v) => v && v.sp === target.sp && v.sh === target.sh && v.pot === target.pot && v.tm === target.tm && v.currency === currency);
  const tForm = target.form ?? null;
  const known = (v: S) => v.form !== undefined && v.form !== null;
  const divergentForm = tForm === null ? 0 : base.filter((v) => known(v) && v.form !== tForm).length;
  const sameForm = tForm === null ? base : base.filter((v) => !known(v) || v.form === tForm);
  const pass = (pool: readonly S[], allowUnknownForm: boolean) => {
    let out: S[] = [];
    let step = 0;
    let tol = { level: 0, grade: null as number | null };
    for (let i = 0; i < COMPARABLE_STEPS.length; i++) {
      const d = COMPARABLE_STEPS[i];
      const lvTol = Math.max(d.lvAbs, target.lv * d.lvPct);
      out = pool.filter((v) => (tForm === null || allowUnknownForm || v.form === tForm) && Math.abs(v.lv - target.lv) <= lvTol &&
        (target.grade == null || v.grade == null || Math.abs(v.grade - target.grade) <= d.grade));
      step = i;
      tol = { level: lvTol, grade: target.grade == null ? null : d.grade };
      if (out.length >= minRefs) break;
    }
    return { out, step, tol };
  };
  let res = pass(sameForm, false);
  let formRelaxed = false;
  if (res.out.length < minRefs && tForm !== null && sameForm.some((v) => !known(v))) {
    res = pass(sameForm, true);
    formRelaxed = true;
  }
  const relaxed: Relaxation[] = [];
  if (res.step > 0) relaxed.push('level');
  if (res.step > 0 && target.grade != null) relaxed.push('grade');
  if (formRelaxed) relaxed.push('form');
  return {
    refs: res.out, step: res.step, relaxed, tolerance: res.tol,
    missing: {
      grade: res.out.filter((v) => v.grade == null).length,
      form: res.out.filter((v) => !known(v)).length,
      ivs: res.out.filter((v) => v.ivKnown === false).length,
    },
    divergentForm,
  };
}
