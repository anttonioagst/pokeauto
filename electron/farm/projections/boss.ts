// F5 · Bronze Boss Token (70000): vender versus usar em boss. Função pura e informativa: nenhum comando, nenhuma
// inscrição, nenhum gasto. "Vender" e "Usar" são cenários lado a lado.
//
//  - Venda: líquido do lote (F4 injetado), imposto uma vez por lote, por moeda, sem somar moedas.
//  - Uso: só com odds de catálogo ou manuais explícitas. Odds nunca saem de relatos nem da inscrição do Raid.
//  - Diferencial = drops líquidos esperados − extras − venda sacrificada, a venda contada uma vez.
//  - Tempo e custo de oportunidade aparecem à parte; não são descontados do diferencial.
//  - Edição: chave sazonal que vira às 18h BRT, pela hora do servidor. Observação sem vínculo fica sem edição.
import { chaveDoDiaSazonal } from '../../automation/game-rules';
import { FARM_LIMITS } from '../../../shared/farm';
import type {
  BossObservation, BossScenario, CompareBoss, CompareBossInput, Currency, ItemId, LotOption, Money, PriceEvidence, Reading, VerifiedMarketRules,
} from '../../../shared/farm';
import { CURRENCIES } from '../../../shared/farm';
import { clip, estimate, fmt, gap, isNum, judgePrice, moneyUnit, netPerUnitFromLot, pricesFor, usable } from './common';

export const BRONZE_BOSS_TOKEN_ID: ItemId = 70000;
const DAY_MS = 86_400_000;

/** Prêmios que nunca se confundem entre si. */
export type BossPrizeKind = 'tm-aoe' | 'z-move' | 'mega-stone' | 'ticket' | 'other' | 'unknown';

/**
 * Chave da edição sazonal: dia (BRT) em que a edição começou às 18h. 17h59 BRT ainda é a edição da véspera.
 * Reusa `chaveDoDiaSazonal` (que nomeia o dia que COMEÇA às 18h) deslocada um dia para trás.
 */
export function bossEditionKey(serverTs: number): string | null {
  if (!isNum(serverTs)) return null;
  return `${chaveDoDiaSazonal(serverTs - DAY_MS)}@18h`;
}

export interface BossOddsEntry {
  itemId: ItemId;
  kind: BossPrizeKind;
  /** Chance por entrada, 0–1. */
  chance: number;
  qtyPerSuccess: number;
}

/** Odds só de catálogo ou digitadas pelo usuário (identificadas). Relato nunca é fonte aceita. */
export interface BossOdds {
  source: 'catalog' | 'manual';
  bossId?: string | null;
  bossLevel: number | null;
  entries: BossOddsEntry[];
  version: string;
}

export type BossObservationF5 = BossObservation & { bossId?: string | null };

/** Adaptador local: o contrato F1 não traz regras de mercado, estoque, tempo, odds nem extras. Tudo opcional. */
export interface CompareBossInputF5 extends CompareBossInput {
  observed: BossObservationF5[];
  marketRules?: VerifiedMarketRules | null;
  /** Tokens em estoque (null = desconhecido). */
  stock?: number | null;
  /** Tokens consumidos por entrada. Sem isso não há uso calculável. */
  tokensPerUse?: number | null;
  eligibility?: { eligible: boolean | null; reason?: string } | null;
  /** Minutos por entrada (tempo fora do farm). */
  minutesPerUse?: number | null;
  /** Líquido/h do farm atual por moeda, base do custo de oportunidade. */
  farmNetPerHour?: Partial<Record<Currency, Reading>>;
  rotation?: 'known' | 'unknown';
  odds?: BossOdds | null;
  /** Custo extra por entrada (cura, revive...), por moeda. null = desconhecido. */
  extrasPerUse?: Money;
  prizeKinds?: Partial<Record<ItemId, BossPrizeKind>>;
  /** Lote declarado por prêmio, para o líquido unitário. */
  prizeLotQty?: Partial<Record<ItemId, number>>;
  /** Quantidades extras de lote de venda a pré-calcular. */
  lotQuantities?: number[];
}

export interface BossPrizeLine { itemId: ItemId; kind: BossPrizeKind; observedQty: number }

export interface BossScenarioF5 extends BossScenario {
  bossId: string | null;
  /** True no cenário da edição atual (onde a comparação é feita); false nos grupos só de histórico. */
  current: boolean;
  prizes: BossPrizeLine[];
  usesPossible: number | null;
  tokensConsumed: number | null;
  oddsSource: 'catalog' | 'manual' | null;
  manualInputs: boolean;
  /** Custo de oportunidade em moeda (líquido/h do farm × tempo). À parte, nunca descontado. */
  opportunityCost: Partial<Record<Currency, Reading>>;
  notes: string[];
}

const note = (notes: string[], t: string) => { if (notes.length < FARM_LIMITS.maxNotes && !notes.includes(t)) notes.push(clip(t)); };

function validOdds(o: BossOdds | null | undefined): { ok: true; odds: BossOdds } | { ok: false; code: 'no-odds' | 'invalid-input'; reason: string } {
  if (!o) return { ok: false, code: 'no-odds', reason: 'sem odds confiáveis: só observado e venda' };
  if (o.source !== 'catalog' && o.source !== 'manual') return { ok: false, code: 'no-odds', reason: 'fonte de odds não aceita' };
  if (!o.entries.length) return { ok: false, code: 'no-odds', reason: 'odds sem prêmios' };
  for (const e of o.entries) {
    if (!isNum(e.chance) || e.chance < 0 || e.chance > 1) return { ok: false, code: 'invalid-input', reason: 'odds inválidas: esperado 0–1 por entrada' };
    if (!isNum(e.qtyPerSuccess) || e.qtyPerSuccess <= 0) return { ok: false, code: 'invalid-input', reason: 'quantidade por prêmio inválida' };
  }
  return { ok: true, odds: o };
}

const posInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v > 0;

function sellLots(input: CompareBossInputF5, quantities: number[], tokenPrices: Map<Currency, PriceEvidence>, notes: string[]): LotOption[] {
  const asset = { kind: 'item' as const, id: input.tokenItemId };
  const out: LotOption[] = [];
  for (const qty of quantities) {
    const net: Money = {};
    const cost: Money = {};
    for (const [cur, p] of tokenPrices) {
      const v = judgePrice(p, input.nowServerTs);
      if (!v.ok) { net[cur] = null; note(notes, `venda em ${cur}: ${v.reason}`); continue; }
      const lot = netPerUnitFromLot(input.netForLot, input.marketRules, cur, asset, v.unitPrice, qty);
      net[cur] = lot.ok ? lot.lotNet : null;
      // Custo de anunciar: desconhecido é null, nunca zero.
      cost[cur] = isNum(p.costs.listing) ? p.costs.listing : null;
    }
    out.push({ qty, net, cost, note: `lote declarado de ${qty} token(s)` });
  }
  return out;
}

function prizesOf(obs: readonly BossObservationF5[], kinds: Partial<Record<ItemId, BossPrizeKind>>, odds: BossOdds | null): BossPrizeLine[] {
  const kindOf = (id: ItemId): BossPrizeKind => kinds[id] ?? odds?.entries.find((e) => e.itemId === id)?.kind ?? 'unknown';
  const by = new Map<ItemId, number>();
  for (const o of obs) for (const d of o.drops) if (isNum(d.qty) && d.qty >= 0) by.set(d.itemId, (by.get(d.itemId) ?? 0) + d.qty);
  return [...by].map(([itemId, observedQty]) => ({ itemId, kind: kindOf(itemId), observedQty })).slice(0, FARM_LIMITS.maxDropsPerSegment);
}

function emptyMoneyReadings(code: 'no-odds' | 'invalid-input' | 'below-requirement' | 'not-observed' | 'no-price', reason: string, curs: Currency[]): Partial<Record<Currency, Reading>> {
  const out: Partial<Record<Currency, Reading>> = {};
  for (const c of curs) out[c] = gap(moneyUnit[c], code, reason);
  return out;
}

type GroupKey = string;
const groupKey = (bossId: string | null | undefined, level: number | null, edition: string | null): GroupKey =>
  JSON.stringify([bossId ?? null, level ?? null, edition ?? null]);

export function compareBossDetailed(input: CompareBossInputF5): BossScenarioF5[] {
  const notes: string[] = [];
  const v = validOdds(input.odds);
  const odds = v.ok ? v.odds : null;
  const nowKey = bossEditionKey(input.nowServerTs);
  const currentBossId = odds?.bossId ?? null;
  const currentLevel = odds?.bossLevel ?? null;
  const curKey = groupKey(currentBossId, currentLevel, nowKey);

  // Agrupa observações por boss, nível e edição. Sem vínculo (edição null) nunca cai no grupo atual.
  const groups = new Map<GroupKey, BossObservationF5[]>();
  for (const o of input.observed) {
    const k = groupKey(o.bossId, o.bossLevel, o.editionKey);
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }

  const tokenPrices = pricesFor(input.prices, 'item', input.tokenItemId);
  const curs: Currency[] = tokenPrices.size ? [...tokenPrices.keys()] : ['gold'];
  const rotation = input.rotation ?? 'unknown';
  if (rotation === 'unknown') note(notes, 'rotação de bosses não confirmada');
  if (input.tokenItemId !== BRONZE_BOSS_TOKEN_ID) note(notes, `token ${input.tokenItemId} não é o Bronze Boss Token`);

  // ── Cenário atual ──
  const q = input.quantity;
  const qtyOk = posInt(q);
  if (!qtyOk) note(notes, 'quantidade de tokens não escolhida');
  if (qtyOk && isNum(input.stock) && q > input.stock) note(notes, `quantidade acima do estoque (${fmt(input.stock)})`);
  const perUse = input.tokensPerUse;
  const uses = qtyOk && posInt(perUse) ? Math.floor(q / perUse) : null;
  const consumed = uses !== null && posInt(perUse) ? uses * perUse : null;

  const quantities = new Set<number>();
  if (qtyOk) { quantities.add(1); quantities.add(q); }
  if (consumed) quantities.add(consumed);
  for (const n of input.lotQuantities ?? []) if (posInt(n) && (!qtyOk || n <= q)) quantities.add(n);
  const sellOptions = tokenPrices.size
    ? sellLots(input, [...quantities].sort((a, b) => a - b).slice(0, FARM_LIMITS.maxLotOptions), tokenPrices, notes)
    : [];
  if (!tokenPrices.size) note(notes, 'token sem preço: só estoque e quantidade');

  const forgoneQty = consumed ?? (qtyOk ? q : null);
  const forgoneLot = forgoneQty ? sellOptions.find((o) => o.qty === forgoneQty) ?? null : null;
  const forgoneSale: Partial<Record<Currency, number | null>> = {};
  for (const c of curs) forgoneSale[c] = forgoneLot && isNum(forgoneLot.net[c]) ? (forgoneLot.net[c] as number) : null;

  let expectedNet: Partial<Record<Currency, Reading>>;
  let differential: Partial<Record<Currency, Reading>>;
  let scenarioGap: BossScenario['gap'];
  const eligible = input.eligibility?.eligible ?? null;

  if (!v.ok) {
    expectedNet = emptyMoneyReadings(v.code, v.reason, curs);
    differential = emptyMoneyReadings(v.code, v.reason, curs);
    scenarioGap = v.code;
  } else if (eligible === false) {
    const r = input.eligibility?.reason ?? 'uso não elegível';
    expectedNet = emptyMoneyReadings('below-requirement', r, curs);
    differential = emptyMoneyReadings('below-requirement', r, curs);
    scenarioGap = 'below-requirement';
  } else if (uses === null) {
    const r = qtyOk ? 'tokens por entrada desconhecidos' : 'quantidade de tokens não escolhida';
    const code = qtyOk ? 'not-observed' : 'invalid-input';
    expectedNet = emptyMoneyReadings(code, r, curs);
    differential = emptyMoneyReadings(code, r, curs);
    scenarioGap = code;
  } else if (uses === 0) {
    expectedNet = emptyMoneyReadings('below-requirement', 'tokens insuficientes para uma entrada', curs);
    differential = emptyMoneyReadings('below-requirement', 'tokens insuficientes para uma entrada', curs);
    scenarioGap = 'below-requirement';
  } else {
    expectedNet = {};
    differential = {};
    if (eligible === null) note(notes, 'elegibilidade não confirmada');
    if (odds!.source === 'manual') note(notes, 'odds digitadas manualmente');
    for (const c of curs) {
      const unit = moneyUnit[c];
      let perUseValue = 0;
      let missing: string | null = null;
      for (const e of odds!.entries) {
        const p = pricesFor(input.prices, 'item', e.itemId).get(c);
        const jv = judgePrice(p, input.nowServerTs);
        if (!jv.ok) { missing = `prêmio ${e.itemId} sem preço confiável em ${c}`; break; }
        const lot = netPerUnitFromLot(input.netForLot, input.marketRules, c, { kind: 'item', id: e.itemId }, jv.unitPrice, input.prizeLotQty?.[e.itemId]);
        if (!lot.ok) { missing = `prêmio ${e.itemId}: ${lot.reason}`; break; }
        perUseValue += e.chance * e.qtyPerSuccess * lot.perUnit;
      }
      const extra = input.extrasPerUse ? input.extrasPerUse[c] : undefined;
      if (missing) { expectedNet[c] = gap(unit, 'no-price', missing); differential[c] = gap(unit, 'no-price', missing); continue; }
      if (extra === null) { expectedNet[c] = gap(unit, 'unknown-cost', 'custo extra por entrada desconhecido'); differential[c] = gap(unit, 'unknown-cost', 'custo extra por entrada desconhecido'); continue; }
      const extraValue = isNum(extra) ? extra : 0;
      const net = uses * (perUseValue - extraValue);
      expectedNet[c] = estimate(net, unit, `${uses} entrada(s) × (drops ${fmt(perUseValue)} − extras ${fmt(extraValue)})`, odds!.version);
      const f = forgoneSale[c];
      differential[c] = isNum(f)
        ? estimate(net - f, unit, `esperado ${fmt(net)} − venda sacrificada de ${fmt(forgoneQty ?? 0)} token(s) ${fmt(f)}`, odds!.version)
        : gap(unit, 'no-price', 'venda sacrificada sem preço nesta moeda');
    }
  }

  const minutes = input.minutesPerUse;
  const opportunityCostMs = uses !== null && uses > 0 && isNum(minutes) && minutes >= 0 ? uses * minutes * 60_000 : null;
  const opportunityCost: Partial<Record<Currency, Reading>> = {};
  for (const [c, r] of Object.entries(input.farmNetPerHour ?? {}) as [Currency, Reading][]) {
    if (!CURRENCIES.includes(c)) continue;
    if (opportunityCostMs === null) { opportunityCost[c] = gap(moneyUnit[c], 'not-observed', 'tempo por entrada desconhecido'); continue; }
    if (!usable(r) || r.unit !== `${c}/h`) { opportunityCost[c] = gap(moneyUnit[c], r?.gap ?? 'not-observed', 'líquido/h do farm indisponível'); continue; }
    opportunityCost[c] = estimate(r.value * (opportunityCostMs / 3_600_000), moneyUnit[c],
      `${fmt(r.value)}/h × ${fmt(opportunityCostMs / 60_000)} min fora do farm (não descontado)`, input.odds?.version ?? 'farm-f5');
  }

  const currentObs = groups.get(curKey) ?? [];
  groups.delete(curKey);
  const scenarios: BossScenarioF5[] = [{
    bossLevel: currentLevel, editionKey: nowKey, quantity: qtyOk ? q : null, sellOptions,
    odds: odds ? 'known' : 'unknown', rotation, observed: currentObs, expectedNet, forgoneSale, differential, opportunityCostMs,
    ...(scenarioGap ? { gap: scenarioGap } : {}),
    bossId: currentBossId, current: true, prizes: prizesOf(currentObs, input.prizeKinds ?? {}, odds),
    usesPossible: uses, tokensConsumed: consumed, oddsSource: odds?.source ?? null, manualInputs: odds?.source === 'manual',
    opportunityCost, notes,
  }];

  // ── Grupos só de histórico, mais recentes primeiro ──
  const history = [...groups.values()].sort((a, b) => Math.max(...b.map((o) => o.at)) - Math.max(...a.map((o) => o.at)));
  for (const obs of history.slice(0, FARM_LIMITS.maxBossScenarios - 1)) {
    const first = obs[0];
    const unlinked = first.editionKey === null;
    scenarios.push({
      bossLevel: first.bossLevel, editionKey: first.editionKey, quantity: null, sellOptions: [], odds: 'unknown', rotation,
      observed: obs, expectedNet: {}, forgoneSale: {}, differential: {}, opportunityCostMs: null, gap: 'no-odds',
      bossId: first.bossId ?? null, current: false, prizes: prizesOf(obs, input.prizeKinds ?? {}, null),
      usesPossible: null, tokensConsumed: null, oddsSource: null, manualInputs: false, opportunityCost: {},
      notes: [unlinked ? 'observações sem vínculo com edição' : 'histórico: sem odds derivadas do observado'],
    });
  }
  return scenarios;
}

export const compareBoss = compareBossDetailed satisfies CompareBoss;
