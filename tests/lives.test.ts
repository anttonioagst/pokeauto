import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type ChannelPoll, CREDITED_LIVES, LiveFarmer, NO_CREDIT_BASE_MS, NO_CREDIT_MAX_MS, NO_CREDIT_SWAP_MS, OFFLINE_SKIP_MS, REFUND_WINDOW_MS, SWAP_GUARD_MS, lowestVariantPlaylist, matchChannelReward, matchChannelRewards, rewardHours, stallCheck, parseChannelInput, parseGameLive, parseOfficialChannels, parseRewards, playerUrl, summarizeHistory, type LivesHost, type LiveFarmerOptions } from '../electron/lives/farmer';
import { DEFAULT_CONFIG, Store } from '../electron/store';
import { bestDay, dayKey, summarizeChannels } from '../shared/livesStats';
import type { DailyLivesStat, LiveChannel, LivePlatformConfig } from '../shared/types';

const ch = (platform: 'twitch' | 'kick', slug: string): LiveChannel => ({ platform, slug, name: slug, source: 'official' });
const pcfg = (patch: Partial<LivePlatformConfig> = {}): LivePlatformConfig => ({ ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, followOfficial: true, ...patch });

function setup(opts: LiveFarmerOptions = {}) {
  let t = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const open = vi.fn(); const close = vi.fn();
  const host: LivesHost = { openPlayer: open, closePlayer: close };
  const f = new LiveFarmer(host, { now: () => t, ...opts });
  f.official = { twitch: [ch('twitch', 'a1'), ch('twitch', 'a2'), ch('twitch', 'a3'), ch('twitch', 'a4')], kick: [ch('kick', 'k1'), ch('kick', 'k2')] };
  const live = (platform: 'twitch' | 'kick', slugs: string[], extra: Partial<ChannelPoll> = {}) =>
    f.applyPoll(platform, { channels: slugs.map((slug) => ({ slug, live: true, balance: null, ...extra })) });
  const advance = (sec: number) => { for (let i = 0; i < sec; i++) { t += 1000; f.tick(); } };
  return { f, open, close, live, advance, now: () => t, setNow: (v: number) => { t = v; } };
}

describe('parseChannelInput', () => {
  it('aceita nome simples e @nome', () => {
    expect(parseChannelInput('gaules', 'twitch')).toMatchObject({ platform: 'twitch', slug: 'gaules', source: 'custom' });
    expect(parseChannelInput('@Gaules', 'kick')).toMatchObject({ platform: 'kick', slug: 'gaules' });
  });
  it('aceita URLs da Twitch e da Kick, limpando query e subpáginas', () => {
    expect(parseChannelInput('https://twitch.tv/gaules', 'kick')).toMatchObject({ platform: 'twitch', slug: 'gaules' });
    expect(parseChannelInput('https://www.twitch.tv/gaules/videos', 'kick')).toMatchObject({ platform: 'twitch', slug: 'gaules' });
    expect(parseChannelInput('https://kick.com/Fulano?x=1#a', 'twitch')).toMatchObject({ platform: 'kick', slug: 'fulano' });
    expect(parseChannelInput('kick.com/fulano/', 'twitch')).toMatchObject({ platform: 'kick', slug: 'fulano' });
  });
  it('ignora espaços e rejeita inválidos', () => {
    expect(parseChannelInput('  gaules  ', 'twitch')?.slug).toBe('gaules');
    for (const bad of ['', '   ', 'a', 'nome com espaço', 'x'.repeat(41), 'https://youtube.com/gaules', 'https://twitch.tv/', 'https://twitch.tv/videos', 'javascript:alert(1)', 'a$b']) {
      expect(parseChannelInput(bad, 'twitch')).toBeNull();
    }
  });
});

describe('LiveFarmer', () => {
  it.each([1, 2, 3, 4] as const)('toca até %i canais ao vivo, sem repetir', (n) => {
    const { f, open, live } = setup();
    live('twitch', ['a1', 'a2', 'a3', 'a4']);
    f.reconcile('twitch', pcfg({ maxConcurrent: n }), true);
    expect(open).toHaveBeenCalledTimes(n);
    expect(open.mock.calls[0].slice(0, 2)).toEqual(['twitch', 'a1']);
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).today.twitch.activeSessions).toBe(n);
    f.reconcile('twitch', pcfg({ maxConcurrent: n }), true); // idempotente
    expect(open).toHaveBeenCalledTimes(n);
  });

  it('não toca nada sem conta conectada, com farming desligado ou antes de saber se está ao vivo', () => {
    const { f, open, live } = setup();
    f.reconcile('twitch', pcfg(), true);
    expect(open).not.toHaveBeenCalled(); // ainda sem leitura
    live('twitch', ['a1']);
    f.reconcile('twitch', pcfg(), false);
    f.reconcile('twitch', pcfg({ enabled: false }), true);
    expect(open).not.toHaveBeenCalled();
    f.reconcile('twitch', pcfg(), true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('só toca canais ao vivo e troca quando um sai do ar', () => {
    const { f, open, close } = setup();
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: false }, { slug: 'a2', live: true }] });
    f.reconcile('twitch', pcfg(), true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['a2']);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true }, { slug: 'a2', live: false }] });
    f.reconcile('twitch', pcfg(), true);
    expect(close).toHaveBeenCalledWith('twitch', 'a2');
    expect(open.mock.calls.map((c) => c[1])).toEqual(['a2', 'a1']);
  });

  it('repassa modo e 160p ao player e separa Twitch de Kick', () => {
    const { f, open, live } = setup();
    live('twitch', ['a1']); live('kick', ['k1']);
    f.reconcile('twitch', pcfg({ mode: 'ultra-light', quality160p: true }), true);
    f.reconcile('kick', pcfg(), true);
    expect(open.mock.calls).toEqual([['twitch', 'a1', { mode: 'ultra-light', quality160p: true }], ['kick', 'k1', { mode: 'normal', quality160p: false }]]);
    f.stopPlatform('twitch');
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).sessions.map((x) => x.platform)).toEqual(['kick']);
  });

  it('segue os oficiais só quando pedido; os seus vêm antes e sem duplicar', () => {
    const { f } = setup();
    f.setCustomChannels([{ platform: 'twitch', slug: 'meucanal', name: 'meucanal' }, { platform: 'twitch', slug: 'a1', name: 'a1' }]);
    expect(f.followed('twitch', { followOfficial: false }).map((c) => c.slug)).toEqual(['meucanal', 'a1']);
    expect(f.followed('twitch', { followOfficial: true }).map((c) => c.slug)).toEqual(['meucanal', 'a1', 'a2', 'a3', 'a4']);
    expect(f.followed('twitch', { followOfficial: true }).find((c) => c.slug === 'a1')?.source).toBe('custom');
    const v = f.view({ twitch: pcfg({ followOfficial: false }), kick: pcfg() }).platforms.twitch;
    expect(v).toMatchObject({ officialCount: 4, followingOfficial: false });
    expect(v.channels.map((c) => c.slug)).toEqual(['meucanal', 'a1']);
  });

  it('pontos do dia = altas de saldo medidas (gasto não conta), por plataforma e canal', () => {
    const onHistoryChange = vi.fn();
    const { f } = setup({ onHistoryChange });
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1000 }] }); // 1ª leitura: só referência
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1060 }] });
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1010 }] }); // gastou
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1020 }] });
    const v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.today.twitch.points).toBe(70);
    expect(v.today.kick.points).toBe(0);
    expect(v.platforms.twitch.channels.find((c) => c.slug === 'a1')).toMatchObject({ balance: 1020, pointsToday: 70, live: true });
    expect(v.channelHistory).toEqual([expect.objectContaining({ platform: 'twitch', slug: 'a1', points: 70 })]);
    expect(onHistoryChange).toHaveBeenCalledTimes(2);
  });

  it('sem login o saldo fica sem medir (null), e nada vira ponto', () => {
    const { f } = setup();
    f.applyPoll('kick', { channels: [{ slug: 'k1', live: true, balance: null }] });
    f.applyPoll('kick', { channels: [{ slug: 'k1', live: true, balance: null }] });
    const v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.today.kick.points).toBe(0);
    expect(v.platforms.kick.channels.find((c) => c.slug === 'k1')?.balance).toBeNull();
  });

  it('tempo assistido só conta com player aberto e canal ao vivo; suspensão longa é limitada', () => {
    const { f, live, advance, now, setNow } = setup();
    live('twitch', ['a1', 'a2']);
    f.reconcile('twitch', pcfg({ maxConcurrent: 2 }), true);
    advance(10);
    let v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.today.twitch.watchedMs).toBe(20_000);
    expect(v.watchedMsByPlatform).toEqual({ twitch: 20_000, kick: 0 });
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: false }, { slug: 'a2', live: true }] });
    advance(5); // a1 offline (ainda aberto até o reconcile) não conta
    setNow(now() + 3 * 3600_000);
    f.tick();
    v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.today.twitch.watchedMs).toBe(20_000 + 5000 + 15_000);
    expect(v.platforms.twitch.channels.find((c) => c.slug === 'a2')?.watchedMsToday).toBe(10_000 + 5000 + 15_000);
  });

  it('baú: só canais tocando, com baú disponível, Twitch, com o ajuste ligado e 90 s entre tentativas', () => {
    const { f, live, setNow, now } = setup();
    live('twitch', ['a1', 'a2'], { claimAvailable: true });
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(f.takeChests('twitch', pcfg({ autoClaimBonus: false }))).toEqual([]);
    expect(f.takeChests('twitch', pcfg({ autoClaimBonus: true })).map((c) => c.slug)).toEqual(['a1']);
    expect(f.takeChests('twitch', pcfg({ autoClaimBonus: true }))).toEqual([]);
    setNow(now() + 91_000);
    expect(f.takeChests('twitch', pcfg({ autoClaimBonus: true })).map((c) => c.slug)).toEqual(['a1']);
    f.recordChest('twitch', 'a1');
    const v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.today.twitch).toMatchObject({ chests: 1, points: 0 }); // pontos do baú entram pela alta de saldo
    expect(f.takeChests('kick', pcfg({ autoClaimBonus: true }))).toEqual([]);
  });

  it('resgate do bônus do PokeIdle: só com estado do jogo, bônus vencido, conta vinculada, saldo e recompensa iguais', () => {
    const { f, now } = setup();
    const reward = { id: 'R1', title: 'PokeIdle · Bônus de XP', cost: 500, available: true, inputRequired: false };
    f.applyPoll('twitch', { channels: [
      { slug: 'a1', live: true, balance: 900, channelId: '41', rewards: [reward] },
      { slug: 'a2', live: false, balance: 100, rewards: [reward] }, // saldo curto
      { slug: 'a3', live: false, balance: 600, channelId: '42', rewards: [{ ...reward, inputRequired: true }] },
      { slug: 'a4', live: false, balance: 600, channelId: '44', rewards: [reward] },
    ] });
    const estado = (tw: Record<string, unknown>) => ({ pokemons: {}, dex: {}, twitch: { recompensas: [{ tipo: 'xp', custo: 500 }], minutos: 60, ...tw } });
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: null }))).toEqual({ action: 'skip', reason: null });
    // sem conta do jogo em Modo Leve: não resgata às cegas
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }))).toMatchObject({ action: 'skip', reason: expect.stringMatching(/às cegas/) });
    f.sync([estado({ vinculado: false })]);
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }))).toMatchObject({ action: 'skip', reason: expect.stringMatching(/vinculada/) });
    // só uma conta do PokeIdle tem o vínculo: ela recebe os prêmios, mesmo com outra conta aberta antes
    f.sync([estado({ vinculado: false }), estado({ login: 'eu', bonus: { xp: now() + 30 * 60_000 } })], ['Main', 'trainer_main']);
    expect(f.rewardAccount.twitch).toBe('trainer_main');
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/ativo até/) });
    // a conta vinculada saiu do Modo Leve: não resgata pela outra e diz para onde vão os prêmios
    f.sync([estado({ vinculado: false })], ['Main']);
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/vão para trainer_main/) });
    f.sync([estado({ login: 'eu', bonus: { xp: now() + 30 * 60_000 } })]);
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/ativo até/) });
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'outra')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/conta errada/) });
    f.sync([estado({ login: 'eu', bonus: { xp: now() - 1 } })]);
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'ouro' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/não oferece/) });
    // captura não veio em recompensas: usa o custo da wiki (Twitch 500) e procura a recompensa do canal
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'captura' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/Captura" \(500 pontos\)/) });
    // resgatar no próprio canal não conta
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'a4')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/conta errada/) });
    // prefere offline (a4) ao ao vivo (a1)
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toEqual({ action: 'redeem', slug: 'a4', channelId: '44', reward: { ...reward, hours: 1 }, type: 'xp', minutes: 60 });
    // a4 acabou de tentar: cai no ao vivo
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'redeem', slug: 'a1' });
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/10 min/) });
    f.recordRedeem('twitch', 'a4', reward.title, 500);
    const v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.platforms.twitch.channels.find((c) => c.slug === 'a4')?.balance).toBe(100);
    expect(v.platforms.twitch.lastRedeem).toMatchObject({ slug: 'a4', cost: 500 });
    expect(v.today.twitch.points).toBe(0);
  });

  it('resgate: recompensa com custo diferente ou sem o tipo no título não serve; saldo curto vira motivo', () => {
    const { f, now } = setup();
    f.sync([{ pokemons: {}, dex: {}, twitch: { login: 'eu', recompensas: [{ tipo: 'shiny', custo: 2000 }], bonus: { shiny: now() - 1 } } }]);
    f.applyPoll('twitch', { channels: [
      { slug: 'a1', live: false, balance: 5000, rewards: [{ id: 'x', title: 'Bônus Shiny', cost: 1999, available: true, inputRequired: false }] },
      { slug: 'a2', live: false, balance: 5000, rewards: [{ id: 'y', title: 'Hidratar', cost: 2000, available: true, inputRequired: false }] },
    ] });
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'shiny' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/Nenhum canal oficial/) });
    f.applyPoll('twitch', { channels: [{ slug: 'a3', live: false, balance: 1500, rewards: [{ id: 'z', title: 'Shiny PokeIdle', cost: 2000, available: true, inputRequired: false }] }] });
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'shiny' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/1500 de 2000/) });
    expect(f.view({ twitch: pcfg({ redeemReward: 'shiny' }), kick: pcfg() }).platforms.twitch.redeemStatus).toMatch(/1500 de 2000/);
  });

  it('lista oficial: começa na semente, troca pela do jogo e avisa o host para salvar só quando muda', () => {
    const saved: [string, string[]][] = [];
    const f = new LiveFarmer({ openPlayer: vi.fn(), closePlayer: vi.fn() }, { onOfficials: (p, list) => saved.push([p, list.map((c) => c.slug)]) });
    expect(f.official.twitch).toHaveLength(23);
    expect(f.official.kick.map((c) => c.slug)).toContain('clovaobengalalol');
    expect(f.official.twitch.every((c) => c.origin === 'semente' && c.slug === c.slug.toLowerCase())).toBe(true);
    let v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.platforms.twitch.officialOrigin).toBe('semente');
    expect(v.platforms.twitch.channels.find((c) => c.slug === 'yetz')).toMatchObject({ source: 'official', origin: 'semente' });
    const estado = { pokemons: {}, dex: {}, twitch: { oficiais: [{ login: 'Novo', ativo: true }, { login: 'yetz', ativo: true }] } };
    f.sync([estado]);
    f.sync([estado]);
    expect(saved).toEqual([['twitch', ['novo', 'yetz']]]);
    v = f.view({ twitch: pcfg(), kick: pcfg() });
    expect(v.platforms.twitch.officialOrigin).toBe('jogo');
    expect(v.platforms.twitch.channels.map((c) => [c.slug, c.origin])).toEqual([['novo', 'jogo'], ['yetz', 'jogo']]);
    expect(v.platforms.kick.officialOrigin).toBe('semente'); // o jogo não mandou Kick: segue a semente
    f.sync([]); // conta saiu do Modo Leve: mantém a última lista
    expect(f.official.twitch.map((c) => c.slug)).toEqual(['novo', 'yetz']);
  });

  it('lista oficial salva em disco substitui a semente; com followOfficial só toca quem está ao vivo', () => {
    const { f, open } = setup();
    f.loadSavedOfficials('kick', [{ platform: 'kick', slug: 'axt', name: 'AxT' }, { platform: 'kick', slug: 'cogu', name: 'cogu' }], 123);
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).platforms.kick).toMatchObject({ officialOrigin: 'salva', officialSavedAt: 123, officialCount: 2 });
    f.applyPoll('kick', { channels: [{ slug: 'axt', live: false }, { slug: 'cogu', live: true }] });
    f.reconcile('kick', pcfg({ maxConcurrent: 4 }), true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['cogu']);
    expect(f.followed('kick', pcfg({ followOfficial: false }))).toEqual([]);
  });

  it('crédito do resgate: bônus que avança confirma; sem avanço em 3 min vira aviso de vínculo', () => {
    const { f, now, setNow } = setup();
    const tw = (bonus: Record<string, number>) => [{ pokemons: {}, dex: {}, twitch: { login: 'eu', recompensas: [{ tipo: 'xp', custo: 300 }], bonus } }];
    f.sync(tw({ xp: 0 }));
    f.recordRedeem('twitch', 'a1', 'XP', 300, 'xp');
    f.sync(tw({ xp: now() + 3_600_000 }));
    expect(f.notes.twitch[0].text).toMatch(/creditou/);
    f.recordRedeem('twitch', 'a1', 'XP', 300, 'xp');
    setNow(now() + 3 * 60_000 + 1);
    f.sync(tw({ xp: now() - 1 }));
    expect(f.view({ twitch: pcfg({ redeemReward: 'xp' }), kick: pcfg() }).platforms.twitch.redeemStatus).toMatch(/não está vinculada no jogo/);
  });

  it('diagnóstico: saldo que não vem e saldo que não sobe viram nota legível (sem repetir)', () => {
    const notes: string[] = [];
    const { f, advance } = setup({ onNote: (_p: unknown, t: string) => notes.push(t) } as never);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: null }] });
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: null }] });
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: null }] });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/sem saldo/);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 100 }] });
    advance(21 * 60);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 100 }] });
    expect(notes[1]).toMatch(/21 min assistindo a1 ao vivo e o saldo parado em 100/);
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).platforms.twitch.notes?.[0].text).toBe(notes[1]);
  });

  it('vira o dia e mantém só 90 dias', () => {
    const { f, live, advance, now, setNow } = setup();
    f.setHistory([
      { date: dayKey(now() - 100 * 86_400_000), platform: 'twitch', watchedMs: 1, points: 0, chests: 0 },
      { date: dayKey(now() - 2 * 86_400_000), platform: 'twitch', watchedMs: 5000, points: 50, chests: 1 },
    ]);
    expect(f.getHistory()).toHaveLength(1);
    live('twitch', ['a1']);
    f.reconcile('twitch', pcfg(), true);
    advance(5);
    setNow(now() + 86_400_000);
    advance(5);
    expect(new Set(f.getHistory().map((h) => h.date)).size).toBe(3);
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).today.twitch.watchedMs).toBe(15_000 + 4000);
  });
});

describe('lowestVariantPlaylist', () => {
  it('deixa só a variante de menor banda (160p) na playlist mestre', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080', 'https://x/1080.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160', 'https://x/160.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a",audio_only', 'https://x/audio.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=852x480', 'https://x/480.m3u8',
    ].join('\n');
    expect(lowestVariantPlaylist(master)).toBe('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160\nhttps://x/160.m3u8\n');
    expect(lowestVariantPlaylist('#EXTM3U\n#EXTINF:2,\nseg.ts')).toBeNull();
  });
});

describe('playerUrl', () => {
  it('Twitch e Kick tocam na página do canal (o embed da Twitch não creditava pontos)', () => {
    expect(playerUrl({ platform: 'twitch', slug: 'yetz' })).toBe('https://www.twitch.tv/yetz');
    expect(playerUrl({ platform: 'kick', slug: 'axt' })).toBe('https://kick.com/axt');
  });
});

describe('parseGameLive / matchChannelReward', () => {
  it('lê vínculo, login, bônus e minutos como o cliente oficial (vinculado ?? !!login)', () => {
    const g = parseGameLive({ pokemons: {}, dex: {}, kick: { login: 'Eu', minutos: 45, bonus: { xp: 99, shiny: 0 }, recompensas: [{ tipo: 'xp', custo: 300 }] } }, 'kick');
    expect(g).toEqual({ linked: true, login: 'Eu', bonus: { xp: 99 }, minutes: 45, rewards: [{ type: 'xp', title: 'Bônus de XP', cost: 300 }] });
    expect(parseGameLive({ pokemons: {}, dex: {}, kick: { vinculado: false, login: 'x' } }, 'kick')?.linked).toBe(false);
    expect(parseGameLive({ pokemons: {}, dex: {} }, 'twitch')).toBeNull();
  });
  it('casa por custo + palavra do tipo, ignorando pausadas e com texto obrigatório', () => {
    const r = (title: string, cost: number, extra = {}) => ({ id: title, title, cost, available: true, inputRequired: false, ...extra });
    const want = { type: 'captura', title: 'Bônus de Captura', cost: 800 };
    expect(matchChannelReward([r('Captura PokeIdle', 800, { available: false }), r('Captura PokeIdle', 800, { inputRequired: true }), r('XP', 800)], want)).toBeNull();
    expect(matchChannelReward([r('XP', 800), r('PokeIdle Captura +50%', 800)], want)?.id).toBe('PokeIdle Captura +50%');
  });
});

describe('Store: canais oficiais em disco', () => {
  it('salva por plataforma, relê com origem jogo e descarta lixo', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-off-'));
    const s = new Store(dir);
    expect(s.loadOfficials().twitch).toEqual({ channels: [], savedAt: null });
    s.saveOfficials('twitch', [{ platform: 'twitch', slug: 'yetz', name: 'yeTz' }], 10);
    s.saveOfficials('kick', [{ platform: 'kick', slug: 'axt', name: 'AxT' }], 20);
    const o = s.loadOfficials();
    expect(o.twitch).toEqual({ savedAt: 10, channels: [{ platform: 'twitch', slug: 'yetz', name: 'yeTz', source: 'official', origin: 'jogo' }] });
    expect(o.kick.channels.map((c) => c.slug)).toEqual(['axt']);
    fs.writeFileSync(path.join(dir, 'lives-officials.json'), JSON.stringify({ twitch: { channels: [{ slug: 'Bad Slug' }, null, { slug: 'ok_1' }, { slug: 'ok_1' }] } }));
    expect(new Store(dir).loadOfficials().twitch.channels.map((c) => c.slug)).toEqual(['ok_1']);
  });
});

describe('parseRewards', () => {
  it('lê os bônus do PokeIdle e descarta inválidos e repetidos', () => {
    const r = parseRewards({ pokemons: {}, dex: {}, twitch: { recompensas: [
      { tipo: 'xp', titulo: 'Bônus de XP', custo: 500 }, { tipo: 'xp', titulo: 'dup', custo: 1 }, { tipo: 'X Y', titulo: 'a', custo: 1 }, { tipo: 'gold', titulo: 'Ouro', custo: 0 },
    ] } });
    expect(r).toEqual({ twitch: [{ type: 'xp', title: 'Bônus de XP', cost: 500 }], kick: [] });
  });
});

describe('summarizeHistory', () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const day = (ago: number) => dayKey(now - ago * 86_400_000);
  const history: DailyLivesStat[] = [
    { date: day(0), platform: 'twitch', watchedMs: 1000, points: 50, chests: 1 },
    { date: day(0), platform: 'kick', watchedMs: 2000, points: 0, chests: 0 },
    { date: day(6), platform: 'twitch', watchedMs: 4000, points: 100, chests: 2 },
    { date: day(7), platform: 'twitch', watchedMs: 8000, points: 0, chests: 0 },
    { date: day(29), platform: 'kick', watchedMs: 16_000, points: 0, chests: 0 },
    { date: day(30), platform: 'kick', watchedMs: 32_000, points: 0, chests: 0 },
    { date: day(89), platform: 'twitch', watchedMs: 64_000, points: 0, chests: 0 },
  ];
  it('7 dias', () => {
    const s = summarizeHistory(history, 7, undefined, now);
    expect(s.series).toHaveLength(7);
    expect(s.series[6].date).toBe(day(0));
    expect(s.totals).toEqual({ watchedMs: 7000, points: 150, chests: 3 });
  });
  it('30 e 90 dias', () => {
    expect(summarizeHistory(history, 30, undefined, now).totals.watchedMs).toBe(1000 + 2000 + 4000 + 8000 + 16_000);
    const s90 = summarizeHistory(history, 90, undefined, now);
    expect(s90.series).toHaveLength(90);
    expect(s90.totals.watchedMs).toBe(127_000);
  });
  it('filtra por plataforma', () => {
    expect(summarizeHistory(history, 30, 'kick', now).totals.watchedMs).toBe(18_000);
    expect(summarizeHistory(history, 7, 'twitch', now).totals).toEqual({ watchedMs: 5000, points: 150, chests: 3 });
  });  it('melhor dia e totais por canal no período', () => {
    expect(bestDay(summarizeHistory(history, 7, 'twitch', now).series)).toEqual({ date: day(6), points: 100 });
    expect(bestDay(summarizeHistory(history, 7, 'kick', now).series)).toBeNull();
    const rows = [
      { date: day(0), platform: 'twitch' as const, slug: 'a', watchedMs: 10, points: 5, chests: 0 },
      { date: day(1), platform: 'twitch' as const, slug: 'b', watchedMs: 10, points: 30, chests: 1 },
      { date: day(2), platform: 'twitch' as const, slug: 'a', watchedMs: 10, points: 40, chests: 0 },
      { date: day(10), platform: 'twitch' as const, slug: 'c', watchedMs: 10, points: 99, chests: 0 },
      { date: day(0), platform: 'kick' as const, slug: 'a', watchedMs: 10, points: 999, chests: 0 },
    ];
    expect(summarizeChannels(rows, 7, 'twitch', now)).toEqual([
      { slug: 'a', points: 45, chests: 0, watchedMs: 20 },
      { slug: 'b', points: 30, chests: 1, watchedMs: 10 },
    ]);
  });
});

describe('Store: lives', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pokeauto-lives-'));
  it('persiste e recarrega o histórico, descartando lixo e dados com mais de 90 dias', () => {
    const dir = tmp();
    const s = new Store(dir);
    expect(s.loadLivesHistory()).toEqual([]);
    const today = dayKey(Date.now());
    const good: DailyLivesStat = { date: today, platform: 'kick', watchedMs: 10, points: 50, chests: 1 };
    s.saveLivesHistory([good, { date: '2000-01-01', platform: 'twitch', watchedMs: 1, points: 0, chests: 0 }]);
    expect(fs.existsSync(path.join(dir, 'lives-daily.json'))).toBe(true);
    expect(s.loadLivesHistory()).toEqual([good]);
    fs.writeFileSync(path.join(dir, 'lives-daily.json'), JSON.stringify([good, { date: 'x' }, null, { ...good, platform: 'yt' }, { ...good, watchedMs: -1 }]));
    expect(s.loadLivesHistory()).toEqual([good]);
    fs.writeFileSync(path.join(dir, 'lives-daily.json'), '{quebrado');
    expect(s.loadLivesHistory()).toEqual([]);
  });
  it('config antigo (sem platforms) vira a mesma configuração nas duas plataformas, seguindo os oficiais', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ lives: { enabled: true, maxSessionsPerAccount: 3, preferPlatform: 'kick', autoClaimBonus: true } }));
    const c = new Store(dir).loadConfig();
    const p = { ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, maxConcurrent: 3, autoClaimBonus: true, followOfficial: true };
    expect(c.lives.platforms).toEqual({ twitch: p, kick: p });
    expect(c.lives).toMatchObject({ enabled: true, maxConcurrent: 3, preferPlatform: 'kick', autoClaimBonus: true });
    expect('maxSessionsPerAccount' in c.lives).toBe(false);
  });
  it('ajustes por plataforma são independentes e o espelho legado acompanha', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ lives: { platforms: { twitch: { enabled: false }, kick: { enabled: true, mode: 'ultra-light', maxConcurrent: 2, redeemReward: 'xp' } } } }));
    const l = new Store(dir).loadConfig().lives;
    expect(l.platforms.kick).toMatchObject({ enabled: true, mode: 'ultra-light', maxConcurrent: 2, redeemReward: 'xp', followOfficial: false });
    expect(l.platforms.twitch.enabled).toBe(false);
    expect(l.enabled).toBe(true);
  });
  it('histórico antigo (pontos estimados de 50 por baú) migra sem os pontos; histórico por canal persiste', () => {
    const dir = tmp();
    const today = dayKey(Date.now());
    fs.writeFileSync(path.join(dir, 'lives-history.json'), JSON.stringify([{ date: today, platform: 'twitch', watchedMs: 10, points: 100, chests: 2 }]));
    const s = new Store(dir);
    expect(s.loadLivesHistory()).toEqual([{ date: today, platform: 'twitch', watchedMs: 10, points: 0, chests: 2 }]);
    const row = { date: today, platform: 'kick' as const, slug: 'fulano', watchedMs: 5, points: 30, chests: 0 };
    s.saveChannelHistory([row, { ...row, date: '2000-01-01' }]);
    expect(s.loadChannelHistory()).toEqual([row]);
    fs.writeFileSync(path.join(dir, 'lives-channels.json'), JSON.stringify([row, { ...row, slug: 'Bad Slug' }, null]));
    expect(s.loadChannelHistory()).toEqual([row]);
  });
  it('config sem lives usa defaults; valores inválidos são corrigidos', () => {
    const dir = tmp();
    expect(new Store(dir).loadConfig().lives).toEqual(DEFAULT_CONFIG.lives);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ lives: { maxConcurrent: 9, mode: 'x', customChannels: [{ platform: 'twitch', slug: 'ok_1' }, { platform: 'twitch', slug: 'ok_1' }, { platform: 'yt', slug: 'zz' }, { platform: 'kick', slug: 'Bad Slug' }] } }));
    const c = new Store(dir).loadConfig().lives;
    expect(c.maxConcurrent).toBe(4);
    expect(c.mode).toBe('normal');
    expect(c.customChannels).toEqual([{ platform: 'twitch', slug: 'ok_1', name: 'ok_1', source: 'custom' }]);
  });
});

describe('parseOfficialChannels', () => {
  it('ignora ativo:false e prioriza login (Twitch) / slug (Kick)', () => {
    const estado = {
      pokemons: {}, dex: {},
      twitch: { oficiais: [
        { login: 'Gaules', canal: 'outro', nome: 'Gaules TV' },
        { login: 'off', ativo: false },
      ] },
      kick: { oficiais: [
        { slug: 'fulano', login: 'x', nome: 'Fulano' },
        { slug: 'morto', ativo: false },
      ] },
    };
    const out = parseOfficialChannels(estado);
    expect(out.map((c) => `${c.platform}:${c.slug}`)).toEqual(['twitch:gaules', 'kick:fulano']);
  });
});

describe('Lives: pacotes multi-hora, cooldown e dono do canal', () => {
  const r = (title: string, cost: number, extra: Partial<{ prompt: string; available: boolean; inputRequired: boolean }> = {}) =>
    ({ id: title, title, cost, available: true, inputRequired: false, ...extra });
  const xp = { type: 'xp', title: 'Bônus de XP', cost: 300 };

  it('lê as horas do título (default 1 h)', () => {
    expect(rewardHours('PokeIdle XP (3h)')).toBe(3);
    expect(rewardHours('PokeIdle XP 10h')).toBe(10);
    expect(rewardHours('PokeIdle XP (5 horas)')).toBe(5);
    expect(rewardHours('PokeIdle XP')).toBe(1);
    expect(rewardHours('PokeIdle XP (48h)')).toBe(1);
  });

  it('aceita variantes do PokeIdle com custo próprio, nunca recompensas sem PokeIdle ou de outro tipo', () => {
    const list = [
      r('PokeIdle XP (1h)', 300), r('PokeIdle XP (3h)', 800), r('PokeIdle XP (10h)', 2500),
      r('XP em dobro (3h)', 800), // sem PokeIdle e custo diferente: não é nosso
      r('PokeIdle Captura (3h)', 1200), // outro tipo
      r('Pacote 5h', 1300, { prompt: 'Bônus de XP no PokeIdle' }), // tipo e PokeIdle na descrição
      r('PokeIdle XP (5h)', 1400, { inputRequired: true }),
      r('PokeIdle XP barato', 100), // custo implausível (< metade do de 1 h)
    ];
    expect(matchChannelRewards(list, xp).map((x) => [x.id, x.hours])).toEqual([
      ['PokeIdle XP (1h)', 1], ['PokeIdle XP (3h)', 3], ['PokeIdle XP (10h)', 10], ['Pacote 5h', 5],
    ]);
    // maior pacote que o saldo paga; sem saldo que pague, o mais barato
    expect(matchChannelReward(list, xp, 1500)?.id).toBe('Pacote 5h');
    expect(matchChannelReward(list, xp, 5000)?.id).toBe('PokeIdle XP (10h)');
    expect(matchChannelReward(list, xp, 100)?.id).toBe('PokeIdle XP (1h)');
    expect(matchChannelReward(list, xp)?.id).toBe('PokeIdle XP (1h)');
  });

  it('o automático resgata o maior pacote pago, com os minutos multiplicados; recompensa em recarga fica de fora', () => {
    const { f, now } = setup();
    f.sync([{ pokemons: {}, dex: {}, twitch: { login: 'eu', recompensas: [{ tipo: 'xp', custo: 300 }], minutos: 60, bonus: { xp: now() - 1 } } }]);
    f.applyPoll('twitch', { channels: [
      { slug: 'a1', live: false, balance: 1000, channelId: '1', rewards: [r('PokeIdle XP (1h)', 300), r('PokeIdle XP (3h)', 800), { ...r('PokeIdle XP (5h)', 900), available: false }] },
    ] });
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'redeem', slug: 'a1', minutes: 180, reward: { id: 'PokeIdle XP (3h)', hours: 3 } });
  });

  it('não resgata no canal da própria conta (owner)', () => {
    const { f, now } = setup();
    f.sync([{ pokemons: {}, dex: {}, kick: { login: 'eu', recompensas: [{ tipo: 'xp', custo: 200 }], bonus: { xp: now() - 1 } } }]);
    f.applyPoll('kick', { channels: [{ slug: 'k1', live: false, balance: 5000, owner: true, rewards: [r('PokeIdle XP', 200)] }] });
    expect(f.nextRedeem('kick', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/sem saldo lido/i) });
    expect(f.manualRedeem('kick', 'k1', 'PokeIdle XP')).toMatchObject({ ok: false, error: expect.stringMatching(/é seu/) });
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).platforms.kick.channels.find((c) => c.slug === 'k1')?.redeemables).toEqual([]);
  });

  it('resgate manual: só pacote do PokeIdle que o saldo paga; mostra as opções na tabela', () => {
    const { f } = setup();
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 900, channelId: '9', rewards: [r('PokeIdle XP (1h)', 300), r('PokeIdle XP (3h)', 800), r('PokeIdle XP (5h)', 1200), r('Hidratar', 100)] }] });
    const c = f.view({ twitch: pcfg(), kick: pcfg() }).platforms.twitch.channels.find((x) => x.slug === 'a1');
    expect(c?.redeemables?.map((x) => [x.rewardId, x.hours])).toEqual([['PokeIdle XP (3h)', 3], ['PokeIdle XP (1h)', 1]]);
    expect(f.manualRedeem('twitch', 'a1', 'PokeIdle XP (3h)')).toMatchObject({ ok: false });
    f.sync([{ pokemons: {}, dex: {}, twitch: { login: 'eu', bonus: {} } }]);
    expect(f.manualRedeem('twitch', 'a1', 'PokeIdle XP (3h)', 'outro')).toMatchObject({ ok: false });
    f.redeemPaused.twitch = 'Pausa';
    expect(f.manualRedeem('twitch', 'a1', 'PokeIdle XP (3h)', 'eu')).toEqual({ ok: false, error: 'Pausa' });
    f.resumeRedeem('twitch');
    expect(f.manualRedeem('twitch', 'a1', 'Hidratar')).toMatchObject({ ok: false });
    expect(f.manualRedeem('twitch', 'a1', 'PokeIdle XP (5h)')).toMatchObject({ ok: false });
    expect(f.manualRedeem('twitch', 'a1', 'PokeIdle XP (3h)')).toMatchObject({ ok: true, channelId: '9', type: 'xp', minutes: 180 });
  });

  it('baú: leva o claimId (availableClaim.id) e o channelId para a GraphQL', () => {
    const { f } = setup();
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, channelId: '77', claimId: 'claim-1' }] });
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(f.takeChests('twitch', pcfg({ autoClaimBonus: true }))).toEqual([{ slug: 'a1', channelId: '77', claimId: 'claim-1' }]);
  });
});

describe('Lives: anti-estorno', () => {
  const reward = { id: 'R', title: 'PokeIdle XP', cost: 300, available: true, inputRequired: false };
  const prep = (opts: LiveFarmerOptions = {}) => {
    const s = setup(opts);
    s.f.sync([{ pokemons: {}, dex: {}, twitch: { login: 'eu', recompensas: [{ tipo: 'xp', custo: 300 }], bonus: { xp: s.now() - 1 } } }]);
    s.f.applyPoll('twitch', { channels: [{ slug: 'a1', live: false, balance: 1000, channelId: '1', rewards: [reward] }] });
    s.f.recordRedeem('twitch', 'a1', reward.title, 300, 'xp'); // saldo logo depois: 700
    return s;
  };

  it('saldo que volta acima de restante + custo/2 em 30 min pausa o automático até retomar', () => {
    const { f, now, setNow } = prep();
    setNow(now() + 5 * 60_000);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: false, balance: 1000, channelId: '1', rewards: [reward] }] });
    expect(f.redeemPaused.twitch).toMatch(/voltaram/);
    expect(f.view({ twitch: pcfg({ redeemReward: 'xp' }), kick: pcfg() }).platforms.twitch.redeemPausedReason).toMatch(/pausado/);
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/voltaram/) });
    f.resumeRedeem('twitch');
    expect(f.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }), 'eu')).toMatchObject({ action: 'redeem' });
  });

  it('preserva a pausa e a retomada entre reinícios, por plataforma', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redeem-pauses-'));
    const boot = () => {
      const store = new Store(dir);
      return { redeemPauses: store.loadRedeemPauses(), onRedeemPauseChange: store.saveRedeemPauses.bind(store) };
    };
    try {
      const first = prep(boot()).f;
      first.applyPoll('twitch', { channels: [{ slug: 'a1', live: false, balance: 1000 }] });
      const restarted = setup(boot()).f;
      expect(restarted.nextRedeem('twitch', pcfg({ redeemReward: 'xp' }))).toMatchObject({
        action: 'skip', reason: expect.stringMatching(/voltaram/),
      });
      restarted.resumeRedeem('kick');
      expect(boot().redeemPauses.twitch).toBe(first.redeemPaused.twitch);
      restarted.resumeRedeem('twitch');
      expect(setup(boot()).f.redeemPaused).toEqual({ twitch: null, kick: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('alta pequena (passivo/baú) ou depois de 30 min não pausa', () => {
    const { f, now, setNow } = prep();
    setNow(now() + 60_000);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: false, balance: 760, channelId: '1', rewards: [reward] }] });
    expect(f.redeemPaused.twitch).toBeNull();
    setNow(now() + REFUND_WINDOW_MS);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: false, balance: 1000, channelId: '1', rewards: [reward] }] });
    expect(f.redeemPaused.twitch).toBeNull();
  });
});

describe('Lives: vagas fixas, stand-in e SwapGuard', () => {
  it('vaga fixa toca o canal escolhido; offline vira substituto automático e volta quando ele entra ao vivo', () => {
    const { f, open, close } = setup();
    const cfg = pcfg({ maxConcurrent: 2, slotChoices: [{ channel: 'a3' }, 'auto'] });
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true }, { slug: 'a2', live: true }, { slug: 'a3', live: false }] });
    f.reconcile('twitch', cfg, true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['a1', 'a2']);
    let slots = f.view({ twitch: cfg, kick: pcfg() }).platforms.twitch.slots;
    expect(slots).toEqual([{ choice: { channel: 'a3' }, slug: 'a1', standIn: true }, { choice: 'auto', slug: 'a2', standIn: false }]);
    f.applyPoll('twitch', { channels: [{ slug: 'a3', live: true }] });
    f.reconcile('twitch', cfg, true);
    expect(close).toHaveBeenCalledWith('twitch', 'a2'); // o de menor prioridade sai
    slots = f.view({ twitch: cfg, kick: pcfg() }).platforms.twitch.slots;
    expect(slots?.map((s) => [s.slug, s.standIn])).toEqual([['a3', false], ['a1', false]]);
    expect(f.slugsToPoll('twitch', pcfg({ followOfficial: false, slotChoices: [{ channel: 'zz' }] }))).toContain('zz');
  });

  it('vaga desligada não toca nada', () => {
    const { f, open, live } = setup();
    live('twitch', ['a1', 'a2', 'a3']);
    f.reconcile('twitch', pcfg({ maxConcurrent: 3, slotChoices: ['auto', 'off', 'auto'] }), true);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('canal pulado à mão não volta por 30 min, salvo escolha explícita na vaga', () => {
    const { f, open, close, live, now, setNow } = setup();
    live('twitch', ['a1', 'a2']);
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['a1']);
    f.skipChannel('twitch', 'a1');
    expect(close).toHaveBeenCalledWith('twitch', 'a1');
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['a1', 'a2']);
    expect(f.view({ twitch: pcfg(), kick: pcfg() }).platforms.twitch.channels.find((c) => c.slug === 'a1')?.skippedUntil).toBe(now() + SWAP_GUARD_MS);
    // a2 caiu: mesmo assim a1 não volta sozinho
    f.applyPoll('twitch', { channels: [{ slug: 'a2', live: false }] });
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(f.playingCount('twitch')).toBe(0);
    // escolha explícita (vaga fixa) passa por cima
    f.reconcile('twitch', pcfg({ maxConcurrent: 1, slotChoices: [{ channel: 'a1' }] }), true);
    expect(f.isPlaying('twitch', 'a1')).toBe(true);
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(f.isPlaying('twitch', 'a1')).toBe(false);
    setNow(now() + SWAP_GUARD_MS + 1);
    f.reconcile('twitch', pcfg({ maxConcurrent: 1 }), true);
    expect(f.isPlaying('twitch', 'a1')).toBe(true);
  });
});

describe('Lives: oficiais[].aoVivo poupa leituras na Kick', () => {
  it('preserva aoVivo e espectadores do jogo', () => {
    const list = parseOfficialChannels({ pokemons: {}, dex: {}, kick: { oficiais: [{ slug: 'K1', aoVivo: true, espectadores: 120 }, { slug: 'k2', aoVivo: false }, 'k3'] } });
    expect(list).toEqual([
      { platform: 'kick', slug: 'k1', name: 'K1', source: 'official', live: true, viewers: 120 },
      { platform: 'kick', slug: 'k2', name: 'k2', source: 'official', live: false },
      { platform: 'kick', slug: 'k3', name: 'k3', source: 'official' },
    ]);
  });

  it('pula oficial offline no jogo com saldo lido há menos de 10 min; relê depois disso', () => {
    const { f, now, setNow } = setup();
    const estado = (live: boolean) => [{ pokemons: {}, dex: {}, kick: { oficiais: [{ slug: 'k1', aoVivo: live }, { slug: 'k2', aoVivo: true }] } }];
    f.sync(estado(false));
    const cfg = pcfg();
    expect(f.slugsToPoll('kick', cfg)).toEqual(['k1', 'k2']); // nunca lido: lê
    f.applyPoll('kick', { channels: [{ slug: 'k1', live: false, balance: 10 }, { slug: 'k2', live: true, balance: 5 }] });
    expect(f.slugsToPoll('kick', cfg)).toEqual(['k2']);
    setNow(now() + OFFLINE_SKIP_MS);
    f.sync(estado(false));
    expect(f.slugsToPoll('kick', cfg)).toEqual(['k1', 'k2']);
    // o jogo diz ao vivo: lê sempre
    f.sync(estado(true));
    f.applyPoll('kick', { channels: [{ slug: 'k1', live: false, balance: 10 }] });
    expect(f.slugsToPoll('kick', cfg)).toEqual(['k1', 'k2']);
    // Twitch (uma consulta para 10 canais) não pula
    expect(f.slugsToPoll('twitch', cfg)).toHaveLength(4);
  });
});

describe('Lives: watchdog do player', () => {
  it('recarrega após 2, 4 e 8 checagens paradas (1 → 2 → 4 min) e zera quando o vídeo anda', () => {
    const s = { stalls: 0, retries: 0 };
    const run = (n: number) => { const out: boolean[] = []; for (let i = 0; i < n; i++) out.push(stallCheck(s, false)); return out; };
    expect(run(2)).toEqual([false, true]);
    expect(run(4)).toEqual([false, false, false, true]);
    expect(run(8).lastIndexOf(true)).toBe(7);
    expect(run(8).lastIndexOf(true)).toBe(7); // teto de 4 min
    expect(stallCheck(s, true)).toBe(false);
    expect(s).toEqual({ stalls: 0, retries: 0 });
    expect(run(2)).toEqual([false, true]);
  });
});

describe('Lives: canal que não credita', () => {
  const poll = (f: LiveFarmer, bal: Record<string, number>) =>
    f.applyPoll('twitch', { channels: Object.entries(bal).map(([slug, balance]) => ({ slug, live: true, balance })) });

  it('a Twitch e a Kick creditam só 2 lives por vez', () => {
    expect(CREDITED_LIVES).toEqual({ twitch: 2, kick: 2 });
  });

  it('troca o canal parado depois de 12 min na Twitch e o deixa no fim da fila por 3 h', () => {
    const notes: string[] = [];
    const { f, open, close, advance, now } = setup({ onNote: (_p, t) => notes.push(t) });
    const cfg = pcfg({ maxConcurrent: 2 });
    poll(f, { a1: 100, a2: 100, a3: 100 });
    f.reconcile('twitch', cfg, true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['a1', 'a2']);
    // a1 ganha a cada minuto, a2 nunca
    for (let m = 1; m <= 12; m++) { advance(60); poll(f, { a1: 100 + m * 2, a2: 100, a3: 100 }); f.reconcile('twitch', cfg, true); }
    expect(close).toHaveBeenCalledWith('twitch', 'a2');
    expect(f.isPlaying('twitch', 'a3')).toBe(true);
    expect(f.isPlaying('twitch', 'a1')).toBe(true);
    const until = f.noCreditUntil('twitch', 'a2');
    expect(until).toBe(now() + NO_CREDIT_BASE_MS);
    expect(f.view({ twitch: cfg, kick: pcfg() }).platforms.twitch.channels.find((c) => c.slug === 'a2')?.noCreditUntil).toBe(until);
    expect(notes.some((t) => t.includes('a2') && t.includes('fim da fila'))).toBe(true);
    expect(f.noCreditUntil('twitch', 'a1')).toBeNull();
  });

  it('sem outro canal ao vivo, o parado continua tocando e a pena não dobra', () => {
    const { f, advance } = setup();
    const cfg = pcfg({ maxConcurrent: 2 });
    poll(f, { a1: 0 });
    f.reconcile('twitch', cfg, true);
    for (let m = 1; m <= 25; m++) { advance(60); poll(f, { a1: 0 }); f.reconcile('twitch', cfg, true); }
    expect(f.isPlaying('twitch', 'a1')).toBe(true);
    expect(f.getNoCredit()).toEqual([expect.objectContaining({ slug: 'a1', strikes: 1 })]);
  });

  it('creditar tocando apaga a marca; reincidência dobra a pena até 24 h; a memória vai e volta do disco', () => {
    const { f, advance, now, setNow } = setup();
    const cfg = pcfg({ maxConcurrent: 1 });
    poll(f, { a1: 0 });
    f.reconcile('twitch', cfg, true);
    const strike = () => { for (let m = 1; m <= NO_CREDIT_SWAP_MS.twitch / 60_000; m++) { advance(60); poll(f, { a1: 0 }); } };
    strike();
    expect(f.getNoCredit()[0].strikes).toBe(1);
    setNow(now() + NO_CREDIT_BASE_MS + 1);
    strike();
    expect(f.getNoCredit()[0]).toEqual(expect.objectContaining({ strikes: 2, until: now() + 2 * NO_CREDIT_BASE_MS }));
    // memória restaurada num farmer novo
    const g = new LiveFarmer({ openPlayer: vi.fn(), closePlayer: vi.fn() }, { now });
    g.loadNoCredit(f.getNoCredit());
    expect(g.noCreditUntil('twitch', 'a1')).toBe(now() + 2 * NO_CREDIT_BASE_MS);
    for (let k = 0; k < 6; k++) { setNow(f.noCreditUntil('twitch', 'a1')! + 1); strike(); }
    expect(f.noCreditUntil('twitch', 'a1')).toBe(now() + NO_CREDIT_MAX_MS);
    advance(60); poll(f, { a1: 10 });
    expect(f.getNoCredit()).toEqual([]);
  });
});

describe('Store: canais que não creditam', () => {
  it('salva e descarta entradas inválidas', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-nocredit-'));
    const st = new Store(dir);
    st.saveNoCredit([{ platform: 'twitch', slug: 'a1', until: 123, strikes: 2 }]);
    fs.writeFileSync(path.join(dir, 'lives-nocredit.json'), JSON.stringify([
      ...JSON.parse(fs.readFileSync(path.join(dir, 'lives-nocredit.json'), 'utf8')),
      { platform: 'yt', slug: 'x1', until: 1, strikes: 1 }, { platform: 'kick', slug: 'B@D', until: 1, strikes: 1 }, null,
    ]));
    expect(st.loadNoCredit()).toEqual([{ platform: 'twitch', slug: 'a1', until: 123, strikes: 2 }]);
  });
});

it('keeps the Twitch verification notice independent of Kick until explicit resume', () => {
  const { f } = setup();
  const platforms = () => f.view({ twitch: pcfg(), kick: pcfg() }).platforms;
  f.pauseForIntegrity('twitch');
  expect(platforms().twitch.verificationRequired).toBe(true);
  expect(platforms().kick.verificationRequired).toBe(false);
  f.resumeRedeem('twitch');
  expect(platforms().twitch.verificationRequired).toBe(false);
});
