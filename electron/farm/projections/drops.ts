// F5 · projeção de drops por item. Função pura: nenhuma ação, nenhum relógio real, nenhuma rede.
//
// unidades/h = abates elegíveis/h × probabilidade efetiva por abate × quantidade média por sucesso.
//  - Tier e modificadores só entram quando comprovados e ainda não incluídos na chance.
//  - Chance já ajustada não recebe modificador nenhum (não dobra).
//  - Loot (e Lure) só valem para o item cuja regra os lista; nunca para todos os itens.
//  - Observado na sessão fica à parte da expectativa de longo prazo.
//  - Líquido: lote declarado → líquido do lote (F4, injetado) ÷ quantidade × unidades/h. Sem imposto sobre fração.
//  - Coins, Gemas e Diamantes saem lado a lado, nunca somados.
import { FARM_LIMITS, measured } from '../../../shared/farm';
import type {
  BoostEffect, Currency, DropModifier, DropProjection, DropRule, DropTally, ItemId, PriceEvidence, ProjectDrops,
  ProjectDropsInput, Reading, SpeciesId, TierEvidence, VerifiedMarketRules,
} from '../../../shared/farm';
import { clip, estimate, fmt, gap, isNum, judgePrice, netPerUnitFromLot, perHourUnit, pricesFor, usable } from './common';

/** Fatos mínimos para projetar uma pedra de evolução. Sem qualquer um deles não há projeção. */
export interface StoneFacts {
  speciesId: SpeciesId | null;
  /** O membro que recebe a pedra participa do abate de forma elegível. */
  participationEligible: boolean | null;
  type: string | null;
  stage: number | null;
}

/**
 * Entrada de F5. Estende o contrato de F1 só com campos opcionais (adaptador local):
 * o contrato não traz preços nem regras de mercado, sem os quais `netForLot` não tem o que calcular.
 */
export interface ProjectDropsInputF5 extends ProjectDropsInput {
  prices?: readonly PriceEvidence[];
  marketRules?: VerifiedMarketRules | null;
  /** Hora do servidor para julgar a idade do preço e a expiração de boosts. */
  now?: number | null;
  /** Abates/h por espécie, para regras restritas a espécies. Sem isso, regra restrita fica sem projeção. */
  eligibleKillsPerHour?: Partial<Record<SpeciesId, Reading>>;
  /** Itens que são pedras de evolução e seus fatos. */
  stones?: Partial<Record<ItemId, StoneFacts>>;
  /** Tier confirmado: um modificador de tier só vale com o tier ecoado pelo servidor. */
  tier?: TierEvidence | null;
  /** Boosts efetivos. Quando informados, Loot/Lure só valem com o boost ativo. */
  boosts?: readonly BoostEffect[];
}

export interface DropProjectionF5 extends DropProjection {
  /** Modificadores efetivamente aplicados (vazio para chance já ajustada). */
  applied: DropModifier['id'][];
  /** Ressalvas curtas: modificador ignorado, preço fraco, amostra curta. */
  notes: string[];
}

const SHORT_SAMPLE_MS = 30 * 60_000;

function pushNote(notes: string[], text: string): void {
  if (notes.length < FARM_LIMITS.maxNotes && !notes.includes(text)) notes.push(clip(text));
}

/** Observado na sessão: uma única fonte por item (evento > delta de contador > inferido), nunca somadas. */
function observedFor(itemId: ItemId, tallies: readonly DropTally[], observedMs: number): Reading {
  if (!isNum(observedMs) || observedMs <= 0) return gap('units/h', 'not-observed', 'sem tempo observado na sessão');
  const mine = tallies.filter((t) => t.itemId === itemId && isNum(t.qty) && t.qty >= 0);
  const pick = (['event', 'counter-delta', 'inferred'] as const).find((by) => mine.some((t) => t.by === by));
  const qty = pick ? mine.filter((t) => t.by === pick).reduce((s, t) => s + t.qty, 0) : 0;
  const perHour = qty / (observedMs / 3_600_000);
  const extra: Partial<Reading> = { reason: clip(`${fmt(qty)} un. em ${fmt(Math.round(observedMs / 60_000))} min ativos`) };
  if (observedMs < SHORT_SAMPLE_MS) extra.shortSample = true;
  if (pick === 'inferred') return { value: perHour, unit: 'units/h', source: 'derived', status: 'estimated', ...extra };
  return measured(perHour, 'units/h', pick === 'counter-delta' ? 'counter' : 'event', extra);
}

function killRate(rule: DropRule, input: ProjectDropsInputF5): (Reading & { value: number }) | { fail: Reading } {
  const species = rule.eligibleSpecies ?? [];
  if (species.length === 0) {
    const k = input.killsPerHour;
    if (!k || k.unit !== 'kills/h') return { fail: gap('units/h', 'invalid-input', 'abates/h com unidade ambígua') };
    if (!usable(k) || k.value < 0) return { fail: gap('units/h', k?.gap ?? 'not-observed', 'abates/h não medidos') };
    return k;
  }
  let total = 0;
  let anyEstimated = false;
  for (const s of species) {
    const r = input.eligibleKillsPerHour?.[s];
    if (!r || r.unit !== 'kills/h' || !usable(r) || r.value < 0) {
      return { fail: gap('units/h', 'not-observed', 'abates/h das espécies elegíveis não medidos') };
    }
    total += r.value;
    if (r.status === 'estimated') anyEstimated = true;
  }
  return { value: total, unit: 'kills/h', source: 'derived', status: anyEstimated ? 'estimated' : 'measured' };
}

function boostActive(kind: BoostEffect['kind'], boosts: readonly BoostEffect[], now: number | null): boolean {
  return boosts.some((b) => b.kind === kind && (b.expiresAt === null || now === null || b.expiresAt > now));
}

interface Chance { value: number; applied: DropModifier['id'][]; parts: string[] }

function effectiveChance(rule: DropRule, input: ProjectDropsInputF5, notes: string[]): Chance | { fail: Reading } {
  if (rule.chanceKind === 'unknown') {
    return { fail: gap('units/h', rule.chance === null ? 'no-odds' : 'invalid-input', rule.chance === null ? 'chance por abate desconhecida' : 'chance sem unidade definida (base ou ajustada)') };
  }
  if (rule.chance === null) return { fail: gap('units/h', 'no-odds', 'chance por abate desconhecida') };
  if (!isNum(rule.chance) || rule.chance < 0 || rule.chance > 1) {
    return { fail: gap('units/h', 'invalid-input', 'probabilidade inválida: esperado 0–1 por abate') };
  }
  const parts = [fmt(rule.chance)];
  const applied: DropModifier['id'][] = [];
  let p = rule.chance;
  if (rule.chanceKind === 'adjusted') {
    if (rule.modifiers.length) pushNote(notes, 'chance já ajustada: modificadores não reaplicados');
    return { value: p, applied, parts };
  }
  const seen = new Set<DropModifier['id']>();
  const now = input.now ?? null;
  for (const m of rule.modifiers) {
    if (seen.has(m.id)) { pushNote(notes, `${m.id} repetido na regra: ignorado`); continue; }
    seen.add(m.id);
    if (m.alreadyIncluded === true) continue;
    if (!m.proven) { pushNote(notes, `${m.id} não comprovado: não aplicado`); continue; }
    if (m.alreadyIncluded === null) { pushNote(notes, `${m.id}: não se sabe se já está na chance, não aplicado`); continue; }
    if (!isNum(m.multiplier) || m.multiplier <= 0) { pushNote(notes, `${m.id} sem multiplicador válido: não aplicado`); continue; }
    if (m.id === 'tier' && input.tier !== undefined && (input.tier === null || input.tier.current === null)) {
      pushNote(notes, 'tier não confirmado pelo servidor: não aplicado');
      continue;
    }
    if ((m.id === 'loot' || m.id === 'lure') && input.boosts !== undefined && !boostActive(m.id, input.boosts, now)) {
      pushNote(notes, `${m.id === 'loot' ? 'Loot Boost' : 'Lure'} inativo: não aplicado`);
      continue;
    }
    p *= m.multiplier;
    applied.push(m.id);
    parts.push(`${m.id} ${fmt(m.multiplier)}`);
  }
  if (p > 1) return { fail: gap('units/h', 'invalid-input', 'probabilidade efetiva acima de 1: regra incoerente') };
  return { value: p, applied, parts };
}

function stoneBlock(itemId: ItemId, rule: DropRule, input: ProjectDropsInputF5): Reading | null {
  const facts = input.stones?.[itemId];
  if (facts === undefined) return null;
  const missing: string[] = [];
  if (facts.speciesId === null) missing.push('espécie');
  if (facts.type === null || facts.type === '') missing.push('tipo');
  if (facts.stage === null) missing.push('estágio');
  if (facts.participationEligible === null) missing.push('participação');
  if (rule.chance === null || rule.chanceKind === 'unknown') missing.push('chance');
  if (missing.length) return gap('units/h', 'no-catalog', `pedra sem ${missing.join(', ')}`);
  if (facts.participationEligible === false) return gap('units/h', 'below-requirement', 'participação não elegível para a pedra');
  if (rule.eligibleSpecies?.length && facts.speciesId !== null && !rule.eligibleSpecies.includes(facts.speciesId)) {
    return gap('units/h', 'below-requirement', 'espécie fora da regra da pedra');
  }
  return null;
}

function expectedFor(rule: DropRule, input: ProjectDropsInputF5, notes: string[]): { expected: Reading; applied: DropModifier['id'][]; kills: Reading } {
  const kr = killRate(rule, input);
  const kills = 'fail' in kr ? input.killsPerHour : kr;
  const stone = stoneBlock(rule.itemId, rule, input);
  if (stone) return { expected: stone, applied: [], kills };
  if ('fail' in kr) return { expected: kr.fail, applied: [], kills };
  const ch = effectiveChance(rule, input, notes);
  if ('fail' in ch) return { expected: ch.fail, applied: [], kills };
  const q = rule.quantityPerSuccess;
  if (q === null) return { expected: gap('units/h', 'no-catalog', 'quantidade por sucesso desconhecida'), applied: [], kills };
  if (!isNum(q) || q <= 0) return { expected: gap('units/h', 'invalid-input', 'quantidade por sucesso inválida'), applied: [], kills };
  const value = kr.value * ch.value * q;
  const basis = `${fmt(kr.value)} abates/h × ${ch.parts.join(' × ')} × ${fmt(q)} un.`;
  const r = estimate(value, 'units/h', basis, input.rulesVersion || rule.version);
  if (kr.shortSample) r.shortSample = true;
  return { expected: r, applied: ch.applied, kills: kr };
}

function netFor(
  itemId: ItemId, expected: Reading, input: ProjectDropsInputF5, notes: string[],
): Partial<Record<Currency, Reading>> {
  const byCur = pricesFor(input.prices, 'item', itemId);
  if (byCur.size === 0) return { gold: gap('gold/h', 'no-price', 'sem preço do item') };
  const out: Partial<Record<Currency, Reading>> = {};
  const now = input.now ?? null;
  for (const [cur, p] of byCur) {
    const unit = perHourUnit[cur];
    if (!usable(expected)) { out[cur] = gap(unit, expected.gap ?? 'not-observed', 'sem unidades/h esperadas'); continue; }
    const v = judgePrice(p, now);
    if (!v.ok) { out[cur] = gap(unit, v.code, v.reason); pushNote(notes, `${cur}: ${v.reason}; vale só unidades/h`); continue; }
    const lot = netPerUnitFromLot(input.netForLot, input.marketRules, cur, p.asset, v.unitPrice, input.lotQty[itemId]);
    if (!lot.ok) { out[cur] = gap(unit, lot.code, lot.reason); continue; }
    out[cur] = estimate(lot.perUnit * expected.value, unit,
      `líquido do lote de ${fmt(lot.lotQty)} (${fmt(lot.lotNet)}) ÷ ${fmt(lot.lotQty)} × ${fmt(expected.value)} un./h`,
      p.fee?.version ?? input.marketRules?.version ?? input.rulesVersion, 'sale');
  }
  return out;
}

/** Projeção por item, limitada a FARM_LIMITS.maxProjections, na ordem das regras e depois dos itens só observados. */
export function projectDropsDetailed(input: ProjectDropsInputF5): DropProjectionF5[] {
  const byItem = new Map<ItemId, DropRule[]>();
  for (const r of input.rules) byItem.set(r.itemId, [...(byItem.get(r.itemId) ?? []), r]);
  const order: ItemId[] = [...byItem.keys()];
  for (const t of input.observed) if (!byItem.has(t.itemId) && !order.includes(t.itemId)) order.push(t.itemId);

  const out: DropProjectionF5[] = [];
  for (const itemId of order.slice(0, FARM_LIMITS.maxProjections)) {
    const notes: string[] = [];
    const rules = byItem.get(itemId) ?? [];
    const observed = observedFor(itemId, input.observed, input.observedMs);
    if (observed.shortSample) pushNote(notes, 'amostra curta');
    let expected: Reading;
    let applied: DropModifier['id'][] = [];
    let kills = input.killsPerHour;
    let rule: DropRule | null = null;
    if (rules.length === 0) {
      expected = gap('units/h', 'no-catalog', 'item fora do catálogo de drops');
    } else if (rules.length > 1) {
      expected = gap('units/h', 'invalid-input', 'duas regras para o mesmo item: unidade ambígua');
    } else {
      rule = rules[0];
      ({ expected, applied, kills } = expectedFor(rule, input, notes));
    }
    const netPerHour = netFor(itemId, expected, input, notes);
    const proj: DropProjectionF5 = { itemId, expected, observed, netPerHour, killsPerHour: kills, rule, applied, notes };
    if (expected.gap) proj.gap = expected.gap;
    else if (Object.values(netPerHour).every((r) => !usable(r))) proj.gap = Object.values(netPerHour)[0]?.gap ?? 'no-price';
    out.push(proj);
  }
  return out;
}

export const projectDrops = projectDropsDetailed satisfies ProjectDrops;
