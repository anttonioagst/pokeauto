// Conexão das contas Twitch e Kick. O login acontece na página oficial, numa partição
// isolada; o app só lê se o cookie de sessão existe. Senha nunca passa pelo PokeAuto.
import type { LivePlatform, LivesAuthState, PlatformAuth } from '../../shared/types';

export const AUTH_PARTITION: Record<LivePlatform, string> = {
  twitch: 'persist:pokeauto-twitch',
  kick: 'persist:pokeauto-kick',
};

export const LOGIN_URL: Record<LivePlatform, string> = {
  twitch: 'https://www.twitch.tv/login',
  kick: 'https://kick.com/login',
};

/** Origem usada para ler os cookies de sessão de cada plataforma. */
export const AUTH_ORIGIN: Record<LivePlatform, string> = {
  twitch: 'https://www.twitch.tv',
  kick: 'https://kick.com',
};

export const LOGIN_TITLE: Record<LivePlatform, string> = {
  twitch: 'Conectar Twitch · login no site oficial, o PokeAuto não vê nem guarda sua senha',
  kick: 'Conectar Kick · login no site oficial, o PokeAuto não vê nem guarda sua senha',
};

/** Hosts em que a janela de login pode navegar (inclui provedores de login social). */
const LOGIN_HOSTS: Record<LivePlatform, RegExp> = {
  twitch: /(^|\.)(twitch\.tv|ttvnw\.net|jtvnw\.net|google\.com|accounts\.youtube\.com|apple\.com|facebook\.com|amazon\.com|recaptcha\.net|gstatic\.com|hcaptcha\.com|arkoselabs\.com)$/i,
  kick: /(^|\.)(kick\.com|google\.com|accounts\.youtube\.com|apple\.com|discord\.com|recaptcha\.net|gstatic\.com|hcaptcha\.com|cloudflare\.com)$/i,
};

export interface CookieLike { name: string; value: string; expirationDate?: number }

/**
 * Cookie que só existe com login feito. Twitch: `auth-token`. Kick: `session_token`
 * (`kick_session` e `XSRF-TOKEN` também aparecem para visitante anônimo, então não contam).
 */
export const AUTH_COOKIE: Record<LivePlatform, string> = { twitch: 'auth-token', kick: 'session_token' };

const alive = (c: CookieLike, nowSec: number) => !!c.value && (c.expirationDate === undefined || c.expirationDate > nowSec);

export function hasPlatformAuthCookie(platform: LivePlatform, cookies: CookieLike[], now: number = Date.now()): boolean {
  const nowSec = now / 1000;
  return cookies.some((c) => c.name === AUTH_COOKIE[platform] && alive(c, nowSec));
}

/** Nome de usuário quando a plataforma o expõe em cookie (Twitch grava `login`). */
export function usernameFromCookies(platform: LivePlatform, cookies: CookieLike[]): string | undefined {
  if (platform !== 'twitch') return undefined;
  const raw = cookies.find((c) => c.name === 'login' && c.value)?.value;
  if (!raw) return undefined;
  try { return decodeURIComponent(raw).slice(0, 40); } catch { return raw.slice(0, 40); }
}

export function readAuth(platform: LivePlatform, cookies: CookieLike[], now: number = Date.now()): PlatformAuth {
  const connected = hasPlatformAuthCookie(platform, cookies, now);
  const username = connected ? usernameFromCookies(platform, cookies) : undefined;
  return { connected, ...(username ? { username } : {}), checkedAt: now };
}

export function isAllowedLoginUrl(platform: LivePlatform, url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && LOGIN_HOSTS[platform].test(u.hostname);
  } catch { return false; }
}

export const emptyAuth = (): LivesAuthState => ({
  twitch: { connected: false, checkedAt: null },
  kick: { connected: false, checkedAt: null },
});

/** User agent do Chrome sem os sufixos `Electron/x` e do app (Twitch e Kick tratam como navegador comum). */
export const cleanUserAgent = (ua: string): string => ua.replace(/\s(?:Electron|pokeauto)\/\S+/gi, '');

const GOOGLE_HOST = /(^|\.)(google\.com|google\.[a-z]{2,3}(\.[a-z]{2})?|youtube\.com|gstatic\.com|googleusercontent\.com)$/i;

/** Páginas do Google (login com Google dentro da Twitch/Kick). */
export function isGoogleUrl(url: string): boolean {
  try { return GOOGLE_HOST.test(new URL(url).hostname); } catch { return false; }
}

/**
 * O Google recusa ("este navegador ou app pode não ser seguro") quando um app embutido finge ser o
 * Chrome: o UA diz Chrome, mas o resto do navegador não bate. Mesma técnica do app de referência:
 * nas páginas do Google vai o UA verdadeiro do Electron (o app se apresenta como é); no resto, o UA limpo.
 */
export function userAgentFor(url: string, original: string): string {
  return isGoogleUrl(url) ? original : cleanUserAgent(original);
}

/** Cookies de sessão do Google que provam um login ativo (para reaproveitar entre partições do próprio app). */
export const GOOGLE_SESSION_COOKIES = new Set(['SID', '__Secure-1PSID', '__Secure-3PSID']);

export function isGoogleCookieDomain(domain: string | undefined): boolean {
  const d = (domain ?? '').replace(/^\./, '');
  return /(^|\.)(google\.[a-z]{2,3}(\.[a-z]{2})?|youtube\.com)$/i.test(d);
}

export function hasGoogleSession(cookies: (CookieLike & { domain?: string })[], now: number = Date.now()): boolean {
  return cookies.some((c) => GOOGLE_SESSION_COOKIES.has(c.name) && /(^|\.)google\.com$/i.test((c.domain ?? '').replace(/^\./, '')) && alive(c, now / 1000));
}
