import { describe, expect, it } from 'vitest';
import {
  AUTH_PARTITION, LOGIN_URL, cleanUserAgent, hasGoogleSession, hasPlatformAuthCookie, isAllowedLoginUrl, isGoogleCookieDomain, isGoogleUrl, readAuth,
  userAgentFor, usernameFromCookies,
} from '../electron/lives/auth';
import { categoryBreakdown, pushMetricsHistory } from '../shared/monitor';
import { summarizeAppMetrics } from '../electron/metrics';

const NOW = 1_800_000_000_000;
const c = (name: string, value = 'x', expirationDate?: number) => ({ name, value, ...(expirationDate !== undefined ? { expirationDate } : {}) });

describe('hasPlatformAuthCookie', () => {
  it('Twitch: só `auth-token` com valor conta como login', () => {
    expect(hasPlatformAuthCookie('twitch', [c('auth-token', 'abc')], NOW)).toBe(true);
    expect(hasPlatformAuthCookie('twitch', [c('auth-token', '')], NOW)).toBe(false);
    expect(hasPlatformAuthCookie('twitch', [c('unique_id'), c('server_session_id')], NOW)).toBe(false);
  });

  it('Kick: `session_token` conta; `kick_session` e `XSRF-TOKEN` sozinhos são visitante anônimo', () => {
    expect(hasPlatformAuthCookie('kick', [c('kick_session'), c('XSRF-TOKEN')], NOW)).toBe(false);
    expect(hasPlatformAuthCookie('kick', [c('kick_session'), c('XSRF-TOKEN'), c('session_token', '123%7Cabc')], NOW)).toBe(true);
  });

  it('ignora cookie vencido e não confunde as plataformas', () => {
    expect(hasPlatformAuthCookie('twitch', [c('auth-token', 'abc', NOW / 1000 - 1)], NOW)).toBe(false);
    expect(hasPlatformAuthCookie('twitch', [c('auth-token', 'abc', NOW / 1000 + 3600)], NOW)).toBe(true);
    expect(hasPlatformAuthCookie('kick', [c('auth-token', 'abc')], NOW)).toBe(false);
    expect(hasPlatformAuthCookie('twitch', [c('session_token', 'abc')], NOW)).toBe(false);
  });
});

describe('readAuth / usernameFromCookies', () => {
  it('Twitch lê o nome do cookie `login`', () => {
    const cookies = [c('auth-token', 'abc'), c('login', 'gaules')];
    expect(usernameFromCookies('twitch', cookies)).toBe('gaules');
    expect(readAuth('twitch', cookies, NOW)).toEqual({ connected: true, username: 'gaules', checkedAt: NOW });
  });
  it('sem login não expõe nome, mesmo com cookie `login` sobrando', () => {
    expect(readAuth('twitch', [c('login', 'velho')], NOW)).toEqual({ connected: false, checkedAt: NOW });
  });
  it('Kick não tem nome em cookie', () => {
    expect(readAuth('kick', [c('session_token', 't')], NOW)).toEqual({ connected: true, checkedAt: NOW });
  });
});

describe('URLs e partições', () => {
  it('login abre na página oficial, em https', () => {
    expect(LOGIN_URL.twitch).toBe('https://www.twitch.tv/login');
    expect(LOGIN_URL.kick).toBe('https://kick.com/login');
    expect(AUTH_PARTITION).toEqual({ twitch: 'persist:pokeauto-twitch', kick: 'persist:pokeauto-kick' });
  });

  it('janela de login só navega por hosts da plataforma e provedores de login, sempre https', () => {
    expect(isAllowedLoginUrl('twitch', 'https://www.twitch.tv/login')).toBe(true);
    expect(isAllowedLoginUrl('twitch', 'https://id.twitch.tv/oauth2/authorize')).toBe(true);
    expect(isAllowedLoginUrl('twitch', 'http://www.twitch.tv/login')).toBe(false);
    expect(isAllowedLoginUrl('twitch', 'https://twitch.tv.evil.com/login')).toBe(false);
    expect(isAllowedLoginUrl('twitch', 'https://kick.com')).toBe(false);
    expect(isAllowedLoginUrl('kick', 'https://kick.com/')).toBe(true);
    expect(isAllowedLoginUrl('kick', 'https://accounts.google.com/o/oauth2')).toBe(true);
    expect(isAllowedLoginUrl('kick', 'javascript:alert(1)')).toBe(false);
  });

  it('user agent perde os sufixos Electron e do app', () => {
    const ua = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) pokeauto/0.1.0 Chrome/140.0.0.0 Electron/45.7.0 Safari/537.36';
    expect(cleanUserAgent(ua)).toBe('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
  });

  it('Google recebe o UA verdadeiro do Electron; Twitch e Kick recebem o UA limpo', () => {
    const ua = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) pokeauto/0.1.0 Chrome/140.0.0.0 Electron/45.7.0 Safari/537.36';
    expect(userAgentFor('https://accounts.google.com/v3/signin', ua)).toBe(ua);
    expect(userAgentFor('https://www.gstatic.com/x.js', ua)).toBe(ua);
    expect(userAgentFor('https://accounts.youtube.com/accounts/SetSID', ua)).toBe(ua);
    expect(userAgentFor('https://kick.com/login', ua)).toBe(cleanUserAgent(ua));
    expect(userAgentFor('https://www.twitch.tv/login', ua)).toBe(cleanUserAgent(ua));
    expect(isGoogleUrl('https://google.com.evil.io/')).toBe(false);
    expect(isGoogleUrl('nada')).toBe(false);
  });

  it('sessão Google só conta com SID válido em google.com; domínios do Google reconhecidos', () => {
    const now = 1_800_000_000_000;
    expect(hasGoogleSession([{ name: 'SID', value: 'x', domain: '.google.com' }], now)).toBe(true);
    expect(hasGoogleSession([{ name: 'SID', value: 'x', domain: '.google.com', expirationDate: now / 1000 - 5 }], now)).toBe(false);
    expect(hasGoogleSession([{ name: 'NID', value: 'x', domain: '.google.com' }], now)).toBe(false);
    expect(hasGoogleSession([{ name: 'SID', value: 'x', domain: '.kick.com' }], now)).toBe(false);
    expect(isGoogleCookieDomain('.google.com.br')).toBe(true);
    expect(isGoogleCookieDomain('accounts.youtube.com')).toBe(true);
    expect(isGoogleCookieDomain('.twitch.tv')).toBe(false);
  });
});

describe('Monitor ao vivo', () => {
  it('guarda só as 24 leituras mais recentes', () => {
    let h: ReturnType<typeof pushMetricsHistory> = [];
    for (let i = 0; i < 30; i++) h = pushMetricsHistory(h, { updatedAt: i, totalCpuPercent: i, totalRamMb: i * 10 });
    expect(h).toHaveLength(24);
    expect(h[0]).toEqual({ t: 6, cpu: 6, ramMb: 60 });
    expect(h[23].t).toBe(29);
  });

  it('separa memória por origem; processo sem categoria vai para o app', () => {
    const pm = (pid: number, kb: number) => ({ pid, type: 'Tab', cpu: { percentCPUUsage: 1, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: kb, peakWorkingSetSize: kb } }) as unknown as Electron.ProcessMetric;
    const cats = new Map([[1, 'accounts' as const], [2, 'twitch' as const], [3, 'kick' as const]]);
    const s = summarizeAppMetrics([pm(1, 204_800), pm(2, 102_400), pm(3, 51_200), pm(4, 10_240)], NOW, (pid) => cats.get(pid));
    const by = categoryBreakdown(s.processes);
    expect(by.accounts.ramMb).toBe(200);
    expect(by.twitch.ramMb).toBe(100);
    expect(by.kick.ramMb).toBe(50);
    expect(by.app).toEqual({ ramMb: 10, cpuPercent: 1, count: 1 });
  });
});
