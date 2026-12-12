// Leveza das janelas de live (players e baú): o que cada janela deixa de carregar e quantas abrem.
// Lógica pura (sem Electron), usada pelo manager.ts no ciclo de vida das janelas.
//
// Por que nada aqui afeta a pontuação:
// - a Twitch credita "minutos assistidos" pelos eventos que a própria página manda para domínios dela
//   (spade/countess em *.twitch.tv, via XHR ou sendBeacon) com o vídeo tocando; a Kick, pelo player e pelas
//   chamadas a kick.com. Nenhum domínio da Twitch, da Kick ou do vídeo (ttvnw.net, live-video.net) é barrado,
//   nem os tipos de request por onde esses eventos saem (xhr, ping, webSocket, media);
// - o que cai são imagens (miniaturas, avatares, emotes), iframes de terceiros (anúncios em safeframe, que
//   o Chromium isola num processo cada) e scripts de anúncio/analytics de terceiros. São os mesmos hosts
//   que listas como a EasyList/EasyPrivacy barram, e quem usa bloqueador continua ganhando pontos nas duas.
import type { LivePlatform } from '../../shared/types';

/** player = janela de live que precisa tocar vídeo; chest = popout do chat aberto só para pegar o baú. */
export type LeanProfile = 'player' | 'chest';

/** Domínios próprios das plataformas e do vídeo: nunca barrados. */
export const FIRST_PARTY: Record<LivePlatform, string[]> = {
  twitch: ['twitch.tv', 'ttvnw.net', 'jtvnw.net', 'twitchcdn.net', 'twitchsvc.net', 'live-video.net'],
  kick: ['kick.com', 'live-video.net'],
};

/** Desafios anti-bot que a página pode mostrar num iframe: barrar travaria a página. */
const CHALLENGE_HOSTS = ['challenges.cloudflare.com', 'hcaptcha.com', 'recaptcha.net', 'arkoselabs.com', 'funcaptcha.com'];

/** Anúncio e analytics de terceiros (nada disso conta espectador). */
export const TRACKER_HOSTS = [
  'doubleclick.net', 'googlesyndication.com', 'googletagservices.com', 'googletagmanager.com', 'google-analytics.com',
  'googleadservices.com', 'adservice.google.com', 'imasdk.googleapis.com', 'amazon-adsystem.com', 'scorecardresearch.com',
  'adnxs.com', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'pubmatic.com', 'rubiconproject.com',
  'casalemedia.com', 'openx.net', 'moatads.com', 'adsrvr.org', 'facebook.net', 'ads-twitter.com', 'hotjar.com',
  'clarity.ms', 'mixpanel.com', 'browser-intake-datadoghq.com', 'ingest.sentry.io', 'branch.io', 'quantserve.com',
];

const matches = (host: string, suffix: string): boolean => host === suffix || host.endsWith(`.${suffix}`);

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.toLowerCase() : null;
  } catch { return null; }
}

/**
 * true = cancelar o request numa janela de live. Só vale para janelas marcadas (players e baú);
 * a página de leitura (pontos, GraphQL) e as janelas de login nunca passam por aqui.
 */
export function shouldBlockLiveRequest(platform: LivePlatform, profile: LeanProfile, url: string, resourceType: string): boolean {
  if (resourceType === 'mainFrame') return false;
  const host = hostOf(url);
  if (!host) return false;
  if (FIRST_PARTY[platform].some((d) => matches(host, d))) {
    // Imagem própria (miniatura, avatar, emote) não toca vídeo; no baú o ícone do botão fica.
    return profile === 'player' && resourceType === 'image';
  }
  if (TRACKER_HOSTS.some((d) => matches(host, d))) return true;
  if (resourceType === 'subFrame') {
    if (CHALLENGE_HOSTS.some((d) => matches(host, d))) return false;
    if (host === 'www.google.com' && /^\/recaptcha\//.test(new URL(url).pathname)) return false;
    return true;
  }
  return profile === 'player' && resourceType === 'image';
}

/** Teto de lives por plataforma (opção Leveza). Fora de 1..4 vira 4, o máximo de hoje. */
export function clampLivesCap(v: unknown): 1 | 2 | 3 | 4 {
  const n = Math.round(Number(v));
  return (Number.isFinite(n) && n >= 1 && n <= 4 ? n : 4) as 1 | 2 | 3 | 4;
}

/** Lives que abrem de fato: o menor entre o ajuste da página da plataforma e o teto de Leveza. */
export function effectiveMaxConcurrent(platformMax: number, cap: number): 1 | 2 | 3 | 4 {
  return Math.min(clampLivesCap(platformMax), clampLivesCap(cap)) as 1 | 2 | 3 | 4;
}

/** A cada quanto tempo cada player recebe coleta de lixo + aviso de memória (via protocolo de depuração). */
export const PLAYER_TRIM_MS = 5 * 60_000;
