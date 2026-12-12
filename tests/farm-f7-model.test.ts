import { describe, expect, it } from 'vitest';
import { measured, unavailable } from '../shared/farm';
import type { Money, ResetMeasurementResult } from '../shared/farm';
import {
  boostText, comparisonText, counterText, createResetStore, decisionText, farmGate, fmtMinutes, fmtNumber, homeGroups, lockLeftMs,
  moneyEntries, objectiveOf, objectiveOptions, objectivePatch, parseBudget, parseShinyTarget, projectionRows, readingText, reserveText,
  resetView, shinyText, shinyTargetPatch, tierText, upgradeGroups, visitText, observedBottleneck, loadBudgetInput, saveBudgetInput,
} from '../src/lib/farm';
import {
  FX_ACCOUNT_IDS, FX_ITEM, FX_SLUGS, HOUR, MIN, T0, makeAutopilotConfig, makeBossNoOdds, makeComparisons, makeCurrent, makeDecision, makeFarmView,
  makeProjections, makeReserves, makeTier, makeUpgrades, counter,
} from './farm-f1-fixtures';

/** O compacto do Intl usa espaço sem quebra: normaliza para comparar. */
const sp = (s: string) => s.replace(/\s/g, ' ');

describe('F7 · leituras: ausente, zero e estimado são três coisas', () => {
  it('traço para null e para campo ausente, 0 para zero observado', () => {
    expect(readingText(unavailable('xp/h', 'unknown-cost')).text).toBe('—');
    expect(readingText(unavailable('xp/h', 'unknown-cost')).note).toBe('Custo desconhecido');
    expect(readingText(undefined).kind).toBe('missing');
    expect(readingText(measured(0, 'deaths/h'))).toMatchObject({ text: '0', kind: 'zero', unit: 'mortes/h' });
    expect(readingText({ value: null, unit: 'xp/h', source: 'none', status: 'measured' }).text).toBe('—');
  });

  it('estimativa leva til e nota; parcial e amostra curta ficam à parte', () => {
    expect(readingText(measured(18, 'units/h', 'derived', { status: 'estimated' }))).toMatchObject({ text: '~18', kind: 'estimate', note: 'Estimativa' });
    const partial = readingText(measured(900, 'gold/h', 'event', { status: 'partial', gap: 'ambiguous-interval', shortSample: true }));
    expect(partial.kind).toBe('partial');
    expect(partial.note).toBe('Intervalo ambíguo · Amostra curta');
  });

  it('formata sinal, minutos e números sem NaN', () => {
    expect(sp(readingText(measured(30_000, 'xp/h'), { signed: true, compact: true }).text)).toBe('+30 mil');
    expect(readingText(measured(-5, 'gold/h'), { signed: true }).text).toBe('-5');
    expect(fmtNumber(NaN)).toBe('—');
    expect(fmtMinutes(0)).toBe('< 1 min');
    expect(fmtMinutes(95 * MIN)).toBe('1 h 35 min');
    expect(fmtMinutes(null)).toBe('—');
  });

  it('contadores e dinheiro mantêm null, zero e chave ausente distintos', () => {
    expect(counterText(counter(null))).toMatchObject({ text: '—', missing: true });
    expect(counterText(counter(0))).toMatchObject({ text: '0', missing: false });
    expect(counterText(counter(5, 'inferred'))).toMatchObject({ ambiguous: true });
    expect(moneyEntries({ gold: 0, orb: null })).toEqual([
      { currency: 'gold', text: '0', known: true }, { currency: 'orb', text: '—', known: false },
    ]);
    expect(moneyEntries({})).toEqual([]);
    expect(moneyEntries(undefined)).toEqual([]);
  });
});

describe('F7 · contrato na conta', () => {
  it('sem farm é leitura legada e todos os controles novos ficam desligados', () => {
    const g = farmGate({});
    expect(g).toMatchObject({ state: 'legacy', legacy: true, canReset: false, canDrops: false, canShinyTarget: false, current: null });
    const drops = objectiveOptions(g).find((o) => o.id === 'drops');
    expect(drops).toMatchObject({ enabled: false });
    expect(drops?.reason).toMatch(/leitura nova/);
    expect(objectiveOptions(g).filter((o) => o.enabled).map((o) => o.id)).toEqual(['xp', 'gold', 'shiny']);
  });

  it('cada disponibilidade tem o seu estado', () => {
    expect(farmGate({ farm: makeFarmView('ready') })).toMatchObject({ state: 'ready', canReset: true, canDrops: true, canShinyTarget: true });
    expect(farmGate({ farm: makeFarmView('warming') }).state).toBe('loading');
    expect(farmGate({ farm: makeFarmView('partial') }).state).toBe('partial');
    const stale = farmGate({ farm: makeFarmView('legacy') });
    expect(stale).toMatchObject({ state: 'stale', canReset: false, current: null });
    expect(farmGate({ farm: makeFarmView('unavailable') })).toMatchObject({ state: 'unavailable', canReset: false });
  });

  it('capacidade desligada no runtime desliga o controle mesmo com o contrato presente', () => {
    const view = { ...makeFarmView('ready'), capabilities: { reset: false, objectiveDrops: false, shinyTarget: false, prices: false } };
    const g = farmGate({ farm: view });
    expect(g).toMatchObject({ canReset: false, canDrops: false, canShinyTarget: false, legacy: false });
    expect(objectiveOptions(g).find((o) => o.id === 'drops')?.reason).toMatch(/runtime/);
  });

  it('o seletor só grava o objetivo, nunca modo nem permissão', () => {
    expect(objectivePatch('drops')).toEqual({ objective: 'drops' });
    expect(shinyTargetPatch(9101)).toEqual({ shinyTargetId: 9101 });
    expect(shinyTargetPatch(null)).toEqual({ shinyTargetId: null });
    expect(objectiveOf(makeAutopilotConfig())).toBe('xp');
    expect(objectiveOf(makeAutopilotConfig({ objective: 'drops' }))).toBe('drops');
  });

  it('alvo shiny inválido não chega ao main', () => {
    expect(parseShinyTarget('9101')).toEqual({ ok: true, id: 9101 });
    expect(parseShinyTarget(' #25 ')).toEqual({ ok: true, id: 25 });
    expect(parseShinyTarget('')).toEqual({ ok: true, id: null });
    for (const bad of ['0', '-3', '1.5', 'abc', '1000000', '12 34', '1e3']) expect(parseShinyTarget(bad).ok, bad).toBe(false);
  });
});

describe('F7 · decisão da rota, tier e shiny', () => {
  it('mostra 1ª e 2ª rota, precedência, motivo e unidade do objetivo efetivo', () => {
    const d = decisionText(makeDecision());
    expect(d).toMatchObject({ requested: 'drops', effective: 'drops', precedence: 'Completo: o plano de Progressão vem antes', metricLabel: 'Meta Drops', evidence: 'mixed', estimated: true });
    expect(d?.winner?.name).toBe(FX_SLUGS.b);
    expect(d?.alternative?.name).toBe(FX_SLUGS.a);
    expect(d?.winner?.risk).toEqual({ label: 'baixo', tone: 'ok' });
    expect(d?.blockers[0]).toMatchObject({ slug: FX_SLUGS.outland, text: 'abaixo do nível 150' });
    expect(decisionText(null)).toBeNull();
  });

  it('pedido e efetivo diferentes aparecem como substituição, e o conflito de modo é um estado próprio', () => {
    const base = makeDecision();
    const over = decisionText({ ...base, requestedObjective: 'shiny', effectiveObjective: 'xp', precedence: 'full-progression' });
    expect(over).toMatchObject({ overridden: true, conflict: false, metricLabel: 'Meta XP' });
    const conflict = decisionText({ ...base, requestedObjective: 'shiny', effectiveObjective: 'xp', precedence: 'objective-conflict' });
    expect(conflict?.conflict).toBe(true);
  });

  it('base estimada pelo catálogo é marcada como estimada', () => {
    const base = makeDecision();
    const d = decisionText({ ...base, winner: { ...base.winner!, basis: 'catalog-estimate' }, evidence: 'estimated' });
    expect(d?.winner?.basis).toEqual({ label: 'Base estimada pelo catálogo', estimated: true });
    expect(d?.evidenceLabel).toBe('Estimado');
  });

  it('degrau pedido sem eco é "pendente"; atual, máximo, próximo nível, multiplicador e origem aparecem', () => {
    expect(tierText(makeTier({ current: 3, requested: 4 }))).toMatchObject({ current: 'Degrau 3', pending: true, allowedMax: 'Máx. 5', next: 'Próximo: nível 150', multiplier: '×2', source: 'fixture' });
    expect(tierText(makeTier({ current: null, requested: 2, multiplier: null, baseKnown: false }))).toMatchObject({ current: 'Não confirmado', pending: true, multiplier: '×—' });
    expect(tierText(makeTier({ baseKnown: false }))?.note).toMatch(/probabilidade/);
    expect(tierText(null)).toBeNull();
  });

  it('shiny separa vistos, tentativas, capturas e as duas chances', () => {
    const s = shinyText(makeFarmView('ready').shiny);
    expect(s).toMatchObject({ targetId: 9101, stock: '40', autoCatch: 'Não lido', lure: 'Não lido' });
    expect(s?.volume.text).toBe('300');
    expect(s?.seen).toMatchObject({ text: '0', missing: false });
    expect(s?.appear).toMatchObject({ text: '—', kind: 'missing' });
    expect(s?.capture.note).toBe('Sem chance conhecida');
    expect(shinyText(null)).toBeNull();
  });

  it('projeções: esperado e observado à parte, item repetido entre alternativas conta uma vez', () => {
    const [p] = makeProjections();
    const rows = projectionRows([p, p, { ...p, expected: measured(99, 'units/h') }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ itemId: FX_ITEM.drop, chance: 'Chance base' });
    expect(rows[0].expected.text).toBe('~18');
    expect(rows[0].observed).toMatchObject({ text: '0', kind: 'zero' });
    expect(rows[0].net).toEqual([{ currency: 'gold', reading: expect.objectContaining({ text: expect.stringMatching(/^~16,8\smil$/) }) }]);
  });

  it('a trava só aparece enquanto vale', () => {
    expect(lockLeftMs(T0 + 5 * MIN, T0)).toBe(5 * MIN);
    expect(lockLeftMs(T0 - 1, T0)).toBe(0);
    expect(lockLeftMs(null, T0)).toBe(0);
  });
});

describe('F7 · visita atual', () => {
  const now = T0 + 40 * MIN;

  it('amostra curta, custo incerto e contexto', () => {
    const t = visitText(makeFarmView('warming').current!, now);
    expect(t).toMatchObject({ slug: FX_SLUGS.a, shortSample: true, costUncertain: true, teamSize: 2 });
    expect(t.netGold).toMatchObject({ text: '—', note: 'Custo desconhecido' });
    expect(t.consumption.kind).toBe('missing');
    expect(t.deaths).toMatchObject({ text: '0', kind: 'zero' });
    expect(t.boosts[0]).toMatchObject({ label: 'XP', multiplier: '×1,5', expired: false });
    expect(t.automation).toEqual([
      { id: 'auto-ball', label: 'Auto Catch', state: 'Ligado', on: true }, { id: 'lure', label: 'Lure', state: 'Não lido', on: null },
    ]);
  });

  it('custo conhecido e consumo lido tiram o aviso', () => {
    const t = visitText(makeCurrent(FX_ACCOUNT_IDS[0], { netGoldPerHour: measured(30_000, 'gold/h'), consumptionPerHour: measured(5_000, 'gold/h'), shortSample: false }), now);
    expect(t.costUncertain).toBe(false);
    expect(t.shortSample).toBe(false);
  });

  it('os três XP ficam separados e a soma das reservas é parcial quando um membro não foi lido', () => {
    const c = makeCurrent();
    const ok = visitText(c, now);
    expect(sp(ok.trainerXp.text)).toBe('20 mil');
    expect(sp(ok.activeXp.text)).toBe('14 mil');
    expect(ok.reservesXp).toEqual({ text: '700', partial: false, count: 1 });
    const mixed = visitText({ ...c, xp: { ...c.xp, reserves: [...c.xp.reserves, { pokemonId: null, speciesId: null, role: 'reserve', xp: null, by: 'event' }] } }, now);
    expect(mixed.reservesXp).toEqual({ text: '700', partial: true, count: 2 });
    const none = visitText({ ...c, xp: { ...c.xp, reserves: [] } }, now);
    expect(none.reservesXp).toEqual({ text: '—', partial: false, count: 0 });
  });

  it('vendas por moeda e drops sem inventar valores', () => {
    const t = visitText(makeCurrent(FX_ACCOUNT_IDS[0], { sales: { gold: 0, orb: 120 }, drops: [{ itemId: 7001, qty: 3, by: 'event' }, { itemId: 7002, qty: 1, by: 'inferred' }] }), now);
    expect(t.sales.map((s) => `${s.currency}:${s.text}`)).toEqual(['gold:0', 'orb:120']);
    expect(t.drops).toEqual([{ itemId: 7001, qty: '3', ambiguous: false }, { itemId: 7002, qty: '1', ambiguous: true }]);
  });

  it('boost expirado e sem prazo', () => {
    expect(boostText({ id: 'b', kind: 'loot', multiplier: null, expiresAt: now - 1, source: 'state' }, now)).toMatchObject({ expired: true, left: 'expirou', multiplier: 'ativo' });
    expect(boostText({ id: 'b', kind: 'lure', multiplier: 2, expiresAt: null, source: 'state' }, now)).toMatchObject({ expired: false, left: 'sem prazo lido' });
    expect(boostText({ id: 'b', kind: 'xp', multiplier: 1.5, expiresAt: now + 90 * MIN, source: 'state' }, now).left).toBe('1 h 30 min');
  });
});

describe('F7 · comparação de 30 e 60 min', () => {
  it('pronta mostra deltas com sinal; faltando mostra os minutos; incompatível lista as divergências', () => {
    const [ready, missing] = makeComparisons().map(comparisonText);
    expect(ready).toMatchObject({ status: 'ready', headline: '30 min comparados' });
    expect(ready.deltas[0]).toMatchObject({ label: 'XP/h' });
    expect(sp(ready.deltas[0].reading.text)).toBe('+30 mil');
    expect(ready.deltas[1].reading.text).toBe('—');
    expect(missing).toMatchObject({ status: 'missing', headline: 'Faltam 24 min ativos', deltas: [] });
    const inc = comparisonText({ windowMin: 60, status: 'incompatible', minutesMissing: null, a: null, b: null, deltas: null, divergent: ['tier', 'boosts'], gap: 'conflict' });
    expect(inc).toMatchObject({ headline: 'Visitas não comparáveis', divergent: ['degrau', 'boosts'] });
  });
});

describe('F7 · zerar medição', () => {
  const ok = (visitId: string): ResetMeasurementResult => ({ ok: true, visitId });
  const deferred = () => {
    let resolve!: (r: ResetMeasurementResult) => void;
    const promise = new Promise<ResetMeasurementResult>((r) => { resolve = r; });
    return { promise, resolve };
  };

  it('pendente, resultado e erro, sempre na conta que pediu', async () => {
    const a = deferred();
    const calls: [string, string][] = [];
    const store = createResetStore({ api: () => (id, v) => { calls.push([id, v]); return id === 'a' ? a.promise : Promise.resolve({ ok: false, error: 'visit-mismatch' }); }, now: () => T0 });
    const first = store.run('a', 'v1');
    expect(store.get('a').kind).toBe('pending');
    // Troca rápida: a conta B não herda o pendente de A e tem o seu erro.
    expect(store.get('b').kind).toBe('idle');
    await store.run('b', 'v9');
    expect(store.get('b')).toMatchObject({ kind: 'error', error: 'visit-mismatch' });
    expect(store.get('a').kind).toBe('pending');
    // Clique repetido em A não dispara outra chamada.
    await store.run('a', 'v1');
    expect(calls).toEqual([['a', 'v1'], ['b', 'v9']]);
    a.resolve(ok('v2'));
    await first;
    expect(store.get('a')).toMatchObject({ kind: 'done', newVisitId: 'v2' });
  });

  it('sem IPC é "não suportado", e falha de transporte é erro de IPC', async () => {
    const none = createResetStore({ api: () => undefined, now: () => T0 });
    await none.run('a', 'v1');
    expect(none.get('a')).toMatchObject({ kind: 'error', error: 'unsupported' });
    const boom = createResetStore({ api: () => () => Promise.reject(new Error('x')), now: () => T0 });
    await boom.run('a', 'v1');
    expect(boom.get('a')).toMatchObject({ kind: 'error', error: 'ipc' });
  });

  it('resultado de outra visita some da tela', () => {
    expect(resetView({ kind: 'done', expectedVisitId: 'v1', newVisitId: 'v2', at: T0 }, 'v2')).toEqual({ kind: 'done', at: T0 });
    expect(resetView({ kind: 'done', expectedVisitId: 'v1', newVisitId: 'v2', at: T0 }, 'v3')).toEqual({ kind: 'idle' });
    expect(resetView({ kind: 'error', expectedVisitId: 'v1', error: 'busy', at: T0 }, 'v1')).toMatchObject({ kind: 'error', text: 'Outro reset está em andamento.' });
    expect(resetView({ kind: 'error', expectedVisitId: 'v1', error: 'busy', at: T0 }, 'v2')).toEqual({ kind: 'idle' });
    expect(resetView({ kind: 'pending', expectedVisitId: 'v1', startedAt: T0 }, null)).toEqual({ kind: 'pending' });
  });

  it('descartar o aviso não mexe num reset em andamento', async () => {
    const d = deferred();
    const store = createResetStore({ api: () => () => d.promise, now: () => T0 });
    const run = store.run('a', 'v1');
    store.dismiss('a');
    expect(store.get('a').kind).toBe('pending');
    d.resolve(ok('v2'));
    await run;
    store.dismiss('a');
    expect(store.get('a').kind).toBe('idle');
  });
});

describe('F7 · equipe, reservas e orçamento local', () => {
  it('0, 1 e 4 reservas; a estimativa é rotulada e o medido vem à parte', () => {
    expect(reserveText(makeReserves(0))).toMatchObject({ rows: [], slots: 4, gap: 'Sem equipe identificada' });
    const one = reserveText(makeReserves(1));
    expect(one?.rows).toHaveLength(1);
    expect(one?.rows[0].estimate).toMatchObject({ text: '~10', kind: 'estimate' });
    expect(one?.rows[0].measured.text).toBe('2.000');
    expect(one?.activeXpPerKill.text).toBe('200');
    expect(reserveText(makeReserves(4))?.rows).toHaveLength(4);
    expect(reserveText(null)).toBeNull();
  });

  it('orçamento: vazio ≠ zero, inválido é ignorado e apontado', () => {
    expect(parseBudget({ gold: '1000', orb: '', diamonds: '0' })).toEqual({ budget: { gold: 1000, diamonds: 0 }, invalid: [] });
    expect(parseBudget({ gold: '12a', orb: '-5', diamonds: '1.5' }).invalid).toEqual(['gold', 'orb', 'diamonds']);
    expect(parseBudget({})).toEqual({ budget: {}, invalid: [] });
  });

  it('upgrades agrupados por origem, com o que cabe no orçamento primeiro, sem recalcular custos', () => {
    const base = makeUpgrades();
    const list = [
      { ...base[0], id: 'shop-pricey', source: 'shop' as const, cost: { orb: 900 } },
      { ...base[0], id: 'shop-cheap', source: 'shop' as const, cost: { orb: 50 } },
      { ...base[0], id: 'house-1', source: 'house' as const, cost: { gold: 1_000 } },
      { ...base[0], id: 'free-1', source: 'free' as const, cost: {} },
    ];
    const groups = upgradeGroups(list, { orb: 100 });
    expect(groups.map((g) => g.label)).toEqual(['Gratuito', 'Casa', 'Loja']);
    expect(groups[0].items[0]).toMatchObject({ id: 'free-1', fit: 'free', fitLabel: 'Sem custo' });
    expect(groups[1].items[0]).toMatchObject({ id: 'house-1', fit: 'mixed-currency', fitLabel: 'Sem orçamento nessa moeda' });
    expect(groups[2].items.map((i) => `${i.id}:${i.fit}`)).toEqual(['shop-cheap:fits', 'shop-pricey:over-budget']);
    // Orçamento zero e custo desconhecido são avisos distintos.
    expect(upgradeGroups([{ ...base[0], cost: { orb: 10 } }], { orb: 0 })[0].items[0].fit).toBe('budget-zero');
    expect(upgradeGroups([{ ...base[0], cost: { orb: null } }], { orb: 10 })[0].items[0].fit).toBe('unknown-cost');
  });

  it('gargalo só é afirmado quando algum cenário o conhece; duração e pré-requisito vêm opcionais do main', () => {
    expect(observedBottleneck(makeUpgrades())).toBe('Limpeza e AoE');
    expect(observedBottleneck([makeUpgrades()[1]])).toBeNull();
    const withExtras = { ...makeUpgrades()[0], boost: { kind: 'loot', durationMs: 2 * HOUR }, prerequisitesMet: false };
    const [g] = upgradeGroups([withExtras as never], { orb: 1000 });
    expect(g.items[0]).toMatchObject({ duration: '2 h 00 min', prerequisites: 'Pré-requisito faltando' });
    expect(upgradeGroups([makeUpgrades()[0]], {})[0].items[0].duration).toBeNull();
  });

  it('orçamento guardado por conta no storage local, sem quebrar sem storage', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveBudgetInput('a', { gold: '10', orb: '5' }, storage);
    expect(loadBudgetInput('a', storage)).toEqual({ gold: '10', orb: '5' });
    expect(loadBudgetInput('b', storage)).toEqual({});
    mem.set('pokeauto:farm-budget:v1:c', '{nope');
    expect(loadBudgetInput('c', storage)).toEqual({});
    expect(loadBudgetInput('a', undefined)).toEqual({});
    expect(() => saveBudgetInput('a', {}, undefined)).not.toThrow();
  });
});

describe('F7 · Início: contas por meta, totais por unidade e moeda', () => {
  const acct = (id: string, objective: 'xp' | 'gold' | 'shiny' | 'drops', farm?: ReturnType<typeof makeFarmView>) => ({ id, autopilot: makeAutopilotConfig({ objective }), farm });

  it('uma principal em XP e três em drops formam dois grupos', () => {
    const groups = homeGroups([
      acct('main', 'xp', makeFarmView('ready', 'main')),
      ...['a', 'b', 'c'].map((id) => acct(id, 'drops', makeFarmView('ready', id))),
    ]);
    expect(groups.map((g) => [g.objective, g.accountIds])).toEqual([['xp', ['main']], ['drops', ['a', 'b', 'c']]]);
    const xp = groups[0].totals[0];
    expect(xp).toMatchObject({ label: 'XP líquido', counted: 1, of: 1 });
    expect(sp(xp.total.text)).toBe('115 mil');
    // O mesmo item nas três contas soma as taxas das contas (uma por conta) e a cobertura é 3 de 3.
    const item = groups[1].totals[0];
    expect(item).toMatchObject({ key: `item-${FX_ITEM.drop}`, counted: 3, of: 3, estimated: true });
    expect(item.total.text).toBe('~54');
  });

  it('o mesmo drop em alternativas da mesma conta não dobra', () => {
    const [p] = makeProjections();
    const view = { ...makeFarmView('ready'), projections: [p, { ...p }, { ...p }] };
    const [g] = homeGroups([acct('a', 'drops', view)]);
    expect(g.totals).toHaveLength(1);
    expect(g.totals[0].total.text).toBe('~18');
  });

  it('cobertura parcial: conta sem leitura não entra na soma e a divisão aparece', () => {
    const [g] = homeGroups([acct('a', 'xp', makeFarmView('ready')), acct('b', 'xp', makeFarmView('unavailable')), acct('c', 'xp')]);
    expect(g.totals[0]).toMatchObject({ counted: 1, of: 3 });
    expect(g.legacy).toBe(false);
  });

  it('sem nenhum contrato novo o grupo é legado e não tem total', () => {
    const [g] = homeGroups([acct('a', 'gold'), acct('b', 'gold')]);
    expect(g).toMatchObject({ legacy: true, objective: 'gold' });
    expect(g.totals[0]).toMatchObject({ counted: 0, of: 2 });
    expect(g.totals[0].total.text).toBe('—');
  });

  it('vendas ficam em linhas por moeda, sem somar Ouro com Gemas', () => {
    const v = (sales: Money) => ({ ...makeFarmView('ready'), current: makeCurrent(undefined, { sales }) });
    const [g] = homeGroups([acct('a', 'xp', v({ gold: 100, orb: 5 })), acct('b', 'xp', v({ gold: 50 }))]);
    expect(g.currencies.map((c) => [c.currency, c.totals[0].total.text, c.totals[0].counted])).toEqual([['gold', '150', 2], ['orb', '5', 1]]);
  });

  it('meta pedida vem só de autopilot.objective (sem segundo estado)', () => {
    expect(homeGroups([{ id: 'x', autopilot: makeAutopilotConfig(), farm: undefined }])[0].objective).toBe('xp');
  });
});

describe('F7 · chaves sem vazamento de contrato', () => {
  it('as saídas dos modelos são serializáveis em JSON e não carregam funções', () => {
    const view = makeFarmView('ready');
    const out = {
      decision: decisionText(view.decision), shiny: shinyText(view.shiny), visit: visitText(view.current!, T0), proj: projectionRows(view.projections),
      comps: view.comparisons.map(comparisonText), up: upgradeGroups(view.upgrades, { orb: 500 }), res: reserveText(view.reserves), boss: makeBossNoOdds().bossLevel,
    };
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
    expect(JSON.stringify(out)).not.toMatch(/NaN|undefined|Infinity/);
  });
});
