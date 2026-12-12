import { describe, expect, it } from 'vitest';
import { DayTracker, buildAccountInsights, parseCatalog, readBoosts, readInventory, dayKey } from '../electron/insights';
import { isAllowedVoteUrl, looksLikeVoteSubmit } from '../electron/vote-rules';
import { itemIconUrl } from '../shared/insights';
import { groupItems, splitSale } from '../src/components/ActivityView';
import { huntPlan } from '../src/components/PokeIdleDetails';

const catalog = parseCatalog([
  { id: 70000, name: 'Boss Token', category: 'misc', npcPrice: 5000, icon: 'ignored.png' },
  { id: 100, name: 'Bug Wing', category: 'drop', npcPrice: 12, icon: 'site/assets/items/bug-wing.png' },
  { id: 200, name: 'Potion', category: 'heal', npcPrice: 30, icon: 'p.png' },
]);

describe('parseCatalog', () => {
  it('usa o ícone fixo do cliente quando existe e lê preço e categoria', () => {
    expect(catalog.get('70000')).toMatchObject({ name: 'Boss Token', npcPrice: 5000, icon: '/img/itens/boss-token.png' });
    expect(catalog.get('100')?.icon).toBe('site/assets/items/bug-wing.png');
  });
});

describe('itemIconUrl', () => {
  it('monta a URL como o jogo: absoluto do site ou /assets/ para relativo', () => {
    expect(itemIconUrl('/img/itens/boss-token.png')).toBe('https://pokeidle.io/img/itens/boss-token.png');
    expect(itemIconUrl('site/assets/items/x.png')).toBe('https://pokeidle.io/assets/site/assets/items/x.png');
    expect(itemIconUrl(null)).toBeNull();
    expect(itemIconUrl('javascript:alert(1)')).toBeNull();
    expect(itemIconUrl('../../etc')).toBeNull();
  });
});

describe('DayTracker', () => {
  const now = new Date(2026, 11, 11, 12).getTime();
  it('agrupa drops por item, soma ouro e abates e ignora morte do nosso time', () => {
    const t = new DayTracker(now, () => catalog);
    t.ingest({ ev: [
      { k: 'morte', quem: 'selvagem', ouro: 40, drops: [{ itemId: 100, nome: 'Bug Wing', qtd: 2 }] },
      { k: 'morte', quem: 'selvagem', ouro: 10, drops: [{ itemId: 100, qtd: 1 }, { nome: 'Boss Token', qtd: 1 }] },
      { k: 'morte', quem: 'time', ouro: 999 },
      { k: 'capturado', pokemon: { nome: 'Pidgey', shiny: true } },
      { k: 'marketVendido', descricao: 'Boss Token x1', valor: 4500, moeda: 'gold' },
    ] }, now);
    const d = t.view(now);
    expect(d.kills).toBe(2);
    expect(d.gold).toBe(50);
    expect(d.captures).toBe(1);
    expect(d.shinies).toEqual(['Pidgey']);
    expect(d.drops.map((x) => [x.name, x.qty, x.npcPrice])).toEqual([['Boss Token', 1, 5000], ['Bug Wing', 3, 12]]);
    expect(d.sales[0]).toMatchObject({ value: 4500, currency: 'gold' });
  });
  it('zera na virada do dia', () => {
    const t = new DayTracker(now, () => catalog);
    t.ingest({ ev: [{ k: 'morte', quem: 'selvagem', ouro: 5 }] }, now);
    const next = now + 24 * 3_600_000;
    expect(t.view(next).gold).toBe(0);
    expect(t.view(next).day).toBe(dayKey(next));
  });
});

describe('readBoosts', () => {
  const now = 1_000_000;
  it('converte o relógio do servidor e descarta o que acabou', () => {
    const skew = 500; // local = servidor + 500
    const b = readBoosts({
      loja: { boosts: { xp: 1_600_000, captura: 900_000 } },
      twitch: { bonus: { shiny: 2_000_000, xp: 0 } },
      kick: { bonus: {} },
    }, skew, now);
    expect(b.map((x) => [x.source, x.key, x.until])).toEqual([['loja', 'xp', 1_600_500], ['twitch', 'shiny', 2_000_500]]);
  });
  it('estado vazio não quebra', () => { expect(readBoosts({}, 0, now)).toEqual([]); });
});

describe('readInventory', () => {
  it('ignora insumos, trava da automação e itens sem preço; ordena pelo valor total', () => {
    const inv = readInventory({ items: { 70000: 2, 100: 50, 200: 99, 999: 5 }, automation: { itensPresos: { 70000: 1 } } }, catalog);
    expect(inv.top.map((i) => [i.id, i.qty])).toEqual([['70000', 1], ['100', 50]]);
    expect(inv.value).toBe(5000 + 600);
  });
});

describe('buildAccountInsights', () => {
  it('sem estado devolve hasState=false', () => {
    const today = new DayTracker(0).view(0);
    expect(buildAccountInsights('a', null, catalog, 0, today).hasState).toBe(false);
  });
});

describe('janela de voto', () => {
  it('só navega no IdleHub, no login e nos captchas', () => {
    expect(isAllowedVoteUrl('https://idlehub.io/jogo/pokeidle-io?votar=1')).toBe(true);
    expect(isAllowedVoteUrl('https://accounts.google.com/o/oauth2/auth')).toBe(true);
    expect(isAllowedVoteUrl('http://idlehub.io/')).toBe(false);
    expect(isAllowedVoteUrl('https://evil.example/idlehub.io')).toBe(false);
    expect(isAllowedVoteUrl('https://idlehub.io.evil.example/')).toBe(false);
  });
  it('só vê voto em POST 2xx do IdleHub com "vot" no caminho', () => {
    expect(looksLikeVoteSubmit({ method: 'POST', url: 'https://idlehub.io/api/votar', statusCode: 200 })).toBe(true);
    expect(looksLikeVoteSubmit({ method: 'GET', url: 'https://idlehub.io/api/votar', statusCode: 200 })).toBe(false);
    expect(looksLikeVoteSubmit({ method: 'POST', url: 'https://idlehub.io/api/votar', statusCode: 429 })).toBe(false);
    expect(looksLikeVoteSubmit({ method: 'POST', url: 'https://other.io/votar', statusCode: 200 })).toBe(false);
    expect(looksLikeVoteSubmit({ method: 'POST', url: 'https://idlehub.io/login', statusCode: 200 })).toBe(false);
  });
});

describe('telas', () => {
  it('huntPlan: melhor liberada e próxima trancada', () => {
    const hunts = [{ slug: 'a', name: 'A', minLevel: 1 }, { slug: 'b', name: 'B', minLevel: 50 }, { slug: 'c', name: 'C', minLevel: 120 }];
    expect(huntPlan(60, hunts)).toEqual({ best: hunts[1], next: hunts[2] });
    expect(huntPlan(500, hunts).next).toBeNull();
    expect(huntPlan(0, hunts).best).toBeNull();
  });
  it('splitSale separa o valor do texto', () => {
    expect(splitSale('Boss Token x1 (+4500)')).toEqual({ text: 'Boss Token x1', value: 4500 });
    expect(splitSale('Venda sem valor')).toEqual({ text: 'Venda sem valor', value: null });
  });
  it('groupItems soma por item entre contas', () => {
    const mk = (qty: number) => ({ id: 'x', hasState: true, gold: 0, boosts: [], xpMult: null, owned: null, topItems: [], inventoryValue: 0, today: { day: 'd', gold: 0, kills: 0, captures: 0, shinies: [], sales: [], since: 0, observedMs: 0, sessionMs: 0, coverage: 0, drops: [{ id: '100', name: 'Bug Wing', qty, npcPrice: 12, icon: null }] } });
    const g = groupItems({ accounts: { a: mk(2), b: mk(3) }, assetBase: '' }, { a: 'Conta A', b: 'Conta B' });
    expect(g.lines).toHaveLength(1);
    expect(g.lines[0].total).toBe(5);
    expect(g.value).toBe(60);
    expect(g.lines[0].byAccount.map((x) => x.label)).toEqual(['Conta A', 'Conta B']);
  });
});
