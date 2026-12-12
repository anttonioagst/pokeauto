import { describe, expect, it } from 'vitest';
import { clampLivesCap, effectiveMaxConcurrent, shouldBlockLiveRequest } from '../electron/lives/lean';
import { appProcessLabel, ownerBreakdown } from '../shared/monitor';

describe('shouldBlockLiveRequest', () => {
  const block = (url: string, type: string, profile: 'player' | 'chest' = 'player', platform: 'twitch' | 'kick' = 'twitch') =>
    shouldBlockLiveRequest(platform, profile, url, type);

  it('nunca barra o que conta ponto: página, vídeo, GraphQL, spade (xhr/ping) e websocket', () => {
    expect(block('https://www.twitch.tv/gaules', 'mainFrame')).toBe(false);
    expect(block('https://video-weaver.sao03.hls.ttvnw.net/v1/playlist/x.m3u8', 'xhr')).toBe(false);
    expect(block('https://gql.twitch.tv/gql', 'xhr')).toBe(false);
    expect(block('https://spade.twitch.tv/track', 'ping')).toBe(false);
    expect(block('https://spade.twitch.tv/track', 'xhr')).toBe(false);
    expect(block('wss://pubsub-edge.twitch.tv/v1', 'webSocket')).toBe(false);
    expect(block('https://static.twitchcdn.net/assets/core.js', 'script')).toBe(false);
    expect(block('https://abc.us-west-2.playback.live-video.net/api/video/v1/x.m3u8', 'xhr', 'player', 'kick')).toBe(false);
    expect(block('https://kick.com/api/v2/channels/brtt', 'xhr', 'player', 'kick')).toBe(false);
    expect(block('https://websockets.kick.com/viewer/v1/connect', 'webSocket', 'player', 'kick')).toBe(false);
  });

  it('barra imagens no player, mas não no baú (o botão é achado pelo ícone)', () => {
    expect(block('https://static-cdn.jtvnw.net/jtv_user_pictures/a.png', 'image')).toBe(true);
    expect(block('https://files.kick.com/images/user/1/profile.webp', 'image', 'player', 'kick')).toBe(true);
    expect(block('https://static-cdn.jtvnw.net/jtv_user_pictures/a.png', 'image', 'chest')).toBe(false);
  });

  it('barra anúncio/analytics de terceiros e iframes de terceiros, menos desafios anti-bot', () => {
    expect(block('https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script', 'player', 'kick')).toBe(true);
    expect(block('https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'script')).toBe(true);
    expect(block('https://tpc.googlesyndication.com/safeframe/1-0-40/html/container.html', 'subFrame', 'chest')).toBe(true);
    expect(block('https://some-ad-partner.example/frame.html', 'subFrame')).toBe(true);
    expect(block('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x', 'subFrame', 'player', 'kick')).toBe(false);
    expect(block('https://www.google.com/recaptcha/api2/anchor?k=1', 'subFrame')).toBe(false);
    expect(block('https://www.twitch.tv/embed/x/chat', 'subFrame')).toBe(false);
  });

  it('não confunde domínio parecido com domínio próprio', () => {
    expect(block('https://eviltwitch.tv/x.js', 'subFrame')).toBe(true);
    expect(block('https://notdoubleclick.net/x.js', 'script')).toBe(false);
  });
});

describe('teto de Leveza', () => {
  it('fica entre 1 e 4; inválido vira 4 (o máximo de hoje)', () => {
    expect(clampLivesCap(2)).toBe(2);
    expect(clampLivesCap(undefined)).toBe(4);
    expect(clampLivesCap(0)).toBe(4);
    expect(clampLivesCap(9)).toBe(4);
    expect(clampLivesCap('3')).toBe(3);
  });
  it('vale o menor entre a página da plataforma e o teto', () => {
    expect(effectiveMaxConcurrent(4, 1)).toBe(1);
    expect(effectiveMaxConcurrent(2, 4)).toBe(2);
    expect(effectiveMaxConcurrent(3, 3)).toBe(3);
  });
});

describe('ownerBreakdown', () => {
  it('soma por dono e dá nome aos processos do app pelo tipo', () => {
    const list = ownerBreakdown([
      { pid: 1, type: 'Tab', cpuPercent: 5, ramMb: 400, category: 'twitch', owner: 'Twitch · gaules' },
      { pid: 2, type: 'Tab', cpuPercent: 1, ramMb: 90, category: 'twitch', owner: 'Twitch · gaules' },
      { pid: 3, type: 'GPU', cpuPercent: 3, ramMb: 200 },
      { pid: 4, type: 'Tab', cpuPercent: 0, ramMb: 250, category: 'app', owner: 'Interface do PokeAuto' },
    ]);
    expect(list.map((o) => [o.owner, o.ramMb, o.count])).toEqual([
      ['Twitch · gaules', 490, 2], ['Interface do PokeAuto', 250, 1], [appProcessLabel('GPU'), 200, 1],
    ]);
    expect(list[2].category).toBe('app');
  });
});
