// Renderização estática dos painéis de farm com as fixtures de F1. Só marcação: sem Electron, sem rede, sem contas.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AccountView, AutopilotMode } from '../shared/types';
import type { FarmView } from '../shared/farm';
import { unavailable } from '../shared/farm';
import { AccountFarmCard } from '../src/components/AccountFarmCard';
import { FarmGoalGroups } from '../src/components/farm/HomeGoals';
import { FarmObjectivePanel } from '../src/components/farm/ObjectivePanel';
import { FarmTeamPanel } from '../src/components/farm/TeamPanel';
import { FarmVisitPanel } from '../src/components/farm/VisitPanel';
import {
  FX_ACCOUNT_IDS, FX_SLUGS, T0, makeAutopilotConfig, makeFarmView, makeFourAccounts, makeUpgrades, type FarmViewVariant,
} from './farm-f1-fixtures';

// Os ícones do jogo leem o catálogo via useSyncExternalStore (sem snapshot de servidor): trocados por marcas simples.
vi.mock('../src/components/GameIcon', async () => {
  const { createElement: h } = await import('react');
  const mark = (kind: string) => (p: Record<string, unknown>) => h('i', { 'data-kind': kind, 'data-id': String(p.id ?? p.name ?? p.src ?? '') });
  return { GameImg: mark('img'), ItemImage: mark('item'), BallImage: mark('ball'), PokemonSprite: mark('poke'), TypeIcons: mark('types') };
});

const NOW = T0 + 40 * 60_000;

function account(id: string, over: { farm?: FarmView; objective?: 'xp' | 'gold' | 'shiny' | 'drops'; mode?: AutopilotMode; conn?: 'light' | 'visual'; shinyTargetId?: number | null } = {}): AccountView {
  return {
    id, label: `Conta ${id}`, active: true, mode: over.conn ?? 'light', status: 'online', huntSlug: FX_SLUGS.a, hunts: [],
    autopilot: makeAutopilotConfig({ mode: over.mode ?? 'manual', objective: over.objective, shinyTargetId: over.shinyTargetId }),
    engine: { phase: 'route', mode: over.mode ?? 'manual', huntSlug: FX_SLUGS.a, targetSlug: null, lockUntil: NOW + 5 * 60_000, quarantined: [], benchmarks: {}, huntRanking: [], inCenter: false },
    metrics: { xpPerHour: 1, killsPerHour: 1, wipes: 2, startedAt: T0 },
    automation: { economy: undefined, spend: {} },
    bag: { team: [{ id: 10, name: 'Reserva fictícia', level: 50, active: false }] },
    farm: over.farm,
  } as unknown as AccountView;
}

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const objective = (a: AccountView) => html(createElement(FarmObjectivePanel, { account: a, variant: 'journey', now: NOW }));
const visit = (a: AccountView, variant: 'journey' | 'card' = 'card') => html(createElement(FarmVisitPanel, { account: a, variant, now: NOW }));
const team = (a: AccountView) => html(createElement(FarmTeamPanel, { account: a, variant: 'card' }));
const clean = (s: string) => expect(s).not.toMatch(/NaN|undefined|Infinity|\[object/);

describe('F7 · seletor de objetivo', () => {
  it('quatro objetivos, o atual marcado, e Drops liberado só com capacidade', () => {
    const out = objective(account('a', { farm: makeFarmView('ready'), objective: 'gold' }));
    expect(out.match(/role="radio"/g)).toHaveLength(4);
    expect(out).toMatch(/aria-checked="true"[^>]*>[^<]*(<[^>]*>)*[^<]*Ouro/);
    expect(out).not.toMatch(/aria-disabled="true"/);
    clean(out);
  });

  it('sem contrato novo: leitura legada rotulada e Drops desligado, sem remover os três antigos', () => {
    const out = objective(account('a', { objective: 'xp' }));
    expect(out).toContain('Leitura legada');
    expect(out.match(/aria-disabled="true"/g)).toHaveLength(1);
    expect(out).toContain('Disponível quando o app trouxer a leitura nova do farm.');
    for (const label of ['XP', 'Ouro', 'Shiny', 'Drops']) expect(out).toContain(label);
    clean(out);
  });

  it('shiny: campo do alvo só com capacidade; sem ela, aviso e nenhum input', () => {
    const on = objective(account('a', { farm: makeFarmView('ready'), objective: 'shiny', shinyTargetId: 9101 }));
    expect(on).toContain('Espécie #9101');
    expect(on).toContain('Remover alvo');
    expect(on).toContain('Definir alvo');
    expect(on).toContain('Tentativas');
    expect(on).toContain('Chance de aparecer');
    expect(on).toContain('Chance de capturar');
    const legacy = objective(account('a', { objective: 'shiny' }));
    expect(legacy).not.toContain('Definir alvo');
    expect(legacy).toContain('O alvo fica disponível quando o app trouxer a leitura nova do farm.');
    clean(on); clean(legacy);
  });

  it('mostra 1ª e 2ª rota, motivo, precedência, risco, trava e o degrau da Outland', () => {
    const out = objective(account('a', { farm: makeFarmView('ready'), objective: 'drops', mode: 'full' }));
    expect(out).toContain('1ª rota');
    expect(out).toContain('2ª rota');
    expect(out).toContain(FX_SLUGS.b);
    expect(out).toContain('Risco baixo');
    expect(out).toContain('Completo: o plano de Progressão vem antes');
    expect(out).toContain('Trava ·');
    expect(out).toContain('Degrau da Outland');
    expect(out).toContain('Máx. 5');
    expect(out).toContain('Próximo: nível 150');
    expect(out).toContain('Medido e estimado');
    expect(out).toContain('Item #7001');
    clean(out);
  });

  it('modos manual, completo e Visual (retrato antigo) explicam o que prevalece', () => {
    expect(objective(account('a', { farm: makeFarmView('ready'), mode: 'manual' }))).toContain('Manual');
    expect(objective(account('a', { farm: makeFarmView('ready'), mode: 'full' }))).toContain('Completo');
    const visual = objective(account('a', { farm: makeFarmView('legacy'), conn: 'visual' }));
    expect(visual).toContain('Último retrato às');
    expect(visual).not.toContain('1ª rota');
    clean(visual);
  });

  it.each<FarmViewVariant>(['ready', 'warming', 'partial', 'legacy', 'unavailable'])('variante %s renderiza sem valores quebrados', (v) => {
    clean(objective(account('a', { farm: makeFarmView(v) })));
  });
});

describe('F7 · visita atual e zerar medição', () => {
  it('visita, tempo ativo, contexto, três XP, vendas por moeda e comparação com minutos faltantes', () => {
    const out = visit(account('a', { farm: makeFarmView('ready') }));
    expect(out).toContain('Visita atual');
    expect(out).toContain(FX_SLUGS.a);
    expect(out).toContain('40 min ativos');
    expect(out).toContain('XP por origem');
    expect(out).toContain('Treinador');
    expect(out).toContain('Pokémon ativo');
    expect(out).toContain('Reservas (1)');
    expect(out).toContain('Wipes · sessão');
    expect(out).toContain('XP ×1,5');
    expect(out).toContain('Auto Catch');
    expect(out).toContain('Custo incerto');
    expect(out).toContain('30 min comparados');
    expect(out).toContain('Faltam 24 min ativos');
    expect(out).toContain('Zerar medição');
    expect(out).not.toMatch(/disabled=""[^>]*>[^<]*<svg[^>]*>.*Zerar medição/s);
    clean(out);
  });

  it('amostra curta aparece na leitura em aquecimento', () => {
    const out = visit(account('a', { farm: makeFarmView('warming') }));
    expect(out).toContain('Amostra curta');
    clean(out);
  });

  it('sem contrato novo o botão fica desligado e o motivo aparece', () => {
    const out = visit(account('a'));
    expect(out).toContain('Leitura legada');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Zerar medição/s);
    expect(out).toContain('Disponível quando o app trouxer a leitura nova do farm.');
    clean(out);
  });

  it('runtime sem a capacidade de reset mantém o botão desligado com o motivo', () => {
    const out = visit(account('a', { farm: { ...makeFarmView('ready'), capabilities: { reset: false, objectiveDrops: true, shinyTarget: true, prices: true } } }));
    expect(out).toContain('Este runtime ainda não zera a medição.');
    expect(out).toMatch(/<button[^>]*disabled=""/);
  });

  it('retrato do Visual e conta indisponível não oferecem reset', () => {
    const stale = visit(account('a', { farm: makeFarmView('legacy') }));
    expect(stale).toContain('Último retrato às');
    expect(stale).toMatch(/<button[^>]*disabled=""/);
    const gone = visit(account('a', { farm: makeFarmView('unavailable') }));
    expect(gone).toContain('Sem leitura da visita');
    clean(stale); clean(gone);
  });

  it('visita zerada e custo conhecido: sem aviso de custo incerto', () => {
    const view = makeFarmView('ready');
    const out = visit(account('a', { farm: { ...view, current: { ...view.current!, shortSample: false, netGoldPerHour: { value: 100, unit: 'gold/h', source: 'event', status: 'measured' }, consumptionPerHour: { value: 5, unit: 'gold/h', source: 'event', status: 'measured' } } } }));
    expect(out).not.toContain('Custo incerto');
    expect(out).not.toContain('Amostra curta');
  });

  it('disponível mas sem visita aberta: vazio com explicação', () => {
    const out = visit(account('a', { farm: { ...makeFarmView('ready'), current: null } }));
    expect(out).toContain('Nenhuma visita aberta');
  });

  it('o cartão e a tela de hunts usam o mesmo conteúdo', () => {
    const a = account('a', { farm: makeFarmView('ready') });
    expect(visit(a, 'journey')).toContain('class="panel"');
    expect(visit(a, 'card')).not.toContain('class="panel"');
    expect(visit(a, 'journey')).toContain('Faltam 24 min ativos');
  });
});

describe('F7 · cartão da conta', () => {
  const snap = { lives: { watchedMsByAccount: {} } } as never;
  const card = (a: AccountView) => html(createElement(AccountFarmCard, { snap, a, onOpen: () => undefined }));

  it('usa os números líquidos da mesma leitura e a faixa da visita', () => {
    const out = card(account('a', { farm: makeFarmView('warming'), objective: 'xp' }));
    expect(out).toContain('XP líq./h');
    expect(out).toContain('Ouro líq./h');
    expect(out).toContain('Meta XP');
    expect(out).toContain('Amostra curta');
    expect(out).toContain('Custo incerto');
    expect(out).toContain('Degrau 3');
    clean(out);
  });

  it('sem contrato novo mantém o cartão legado, rotulado', () => {
    const out = card(account('a'));
    expect(out).toContain('XP/h');
    expect(out).not.toContain('XP líq./h');
    expect(out).toContain('Leitura legada');
    clean(out);
  });
});

describe('F7 · equipe, XP Share e upgrades', () => {
  it('reservas com vagas livres, estimativa rotulada e upgrades por origem', () => {
    const view = makeFarmView('ready');
    const ups = makeUpgrades();
    const a = account('a', { farm: { ...view, upgrades: [{ ...ups[0], source: 'shop' }, { ...ups[0], id: 'h', source: 'house', cost: { gold: 1000 } }, { ...ups[0], id: 'f', source: 'free', cost: {} }] } });
    const out = team(a);
    expect(out).toContain('XP Share');
    expect(out).toContain('Vaga livre');
    expect(out).toContain('XP/abate est.');
    for (const label of ['Gratuito', 'Casa', 'Loja']) expect(out).toContain(label);
    expect(out).toContain('Gargalo observado · Limpeza e AoE');
    expect(out).toContain('Requisito');
    expect(out).toContain('Orçamento deste cenário');
    expect(out).toContain('Sem orçamento nessa moeda');
    clean(out);
  });

  it('sem gargalo medido orienta o teste pareado, sem afirmar gargalo', () => {
    const view = makeFarmView('ready');
    const out = team(account('a', { farm: { ...view, upgrades: [makeUpgrades()[1]] } }));
    expect(out).toContain('Gargalo não medido');
    expect(out).toContain('compare 30 min com e 30 min sem o upgrade');
    clean(out);
  });

  it('sem equipe identificada, sem contrato e sem leitura têm estados próprios', () => {
    const noTeam = team(account('a', { farm: { ...makeFarmView('ready'), reserves: { entries: [], activeXpPerKill: unavailable('xp', 'no-team'), gap: 'no-team' } } }));
    expect(noTeam).toContain('Sem equipe identificada');
    expect(team(account('a'))).toContain('Leitura legada');
    expect(team(account('a', { farm: makeFarmView('unavailable') }))).toContain('Sem leitura da equipe');
    clean(noTeam);
  });
});

describe('F7 · Início agrupa as contas por meta', () => {
  it('quatro contas: uma em XP e três em drops, totais por unidade e cobertura', () => {
    const records = makeFourAccounts();
    const accounts = records.map((r, i) => account(r.id, { farm: makeFarmView('ready', r.id), objective: i === 0 ? 'xp' : 'drops' }));
    const out = html(createElement(FarmGoalGroups, { accounts, children: (m: AccountView[]) => createElement('p', { className: 'members' }, m.map((x) => x.id).join('|')) }));
    expect(out).toContain('Meta · XP');
    expect(out).toContain('Meta · Drops');
    expect(out).toContain('3 de 3 contas medidas');
    expect(out).toContain('1 de 1 conta medida');
    expect(out).toContain('inclui estimativa');
    expect(out).toContain(FX_ACCOUNT_IDS[1]);
    clean(out);
  });

  it('sem contrato novo cada grupo é rotulado como legado', () => {
    const accounts = [account('a', { objective: 'gold' }), account('b', { objective: 'gold' })];
    const out = html(createElement(FarmGoalGroups, { accounts, children: () => null }));
    expect(out).toContain('Meta · Ouro');
    expect(out).toContain('Leitura legada');
  });
});
