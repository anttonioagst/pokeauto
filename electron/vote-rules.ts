// Regras puras da janela de voto (sem Electron, testáveis em Node).
export const VOTE_URL = 'https://idlehub.io/jogo/pokeidle-io?votar=1#votar';

/** Hosts que a janela pode abrir: o IdleHub, o login (Google, Discord, Twitch...) e os captchas. */
const VOTE_HOSTS = /(^|\.)(idlehub\.io|google\.com|google\.[a-z]{2,3}(\.[a-z]{2})?|youtube\.com|accounts\.youtube\.com|gstatic\.com|googleusercontent\.com|discord\.com|discordapp\.com|twitch\.tv|apple\.com|facebook\.com|recaptcha\.net|hcaptcha\.com|cloudflare\.com|challenges\.cloudflare\.com)$/i;

export function isAllowedVoteUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && VOTE_HOSTS.test(u.hostname);
  } catch { return false; }
}

/**
 * Um POST concluído no IdleHub com "vot" no caminho e status 2xx. É a melhor pista disponível sem ler a página;
 * o endpoint real só se confirma no teste ao vivo, por isso o botão manual da tela continua existindo.
 */
export function looksLikeVoteSubmit(d: { method: string; url: string; statusCode: number }): boolean {
  if (d.method.toUpperCase() !== 'POST' || d.statusCode < 200 || d.statusCode >= 300) return false;
  try {
    const u = new URL(d.url);
    return /(^|\.)idlehub\.io$/i.test(u.hostname) && /vot/i.test(u.pathname);
  } catch { return false; }
}

export const VOTE_PARTITION = 'persist:pokeauto-idlehub';
