// F8b · regressões de integração da UI sobre a leitura do farm: dobras "menos informação", lacunas com motivo e sem confirm() nativo.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AccountView } from '../shared/types';
import type { FarmView } from '../shared/farm';
import { MarketFarmPanel } from '../src/components/farm-market';
import { FarmObjectivePanel } from '../src/components/farm/ObjectivePanel';
import { FarmTeamPanel } from '../src/components/farm/TeamPanel';
import { FarmVisitPanel } from '../src/components/farm/VisitPanel';
import { FX_SLUGS, T0, makeAutopilotConfig, makeFarmView } from './farm-f1-fixtures';

vi.mock('../src/components/GameIcon', async () => {
  const { createElement: h } = await import('react');
  const mark = (kind: string) => (p: Record<string, unknown>) => h('i', { 'data-kind': kind, 'data-id': String(p.id ?? p.name ?? p.src ?? '') });
  return { GameImg: mark('img'), ItemImage: mark('item'), BallImage: mark('ball'), PokemonSprite: mark('poke'), TypeIcons: mark('types') };
});

const NOW = T0 + 40 * 60_000;
function account(farm: FarmView | undefined, objective: 'xp' | 'drops' | 'shiny' = 'xp'): AccountView {
  return {
    id: 'a', label: 'Conta a', active: true, mode: 'light', status: 'online', huntSlug: FX_SLUGS.a, hunts: [],
    autopilot: makeAutopilotConfig({ mode: 'full', objective, shinyTargetId: 9101 }),
    engine: { phase: 'route', mode: 'full', huntSlug: FX_SLUGS.a, targetSlug: null, lockUntil: null, quarantined: [], benchmarks: {}, huntRanking: [], inCenter: false },
    metrics: { xpPerHour: 1, killsPerHour: 1, wipes: 0, startedAt: T0 }, automation: { spend: {} }, bag: { team: [] }, farm,
  } as unknown as AccountView;
}
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const objective = (a: AccountView) => html(createElement(FarmObjectivePanel, { account: a, variant: 'card', now: NOW }));

/** O gatilho de um Details (button com aria-expanded) cujo texto contém `text`: 'false' = recolhido, 'true' = aberto. */
const expandedOf = (out: string, text: string) => new RegExp(`<button[^>]*aria-expanded="(true|false)"[^>]*>(?:(?!</button>).)*?${text}`, 's').exec(out)?.[1] ?? null;
const closedSummary = (out: string, text: string) => expandedOf(out, text) === 'false';

describe('F8b · painéis da feature abrem resumidos', () => {
  it('visita: números principais abertos, XP por origem/vendas/drops e comparação dobrados com resumo', () => {
    const out = html(createElement(FarmVisitPanel, { account: account(makeFarmView('ready')), variant: 'card', now: NOW }));
    expect(closedSummary(out, 'XP por origem, vendas e drops da visita')).toBe(true);
    expect(closedSummary(out, 'Comparar visitas · 30 min:')).toBe(true);
    expect(out).toContain('Zerar medição');
  });

  it('rota: shiny e drops dobrados quando não são o objetivo, abertos quando são', () => {
    expect(closedSummary(objective(account(makeFarmView('ready'), 'xp')), 'Leitura shiny · alvo #9101')).toBe(true);
    expect(closedSummary(objective(account(makeFarmView('ready'), 'xp')), 'Drops por hora')).toBe(true);
    const shiny = objective(account(makeFarmView('ready'), 'shiny'));
    expect(expandedOf(shiny, 'Leitura shiny')).toBe('true');
  });

  it('equipe: upgrades por gargalo dobrados, XP Share à vista', () => {
    const out = html(createElement(FarmTeamPanel, { account: account(makeFarmView('ready')), variant: 'card' }));
    expect(closedSummary(out, 'Upgrades por gargalo \\(')).toBe(true);
    expect(out).toContain('XP Share');
  });

  it('mercado parcial: seção sem dado diz "sem leitura" em vez de contar 0', () => {
    const f = { ...makeFarmView('partial'), prices: [], boss: [], projections: [] };
    const out = html(createElement(MarketFarmPanel, { account: { ...account(f), recentDrops: [], recentCaptures: [] } }));
    expect(out).toContain('Sem preço lido');
    expect(out).toContain('Sem cenário');
    expect(out).not.toMatch(/font-normal text-mute">0</);
  });
});

describe('F8b · lacunas aparecem como indisponível com motivo', () => {
  it('sem tier numa rota Outland: degrau indisponível, nunca 0', () => {
    const base = makeFarmView('ready');
    const f: FarmView = { ...base, tier: null, decision: base.decision && { ...base.decision, winner: base.decision.winner && { ...base.decision.winner, tier: null } } };
    const out = objective(account(f, 'drops'));
    expect(out).toContain('Degrau da Outland');
    expect(out).toContain('Indisponível');
    expect(out).toContain('Nenhum valor é assumido');
  });

  it('conta legada, sem objetivo de drops: nenhum bloco de degrau inventado', () => {
    expect(objective(account(undefined))).not.toContain('Degrau da Outland');
  });
});

describe('F8b · diálogos', () => {
  it('nenhum confirm()/alert()/prompt() nativo no renderer', () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
    walk(path.resolve(__dirname, '../src'));
    const offenders = files.filter((f) => /(^|[^.\w])(confirm|alert|prompt)\(/.test(fs.readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')));
    expect(offenders.map((f) => path.relative(process.cwd(), f))).toEqual([]);
  });
});
