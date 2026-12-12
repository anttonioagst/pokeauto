import { describe, expect, it } from 'vitest';
import { resolveAsset, ttlFor } from '../electron/asset-path';
import { createLevelWatch } from '../electron/activity-log';
import { parseActivityLines } from '../shared/activity';
import { assetUrl, ballIcon, buildGameData, gamePath, guessIconByName, itemIcon, parseTypes, pokemonSprite, speciesTypes } from '../src/lib/gameIcons';
import { bucketOf, buildFeed, collapse, rowTime, tidy } from '../src/lib/activityFeed';

describe('gamePath (igual ao app.js do jogo)', () => {
  it('monta o caminho como caminhoIconeRel + srcIcone', () => {
    expect(gamePath('/img/itens/boss-token.png')).toBe('/img/itens/boss-token.png');
    expect(gamePath('site/assets/items/x.png')).toBe('/assets/site/assets/items/x.png');
    expect(gamePath('fire_stone.gif')).toBe('/assets/site/assets/items/fire_stone.gif');
    expect(gamePath('https://pokeidle.io/img/a.png')).toBe('/img/a.png');
  });
  it('recusa esquemas, subida de pasta e extensões estranhas', () => {
    expect(gamePath('javascript:alert(1)')).toBeNull();
    expect(gamePath('https://evil.com/x.png')).toBeNull();
    expect(gamePath('../../etc/passwd')).toBeNull();
    expect(gamePath('/img/x.exe')).toBeNull();
    expect(gamePath(null)).toBeNull();
  });
  it('usa o protocolo do app', () => {
    expect(assetUrl('/img/ball-super.png')).toBe('pokeauto-asset://game/img/ball-super.png');
    expect(ballIcon(3)).toBe('pokeauto-asset://game/img/ball-super.png');
    expect(ballIcon(99)).toBe('pokeauto-asset://game/assets/site/assets/ui/ball-poke.png');
  });
  it('palpita ícone de drop raro pelo nome', () => {
    expect(guessIconByName('Boss Token')).toBe('/img/itens/boss-token.png');
    expect(guessIconByName('Bike Frag')).toBe('/img/itens/cat-bicicleta.png');
    expect(guessIconByName('Mega Frag')).toBe('/img/itens/cat-fragmento.png');
    expect(guessIconByName('Pedra qualquer')).toBeNull();
  });
});

describe('buildGameData', () => {
  const data = buildGameData({
    items: { items: [{ id: 1, name: 'Air Tank', icon: 'air_tank.png' }] },
    itemIcons: { 1: 'site/assets/items/air_tank.png' },
    creatures: [{ creatures: [{ pokeId: 1, name: 'Bulbasaur', looktype: 25 }, { pokeId: 25, name: 'Pikachu', looktype: 99 }] }],
    spriteLab: { patches: [{ pokeId: 1, looktype: 60001 }] },
    atlas: { cell: 64, cols: 16, rows: 2, image: '/assets/site/assets/maps/marker-atlas.webp?v=abc', slots: { 60001: [4, 0], 99: [1, 1] } },
  });
  it('acha item por nome e id, e os fixos do jogo', () => {
    expect(itemIcon(data, { name: 'air tank' })).toBe('pokeauto-asset://game/assets/site/assets/items/air_tank.png');
    expect(itemIcon(data, { id: 70000 })).toBe('pokeauto-asset://game/img/itens/boss-token.png');
    expect(itemIcon(data, { icon: 'x.png', name: 'Air Tank' })).toBe('pokeauto-asset://game/assets/site/assets/items/x.png');
  });
  it('recorta o Pokémon do atlas com o looktype corrigido do sprites-lab', () => {
    expect(pokemonSprite(data, 'Bulbasaur')).toEqual({ url: 'pokeauto-asset://game/assets/site/assets/maps/marker-atlas.webp?v=abc', x: 4, y: 0, cols: 16, rows: 2 });
    expect(pokemonSprite(data, 'Shiny Pikachu')?.y).toBe(1);
    expect(pokemonSprite(data, 'Missingno')).toBeNull();
  });
});

describe('resolveAsset (protocolo do main)', () => {
  it('aceita só imagem e JSON de /assets e /img', () => {
    expect(resolveAsset('pokeauto-asset://game/img/a.png')?.upstream).toBe('https://pokeidle.io/img/a.png');
    expect(resolveAsset('pokeauto-asset://game/assets/site/assets/maps/marker-atlas.webp?v=21709ea34641')?.upstream)
      .toBe('https://pokeidle.io/assets/site/assets/maps/marker-atlas.webp?v=21709ea34641');
    expect(resolveAsset('pokeauto-asset://game/assets/items.json')?.type).toBe('application/json');
    expect(resolveAsset('pokeauto-asset://game/api/login')).toBeNull();
    expect(resolveAsset('pokeauto-asset://game/img/%2e%2e/x.png')).toBeNull();
    expect(resolveAsset('pokeauto-asset://other/img/a.png')).toBeNull();
    expect(resolveAsset('https://pokeidle.io/img/a.png')).toBeNull();
  });
  it('ignora query que não seja versão', () => {
    expect(resolveAsset('pokeauto-asset://game/img/a.png?x=1')?.upstream).toBe('https://pokeidle.io/img/a.png');
  });
  it('JSON vence antes que imagem', () => { expect(ttlFor('json')).toBeLessThan(ttlFor('png')); });
});

describe('histórico e feed da Atividade', () => {
  it('lê só os tipos conhecidos do NDJSON', () => {
    const raw = [
      JSON.stringify({ ts: 10, type: 'alert', kind: 'shiny', account: 'a', message: 'Pikachu' }),
      JSON.stringify({ ts: 11, type: 'token_renewed', account: 'a' }),
      'lixo',
      JSON.stringify({ ts: 12, type: 'lives_redeem', platform: 'twitch', channel: 'x', reward: 'Shiny 1h', cost: 500 }),
    ].join('\n');
    const ev = parseActivityLines(raw, 0, 10);
    expect(ev.map((e) => e.type)).toEqual(['alert', 'lives_redeem']);
    expect(ev[1].cost).toBe(500);
  });

  it('mostra o porquê do resgate automático inteligente', () => {
    const raw = JSON.stringify({ ts: 12, type: 'lives_redeem', platform: 'twitch', channel: 'x', reward: 'Bônus de Captura', cost: 500, why: 'caçando Charmeleon para a Pokédex; sem bônus de Captura ativo' });
    const [ev] = parseActivityLines(raw, 0, 10);
    const [row] = buildFeed({ alerts: [], accounts: [] }, [ev]);
    expect(row.text).toBe('Resgatou Bônus de Captura no canal x: caçando Charmeleon para a Pokédex; sem bônus de Captura ativo');
    expect(row.detail).toBe('500 pontos');
  });

  it('registra só subidas de nível', () => {
    const logged: unknown[] = [];
    const watch = createLevelWatch((t, d) => logged.push({ t, ...d }));
    watch([{ id: 'a', level: 0 }]);
    watch([{ id: 'a', level: 10 }]);
    watch([{ id: 'a', level: 12 }]);
    watch([{ id: 'a', level: 12 }]);
    expect(logged).toEqual([{ t: 'levelup', account: 'a', from: 10, to: 12 }]);
  });

  const acc = (id: string, label: string, decisions: { ts: number; kind: string; message: string }[] = []) => ({ id, label, decisions }) as never;

  it('junta snapshot e arquivo sem duplicar e classifica', () => {
    const snap = {
      alerts: [{ ts: 1000, kind: 'shiny' as const, accountId: 'a', label: 'Main', message: 'Pikachu', delivered: true }],
      accounts: [acc('a', 'Main', [{ ts: 900, kind: 'auto', message: 'Feito: coletar baú (ok)' }])],
    };
    const file = [
      { ts: 1001, type: 'alert' as const, kind: 'shiny', account: 'a', message: 'Pikachu' },
      { ts: 500, type: 'levelup' as const, account: 'a', from: 9, to: 10 },
      { ts: 400, type: 'decision' as const, kind: 'switch', account: 'a', message: 'hunt.select → mt-moon (melhor)' },
    ];
    const feed = buildFeed(snap, file);
    expect(feed.map((r) => r.cat)).toEqual(['shiny', 'routine', 'level', 'hunt']);
    expect(feed[0].subject).toBe('Pikachu');
    expect(feed[1].routineDone).toBe(true);
    expect(feed[3].text).toBe('Hunt: mt-moon (melhor)');
  });

  it('junta subidas de nível seguidas numa faixa', () => {
    const rows = buildFeed({ alerts: [], accounts: [acc('a', 'Main')] }, [
      { ts: 3000, type: 'levelup', account: 'a', from: 11, to: 12 },
      { ts: 2000, type: 'levelup', account: 'a', from: 10, to: 11 },
    ]);
    const c = collapse(rows);
    expect(c).toHaveLength(1);
    expect(c[0].levels).toEqual({ from: 10, to: 12 });
  });

  it('faixas de tempo e hora relativa', () => {
    const now = new Date(2026, 11, 11, 15, 0).getTime();
    expect(bucketOf(now - 60_000, now).label).toBe('Agora');
    expect(bucketOf(now - 30 * 60_000, now).label).toBe('Na última hora');
    expect(bucketOf(now - 5 * 3_600_000, now).label).toBe('Hoje, mais cedo');
    expect(bucketOf(now - 24 * 3_600_000, now).label).toBe('Ontem');
    expect(rowTime(now - 5 * 60_000, now)).toBe('há 5 min');
    expect(tidy('**Ash**: oi')).toBe('Ash: oi');
  });
});

describe('type mapping', () => {
  it('reads Portuguese and game keys, ignores unknown', () => {
    expect(parseTypes('Fogo/Voador')).toEqual(['FIRE', 'FLYING']);
    expect(parseTypes('Água · Psíquico')).toEqual(['WATER', 'PSYCHIC']);
    expect(parseTypes('eletrico/?')).toEqual(['ELECTRIC']);
    expect(parseTypes('GRASS,poison')).toEqual(['GRASS', 'POISON']);
    expect(parseTypes(null)).toEqual([]);
  });

  it('builds species types from creatures', () => {
    const d = buildGameData({ creatures: [{ creatures: [{ pokeId: 1, name: 'Bulbasaur', looktype: 25, type1: 'GRASS', type2: 'POISON' }, { pokeId: 4, name: 'Charmander', looktype: 30, type1: 'FIRE', type2: null }] }] });
    expect(speciesTypes(d, { id: 1 })).toEqual(['GRASS', 'POISON']);
    expect(speciesTypes(d, { name: 'Shiny Charmander' })).toEqual(['FIRE']);
    expect(speciesTypes(d, { name: 'Mew' })).toEqual([]);
  });
});
