import { describe, expect, it, vi } from 'vitest';
import { LiveFarmer, bonusProgress, bonusTypeKey, httpsUrl, type ChannelReward, type LivesHost } from '../electron/lives/farmer';
import { DEFAULT_CONFIG } from '../electron/store';
import type { LivePlatformConfig, PokeIdleReward } from '../shared/types';

const NOW = 1_800_000_000_000;
const offers: PokeIdleReward[] = [
  { type: 'xp', title: 'Bônus de XP', cost: 300 },
  { type: 'captura', title: 'Bônus de Captura', cost: 500 },
  { type: 'shiny', title: 'Bônus de Shiny', cost: 1000 },
];
const reward = (over: Partial<ChannelReward>): ChannelReward => ({ id: 'r', title: '', cost: 0, available: true, inputRequired: false, ...over });

describe('bônus das lives: quanto falta', () => {
  it('pronto com o maior pacote que o saldo paga; senão o mais barato e quanto falta', () => {
    const rewards = [
      reward({ id: 'x1', title: 'Bônus +15% XP PokeIdle', cost: 300 }),
      reward({ id: 'x3', title: 'Bônus +15% XP PokeIdle (3h)', prompt: 'PokeIdle', cost: 800 }),
      reward({ id: 'c1', title: 'Bônus de +15% Capture Boost', cost: 500 }),
      reward({ id: 's1', title: 'Bônus de +15% Shiny Boost', cost: 1000 }),
    ];
    expect(bonusProgress(offers, rewards, 850, false, NOW)).toEqual([
      { type: 'xp', title: 'Bônus de XP', cost: 800, hours: 3, missing: 0, ready: true },
      { type: 'capture', title: 'Bônus de Captura', cost: 500, hours: 1, missing: 0, ready: true },
      { type: 'shiny', title: 'Bônus de Shiny', cost: 1000, hours: 1, missing: 150, ready: false },
    ]);
  });

  it('recompensa em recarga entra com cooldownUntil e não fica pronta', () => {
    const rewards = [reward({ id: 'x1', title: 'Bônus +15% XP PokeIdle', cost: 300, available: false, cooldownUntil: NOW + 60_000 })];
    expect(bonusProgress(offers, rewards, 5000, false, NOW)).toEqual([
      { type: 'xp', title: 'Bônus de XP', cost: 300, hours: 1, missing: 0, ready: false, cooldownUntil: NOW + 60_000 },
    ]);
  });

  it('oficial sem recompensas lidas usa o custo do jogo; canal comum sem o bônus fica de fora', () => {
    expect(bonusProgress(offers, [], 400, true, NOW).map((b) => [b.type, b.missing, b.ready])).toEqual([['xp', 0, true], ['capture', 100, false], ['shiny', 600, false]]);
    expect(bonusProgress(offers, [], 400, false, NOW)).toEqual([]);
    expect(bonusTypeKey('captura')).toBe('capture');
  });

  it('foto do canal: só https dos CDNs liberados na CSP', () => {
    expect(httpsUrl('https://static-cdn.jtvnw.net/jtv_user_pictures/a-70x70.png')).toBe('https://static-cdn.jtvnw.net/jtv_user_pictures/a-70x70.png');
    expect(httpsUrl('https://files.kick.com/images/user/1/profile_image/a.webp')).toBeTruthy();
    expect(httpsUrl('http://static-cdn.jtvnw.net/a.png')).toBeNull();
    expect(httpsUrl('https://evil.example/a.png')).toBeNull();
    expect(httpsUrl('javascript:alert(1)')).toBeNull();
    expect(httpsUrl(42)).toBeNull();
  });

  it('a view do canal traz foto e progresso (sem saldo lido, sem progresso)', () => {
    const host: LivesHost = { openPlayer: vi.fn(), closePlayer: vi.fn() };
    const f = new LiveFarmer(host, { now: () => NOW });
    f.official = { twitch: [{ platform: 'twitch', slug: 'a1', name: 'a1', source: 'official' }, { platform: 'twitch', slug: 'a2', name: 'a2', source: 'official' }], kick: [] };
    f.applyPoll('twitch', { channels: [
      { slug: 'a1', live: true, balance: 350, avatarUrl: 'https://static-cdn.jtvnw.net/x.png' },
      { slug: 'a2', live: true, balance: null },
    ] });
    const pcfg: LivePlatformConfig = { ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, followOfficial: true };
    const [a1, a2] = f.view({ twitch: pcfg, kick: pcfg }).platforms.twitch.channels;
    expect(a1.avatarUrl).toBe('https://static-cdn.jtvnw.net/x.png');
    expect(a1.bonusProgress?.find((b) => b.type === 'xp')).toMatchObject({ cost: 300, missing: 0, ready: true });
    expect(a1.bonusProgress?.find((b) => b.type === 'capture')).toMatchObject({ missing: 150, ready: false });
    expect(a2.avatarUrl).toBeUndefined();
    expect(a2.bonusProgress).toBeUndefined();
  });
});
