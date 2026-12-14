import { OFFICIAL_ACTION } from './rejection';
import type { Redemption, redemptionJournal } from './redemptions';
// Farming de pontos de canal, por plataforma (Twitch e Kick separadas).
// Modelo: a conta da plataforma conectada no PokeAuto assiste até N canais seguidos que estão AO VIVO,
// com o player oficial real (mudo). Tudo que aparece na tela é medido na própria plataforma:
// - ao vivo / espectadores: GraphQL da Twitch (`user.stream`) e API v2 da Kick (`livestream`);
// - pontos: saldo do canal (`communityPoints.balance` / `/channels/{slug}/points`); o ganho do dia é a
//   soma das altas de saldo vistas entre duas leituras (nada estimado);
// - baús: só os que o app realmente resgatou;
// - tempo assistido: relógio enquanto o player está aberto e o canal está ao vivo.
// Este arquivo é lógica pura (sem Electron): o main faz as leituras e abre/fecha os players.
import type {
  DailyChannelStat, DailyLivesStat, LiveChannel, LiveChannelStatus, LivePlatform, LivePlatformConfig, LiveSlotChoice, LivesPlatformView, LivesView,
  BonusProgress, PokeIdleReward,
} from '../../shared/types';
import { dayKey, trimChannelHistory, trimHistory } from '../../shared/livesStats';
import { channelScores, splitGain } from '../../shared/livesRanking';
import type { Dict, EstadoState } from '../pokeidle/protocol';
import { type GameEvent, type RedeemDecision, type RedeemGoal, type RedeemOption, REDEEM_AUTO, decideRedeem, parseGameEvent } from './redeem-brain';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
export const PLATFORMS: LivePlatform[] = ['twitch', 'kick'];

export function parseOfficialChannels(estado: EstadoState): LiveChannel[] {
  const out: LiveChannel[] = [];
  for (const platform of PLATFORMS) {
    const block = estado[platform];
    const list = isObj(block) && Array.isArray(block.oficiais) ? block.oficiais : [];
    for (const it of list) {
      if (isObj(it) && it.ativo === false) continue;
      const pick = (...vals: unknown[]) => String(vals.find((v) => typeof v === 'string' && v) ?? '');
      const slug = typeof it === 'string'
        ? it
        : isObj(it)
          ? platform === 'twitch'
            ? pick(it.login, it.canal, it.slug, it.nome)
            : pick(it.slug, it.canal, it.login, it.nome)
          : '';
      if (!slug || !SLUG_RE.test(slug.toLowerCase())) continue;
      const name = isObj(it) && typeof it.nome === 'string' && it.nome ? it.nome : slug;
      // `aoVivo`/`espectadores` do próprio jogo: poupam leituras na Kick quando o canal está offline.
      const live = isObj(it) && typeof it.aoVivo === 'boolean' ? it.aoVivo : undefined;
      const viewers = isObj(it) ? Number(it.espectadores) : NaN;
      out.push({
        platform, slug: slug.toLowerCase(), name, source: 'official',
        ...(live !== undefined ? { live } : {}), ...(live !== undefined && Number.isFinite(viewers) && viewers >= 0 ? { viewers } : {}),
      });
    }
  }
  return out;
}

/** Nome do bônus como o jogo mostra (twitch.bonus.{tipo}); `titulo` é opcional no protocolo. */
export const BONUS_LABEL: Record<string, string> = { xp: 'Bônus de XP', captura: 'Bônus de Captura', shiny: 'Bônus de Shiny' };

/**
 * Bônus do PokeIdle trocáveis por pontos (`estado.{plataforma}.recompensas`). O cliente oficial
 * (app.js v1.540.10, montarTwitch/montarKick) só lê `tipo` e `custo`; `titulo` pode não vir.
 */
export function parseRewards(estado: EstadoState): Record<LivePlatform, PokeIdleReward[]> {
  const out: Record<LivePlatform, PokeIdleReward[]> = { twitch: [], kick: [] };
  for (const platform of PLATFORMS) {
    const block = estado[platform];
    const list = isObj(block) && Array.isArray(block.recompensas) ? block.recompensas : [];
    for (const it of list) {
      if (!isObj(it)) continue;
      const type = typeof it.tipo === 'string' ? it.tipo.trim().slice(0, 24) : '';
      const cost = Number(it.custo);
      if (!/^[a-z0-9_-]{1,24}$/.test(type) || !Number.isInteger(cost) || cost <= 0) continue;
      const title = (typeof it.titulo === 'string' && it.titulo.trim() ? it.titulo.trim() : BONUS_LABEL[type] ?? `Bônus ${type}`).slice(0, 80);
      if (out[platform].some((r) => r.type === type)) continue;
      out[platform].push({ type, title, cost });
    }
  }
  return out;
}

/**
 * Página do canal nas duas plataformas. A Twitch dava 0 ponto com o player embutido
 * (player.twitch.tv com `parent` falso): o embed fora de um site parceiro não conta como espectador
 * logado para pontos de canal. A Kick, que sempre usou a página do canal, credita (medido: +20 em 19 min).
 * Na janela estreita o chat da Twitch fica recolhido, então o custo extra é pequeno.
 */
export function playerUrl(ch: Pick<LiveChannel, 'platform' | 'slug'>): string {
  return ch.platform === 'twitch'
    ? `https://www.twitch.tv/${encodeURIComponent(ch.slug)}`
    : `https://kick.com/${encodeURIComponent(ch.slug)}`;
}

/**
 * Semente dos canais oficiais (vistos no Hubzy em 2026-12-11). Vale só até o jogo mandar a lista
 * de verdade (`estado.*.oficiais`), que substitui e fica salva em disco.
 */
export const OFFICIAL_SEED: Record<LivePlatform, string[]> = {
  twitch: [
    'aXtLOL', 'Biscoitao', 'brtt', 'ClovaoBengala', 'cogu', 'Daniels', 'DenisSniderTV', 'dersin2k', 'FaturetoSL', 'fnblol9', 'Guaxilol1',
    'Kennzy', 'matta', 'mecmeno', 'Moulazz', 'ookina', 'PatoPapao', 'revolta', 'Rodil', 'Techzz', 'TFToddy', 'yeTz', 'YoDa',
  ],
  kick: ['AxT', 'Biscoitao', 'brtt', 'clovaobengalalol', 'cogu', 'daniels', 'Darklinkzin', 'DenisSnider'],
};

export function seedOfficialChannels(platform: LivePlatform): LiveChannel[] {
  return OFFICIAL_SEED[platform].map((n) => ({ platform, slug: n.toLowerCase(), name: n, source: 'official' as const, origin: 'semente' as const }));
}

/** Estado do PokeIdle de uma plataforma (o `estado.eu.twitch/kick` do cliente oficial). */
export interface GameLiveState {
  /** Conta do jogo com a plataforma vinculada (`vinculado ?? !!login`). Sem isso o resgate não é creditado. */
  linked: boolean;
  login: string | null;
  /** tipo → fim do bônus (ms, relógio do servidor). */
  bonus: Record<string, number>;
  /** Minutos de bônus por resgate. */
  minutes: number;
  rewards: PokeIdleReward[];
  /** Evento do jogo com buff de XP (estado.evento). */
  event?: GameEvent | null;
  /** O que a conta vinculada está fazendo (para o resgate automático inteligente). */
  goal?: RedeemGoal | null;
}

export function parseGameLive(estado: EstadoState, platform: LivePlatform): GameLiveState | null {
  const b = estado[platform];
  if (!isObj(b)) return null;
  const bonus: Record<string, number> = {};
  if (isObj(b.bonus)) for (const [k, v] of Object.entries(b.bonus)) { const n = Number(v); if (Number.isFinite(n) && n > 0) bonus[k] = n; }
  const login = typeof b.login === 'string' && b.login ? b.login : null;
  const event = parseGameEvent((estado as Dict).evento);
  return {
    linked: typeof b.vinculado === 'boolean' ? b.vinculado : !!login,
    login,
    bonus,
    minutes: Number(b.minutos) || 60,
    rewards: parseRewards(estado)[platform],
    ...(event ? { event } : {}),
  };
}

const BONUS_WORDS: Record<string, RegExp> = { xp: /\bxp\b|experi[eê]ncia|exp\b/i, captura: /captur|catch/i, shiny: /shiny|brilhante/i };
/** Palavra do tipo nos pacotes multi-hora (mesma regra do app de referência). */
const PACKAGE_WORDS: Record<string, RegExp> = { xp: /\bxp\b/i, captura: /captur/i, shiny: /lure|shiny/i };
const POKEIDLE_RE = /poke\s*idle/i;

/** Horas de um pacote pelo título: "(3h)", "5 h", "10 horas"; sem número = 1 h. Fora de 1–10 vira 1. */
export function rewardHours(title: string): number {
  const m = /\((\d{1,2})\s*h(?:oras?)?\)/i.exec(title) ?? /\b(\d{1,2})\s*h(?:oras?)?\b/i.exec(title);
  const n = m ? Number(m[1]) : 1;
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 1;
}

/**
 * Todas as recompensas do canal que valem o bônus do PokeIdle, com as horas de cada pacote:
 * - a de 1 h com o mesmo custo do jogo e o tipo no título (como antes);
 * - os pacotes (1h, 3h, 5h, 10h…) com custo próprio, mas só quando título + descrição citam o PokeIdle e o tipo
 *   (nunca resgata uma recompensa qualquer do streamer) e o custo é plausível (≥ metade do de 1 h).
 * Pausadas, sem estoque, em recarga ou que pedem texto ficam de fora.
 */
export function matchChannelRewards(rewards: ChannelReward[], want: PokeIdleReward): (ChannelReward & { hours: number })[] {
  const word = BONUS_WORDS[want.type] ?? new RegExp(want.type.replace(/[^a-z0-9]/gi, '') || '^$', 'i');
  const pkg = PACKAGE_WORDS[want.type] ?? word;
  const anyType = (t: string) => Object.values(PACKAGE_WORDS).some((re) => re.test(t));
  const out: (ChannelReward & { hours: number })[] = [];
  for (const r of rewards) {
    if (!r.available || r.inputRequired || !Number.isFinite(r.cost) || r.cost <= 0) continue;
    const exact = r.cost === want.cost && (word.test(r.title) || sameTitle(r.title, want.title));
    const typed = pkg.test(r.title) || (!anyType(r.title) && pkg.test(r.prompt ?? ''));
    const variant = POKEIDLE_RE.test(`${r.title} ${r.prompt ?? ''}`) && typed && r.cost >= want.cost / 2;
    if (exact || variant) out.push({ ...r, hours: rewardHours(r.title) });
  }
  return out;
}

/** Maior pacote que o saldo paga (empate: o mais barato); sem saldo que pague, o mais barato (para dizer quanto falta). */
export function pickPackage<T extends ChannelReward & { hours: number }>(list: T[], balance?: number | null): T | null {
  const ok = balance === undefined || balance === null ? [] : list.filter((r) => r.cost <= balance);
  if (ok.length) return ok.reduce((a, b) => (b.hours > a.hours || (b.hours === a.hours && b.cost < a.cost) ? b : a));
  return list.length ? list.reduce((a, b) => (b.cost < a.cost || (b.cost === a.cost && b.hours < a.hours) ? b : a)) : null;
}

/** Recompensa do canal para o bônus do PokeIdle: o maior pacote que `balance` paga, ou o mais barato. */
export function matchChannelReward(rewards: ChannelReward[], want: PokeIdleReward, balance?: number | null): (ChannelReward & { hours: number }) | null {
  return pickPackage(matchChannelRewards(rewards, want), balance);
}

/** Hosts das fotos de canal liberados no img-src da CSP (index.html). */
const AVATAR_HOSTS = new Set(['static-cdn.jtvnw.net', 'files.kick.com', 'kick.com']);
/** Foto do canal: só https dos CDNs da Twitch/Kick (vai para um <img> da interface). */
export const httpsUrl = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v : null;
  if (!s || s.length > 500) return null;
  try { const u = new URL(s); return u.protocol === 'https:' && AVATAR_HOSTS.has(u.hostname) ? s : null; } catch { return null; }
};

/** Tipo do bônus no contrato da central ('captura' do jogo vira 'capture'). */
export const bonusTypeKey = (type: string): string => (type === 'captura' ? 'capture' : type);

/**
 * Quanto falta para cada bônus do PokeIdle com o saldo do canal: o maior pacote que o saldo paga (pronto) ou o mais
 * barato (quanto falta). Pacote em recarga conta, com `cooldownUntil`. Canal oficial sem recompensas lidas usa o custo
 * do jogo (pacote de 1 h); canal próprio do usuário sem o bônus fica de fora.
 */
export function bonusProgress(offers: PokeIdleReward[], rewards: ChannelReward[], balance: number, official: boolean, now: number): BonusProgress[] {
  const out: BonusProgress[] = [];
  const usable = rewards.map((r) => (!r.available && r.cooldownUntil && r.cooldownUntil > now ? { ...r, available: true } : r));
  for (const want of offers) {
    const pkgs = matchChannelRewards(usable, want);
    const pick = pkgs.length ? pickPackage(pkgs, balance) : null;
    if (!pick && !(official && !rewards.length)) continue;
    const cost = pick?.cost ?? want.cost;
    const cooldown = pick ? rewards.find((r) => r.id === pick.id)?.cooldownUntil : undefined;
    const cooling = cooldown !== undefined && cooldown > now;
    out.push({
      type: bonusTypeKey(want.type), title: want.title, cost, hours: pick?.hours ?? 1,
      missing: Math.max(0, cost - balance), ready: balance >= cost && !cooling,
      ...(cooling ? { cooldownUntil: cooldown } : {}),
    });
  }
  return out;
}

/** Watchdog do player: checagem a cada 30 s; parado por 2 → 4 → 8 checagens (1 → 2 → 4 min) recarrega. */
export interface StallState { stalls: number; retries: number }
export function stallCheck(s: StallState, moving: boolean): boolean {
  if (moving) { s.stalls = 0; s.retries = 0; return false; }
  s.stalls++;
  if (s.stalls < 2 << Math.min(2, s.retries)) return false;
  s.stalls = 0;
  s.retries++;
  return true;
}

/** Após um resgate, saldo que volta a subir além do esperado nesta janela = estorno (pontos devolvidos). */
export const REFUND_WINDOW_MS = 30 * 60_000;
/** Canal tirado à mão das vagas automáticas não volta sozinho por este tempo. */
export const SWAP_GUARD_MS = 30 * 60_000;
/** Kick: oficial que o jogo diz offline e com saldo lido há menos disso não é relido. */
export const OFFLINE_SKIP_MS = 10 * 60_000;
/** `oficiais[].aoVivo` só vale se o jogo mandou há menos disso. */
const GAME_LIVE_FRESH_MS = 3 * 60_000;
const CHEST_POINTS = 50;

/**
 * Pontos por hora assistindo, quando o canal ainda não tem ritmo medido: Twitch 10 a cada 5 min + baú de 50 a cada
 * ~15 min (320/h); Kick medido aqui (+20 em 19 min, ~60/h).
 */
export const TYPICAL_POINTS_PER_HOUR: Record<LivePlatform, number> = { twitch: 320, kick: 60 };

/** Custos da wiki oficial (2026-12-11), usados quando `recompensas` não traz o tipo. */
export const DEFAULT_BONUS_COST: Record<LivePlatform, Record<string, number>> = {
  twitch: { xp: 300, captura: 500, shiny: 1000 },
  kick: { xp: 200, captura: 500, shiny: 1000 },
};

/** Sem o bônus avançar no jogo depois disso, o resgate conta como não creditado (recusado; os pontos voltam). */
export const CREDIT_CHECK_MS = 3 * 60_000;

export type RedeemPlan =
  | { action: 'redeem'; slug: string; channelId: string | null; reward: ChannelReward & { hours?: number }; type: string; minutes: number; why?: string; reason?: string }
  | { action: 'skip'; reason: string | null };

/**
 * Lives em 160p: na playlist mestre (HLS) fica só a variante de menor banda, então o player não tem
 * como subir a qualidade. Devolve null quando não é uma mestre com 2+ variantes de vídeo.
 */
export function lowestVariantPlaylist(text: string): string | null {
  const lines = text.split('\n');
  const head: string[] = [];
  const variants: [string, string][] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF')) { variants.push([l, lines[i + 1] ?? '']); i++; } else head.push(l);
  }
  const video = variants.filter(([inf]) => /RESOLUTION=/.test(inf) && !/audio_only/i.test(inf));
  if (video.length < 2) return null;
  const bw = (inf: string) => Number(/BANDWIDTH=(\d+)/.exec(inf)?.[1] ?? Infinity);
  video.sort((a, b) => bw(a[0]) - bw(b[0]));
  return [...head.filter((l) => l.trim()), ...video[0]].join('\n') + '\n';
}

export { summarizeHistory, summarizeChannels, dayKey } from '../../shared/livesStats';
export type { HistorySummary } from '../../shared/livesStats';

const SLUG_RE = /^[a-z0-9_-]{2,40}$/;
const RESERVED = new Set(['videos', 'video', 'directory', 'categories', 'category', 'settings', 'downloads', 'p', 'search', 'clips', 'login', 'signup']);
const HOSTS: Record<string, LivePlatform> = {
  'twitch.tv': 'twitch', 'www.twitch.tv': 'twitch', 'm.twitch.tv': 'twitch',
  'kick.com': 'kick', 'www.kick.com': 'kick',
};

/** Aceita `gaules`, `@gaules`, `twitch.tv/gaules`, `https://www.twitch.tv/gaules/videos`, `https://kick.com/fulano?x=1`. */
export function parseChannelInput(raw: string, defaultPlatform: LivePlatform): LiveChannel | null {
  if (typeof raw !== 'string') return null;
  let t = raw.trim().replace(/[?#].*$/, '').replace(/^@/, '');
  let platform: LivePlatform = defaultPlatform;
  if (t.includes('/') || t.includes('.')) {
    let u: URL;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const p = HOSTS[u.hostname.toLowerCase()];
    if (!p) return null;
    platform = p;
    const seg = u.pathname.split('/').filter(Boolean)[0] ?? '';
    try { t = decodeURIComponent(seg).replace(/^@/, ''); } catch { return null; }
  }
  const slug = t.toLowerCase();
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) return null;
  return { platform, slug, name: slug, source: 'custom' };
}

/** Compara títulos sem acento, caixa ou espaços extras ("Bônus de XP" = "bonus de  xp"). */
export const sameTitle = (a: string, b: string): boolean => {
  const n = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const x = n(a); const y = n(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

export interface PlayerOpts { mode: LivePlatformConfig['mode']; quality160p: boolean }

export interface LivesHost {
  openPlayer(platform: LivePlatform, slug: string, opts: PlayerOpts): void;
  closePlayer(platform: LivePlatform, slug: string): void;
}

/** Recompensa de pontos de canal como a plataforma devolve. */
/** `prompt` é a descrição da recompensa: a Twitch exige que o resgate a repita igual (senão PROPERTIES_MISMATCH). */
export interface ChannelReward {
  id: string; title: string; prompt?: string | null; cost: number; available: boolean; inputRequired: boolean; hours?: number;
  /** Só com a recompensa ativa e em recarga na plataforma: até quando (ms). `available` fica false nesse período. */
  cooldownUntil?: number;
}

/** Baú a pegar: `claimId` (availableClaim.id) permite pegar pela GraphQL sem abrir o chat. */
export interface ChestTarget { slug: string; channelId: string | null; claimId: string | null }

/** Leitura de um canal. `balance` só existe com login. */
export interface ChannelPoll {
  slug: string;
  live: boolean | null;
  viewers?: number | null;
  title?: string | null;
  displayName?: string | null;
  /** Foto do canal (Twitch profileImageURL; Kick user.profile_pic). */
  avatarUrl?: string | null;
  channelId?: string | null;
  balance?: number | null;
  claimAvailable?: boolean;
  /** `availableClaim.id` da Twitch (baú pela GraphQL). */
  claimId?: string | null;
  /** O canal é da própria conta conectada (Twitch: currentUser.id; Kick: is_broadcaster): resgatar ali não conta. */
  owner?: boolean;
  rewards?: ChannelReward[];
  error?: string | null;
}

export interface PlatformPoll {
  /** null = não deu para saber (não mexe no nome). */
  username?: string | null;
  channels: ChannelPoll[];
  error?: string | null;
}

interface Info {
  live: boolean | null;
  viewers: number | null;
  title: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  channelId: string | null;
  balance: number | null;
  claimAvailable: boolean;
  claimId: string | null;
  owner: boolean;
  rewards: ChannelReward[];
  error: string | null;
}

interface Playing { platform: LivePlatform; slug: string; startedAt: number; lastTick: number; watchedMs: number; sinceGainMs: number }

export interface LiveFarmerOptions {
  journal?: ReturnType<typeof redemptionJournal>;
  redeemPauses?: Record<LivePlatform, string | null>;
  onRedeemPauseChange?: (pauses: Record<LivePlatform, string | null>) => void;
  now?: () => number;
  /** Chamado quando o histórico muda (o host faz debounce e persiste). */
  onHistoryChange?: () => void;
  /** Lista oficial nova vinda do jogo (o host salva em disco). */
  onOfficials?: (platform: LivePlatform, list: LiveChannel[]) => void;
  /** Diagnóstico novo (o host grava no log de eventos). */
  onNote?: (platform: LivePlatform, text: string) => void;
  /** Lista de canais que não creditam mudou (o host salva em disco). */
  onNoCreditChange?: () => void;
}

/** Sem alta de saldo depois desse tempo assistindo ao vivo, o farming registra que a plataforma não creditou. */
export const NO_GAIN_NOTE_MS = 20 * 60_000;

/**
 * Lives que a plataforma credita ao mesmo tempo, por conta. A Twitch só conta minutos assistidos em 2 canais
 * por vez (limite conhecido, o mesmo que mineradores de pontos respeitam). Medido no log de 2026-12-11 com 4
 * players: na Twitch, rodil e faturetosl ganharam ~300/h o dia inteiro e guaxilol1, moulazz e kennzy ficaram
 * parados por horas; na Kick, o mesmo padrão (cogu e moulazz ganhando, ookina8 e biscoitao parados juntos por
 * 2 h e creditando em outros horários). Player além disso só gasta CPU e memória.
 */
export const CREDITED_LIVES: Record<LivePlatform, number> = { twitch: 2, kick: 2 };

/**
 * Tempo tocando ao vivo sem nenhuma alta de saldo para trocar o canal. Twitch dá 10 pontos a cada 5 min
 * (12 min = 2 créditos perdidos); Kick credita mais devagar (+20 em 19 min medido).
 */
export const NO_CREDIT_SWAP_MS: Record<LivePlatform, number> = { twitch: 12 * 60_000, kick: 20 * 60_000 };
/** Quanto tempo o canal que não creditou fica no fim da fila: 3 h, dobrando a cada reincidência, até 24 h. */
export const NO_CREDIT_BASE_MS = 3 * 3_600_000;
export const NO_CREDIT_MAX_MS = 24 * 3_600_000;
/** Reincidência só conta se a última marca venceu há menos disso; depois a pena volta a 3 h. */
export const NO_CREDIT_MEMORY_MS = 7 * 24 * 3_600_000;

/** Canal que não creditou: no fim da fila das vagas automáticas até `until`. `strikes` = vezes seguidas. */
export interface NoCreditEntry { platform: LivePlatform; slug: string; until: number; strikes: number }
const NOTE_REPEAT_MS = 30 * 60_000;
const MAX_NOTES = 12;

/** Maior intervalo contado entre dois ticks (suspensão do Mac não vira "tempo assistido"). */
const MAX_TICK_MS = 15_000;
const CHEST_RETRY_MS = 90_000;
const REDEEM_RETRY_MS = 10 * 60_000;
/** Janela do ranking usado na escolha de canal e quanto tempo a nota fica em cache. */
const RANK_DAYS = 14;
const RANK_CACHE_MS = 60_000;
/** Player fechado há menos que isso ainda conta como tocando no intervalo (o crédito cai depois). */
const PLAY_GRACE_MS = 3 * 60_000;

export const chKey = (platform: LivePlatform, slug: string): string => `${platform}:${slug}`;

/** Uma escolha por vaga, até `maxConcurrent` (as que faltam são automáticas). */
export function slotChoices(cfg: Pick<LivePlatformConfig, 'maxConcurrent' | 'slotChoices'>): LiveSlotChoice[] {
  const limit = Math.min(4, Math.max(1, cfg.maxConcurrent));
  return Array.from({ length: limit }, (_, i) => cfg.slotChoices?.[i] ?? 'auto');
}

export class LiveFarmer {
  custom: LiveChannel[] = [];
  official: Record<LivePlatform, LiveChannel[]> = { twitch: [], kick: [] };
  rewards: Record<LivePlatform, PokeIdleReward[]> = { twitch: [], kick: [] };
  lastSyncAt: number | null = null;
  lastPollAt: Record<LivePlatform, number | null> = { twitch: null, kick: null };
  pollError: Record<LivePlatform, string | null> = { twitch: null, kick: null };
  lastRedeem: Record<LivePlatform, LivesPlatformView['lastRedeem']> = { twitch: null, kick: null };
  officialOrigin: Record<LivePlatform, 'jogo' | 'salva' | 'semente' | null> = { twitch: null, kick: null };
  officialSavedAt: Record<LivePlatform, number | null> = { twitch: null, kick: null };
  redeemStatus: Record<LivePlatform, string | null> = { twitch: null, kick: null };
  /** Conta do jogo que tem a plataforma vinculada (a única que recebe os prêmios); lembrada se ela fechar. */
  rewardAccount: Record<LivePlatform, string | null> = { twitch: null, kick: null };
  game: Record<LivePlatform, GameLiveState | null> = { twitch: null, kick: null };
  notes: Record<LivePlatform, { at: number; text: string }[]> = { twitch: [], kick: [] };
  private noteAt = new Map<string, number>();
  private journal?: LiveFarmerOptions['journal'];
  private operations: Redemption[] = [];
  private sending = new Set<LivePlatform>();
  private journalError = false;
  /** Aviso fixo quando o último resgate voltou sem crédito. */
  creditWarning: Record<LivePlatform, string | null> = { twitch: null, kick: null };
  /** Última decisão do resgate automático inteligente (com a pontuação de cada bônus). */
  brain: Record<LivePlatform, (RedeemDecision & { at: number }) | null> = { twitch: null, kick: null };
  /** Resgate automático pausado até o usuário retomar (ex.: estorno). */
  redeemPaused: Record<LivePlatform, string | null> = { twitch: null, kick: null };
  /** SwapGuard: canal → até quando não volta sozinho para uma vaga automática. */
  private skipped = new Map<string, number>();
  /** `oficiais[].aoVivo` do jogo e quando chegou. */
  private gameLive = new Map<string, { live: boolean; at: number }>();
  private slotView: Record<LivePlatform, NonNullable<LivesPlatformView['slots']>> = { twitch: [], kick: [] };
  private officialSig: Record<LivePlatform, string> = { twitch: '', kick: '' };
  private info = new Map<string, Info>();
  private playing = new Map<string, Playing>();
  private chestTry = new Map<string, number>();
  private mismatches = new Map<string, number>();
  private refreshOffers = { twitch: new Set<string>(), kick: new Set<string>() };
  private redeemTry = new Map<string, number>();
  /** Medição por canal: hora da última leitura, baús resgatados desde ela e último instante tocando ao vivo. */
  private polledAt = new Map<string, number>();
  private chestsSincePoll = new Map<string, number>();
  private lastPlayedAt = new Map<string, number>();
  private rankCache: Record<LivePlatform, { at: number; scores: Map<string, number>; fallback: number | null } | null> = { twitch: null, kick: null };
  private totalsByPlatform: Record<LivePlatform, number> = { twitch: 0, kick: 0 };
  private history: DailyLivesStat[] = [];
  private channelHistory: DailyChannelStat[] = [];
  private now: () => number;
  private onHistoryChange?: () => void;
  private onOfficials?: LiveFarmerOptions['onOfficials'];
  private onRedeemPauseChange?: LiveFarmerOptions['onRedeemPauseChange'];
  private onNote?: LiveFarmerOptions['onNote'];
  private onNoCreditChange?: () => void;
  /** Canais que tocaram ao vivo sem creditar: vão para o fim da fila (lembrado em disco). */
  private noCredit = new Map<string, NoCreditEntry>();

  constructor(private host: LivesHost, opts: LiveFarmerOptions = {}) {
    if (opts.redeemPauses) this.redeemPaused = { ...opts.redeemPauses };
    this.onRedeemPauseChange = opts.onRedeemPauseChange;
    this.now = opts.now ?? Date.now;
    this.journal = opts.journal;
    try { this.operations = this.journal?.load() ?? []; }
    catch { this.journalError = true; }
    for (const op of this.operations) this.showOperation(op);
    this.onHistoryChange = opts.onHistoryChange;
    this.onOfficials = opts.onOfficials;
    this.onNote = opts.onNote;
    this.onNoCreditChange = opts.onNoCreditChange;
    for (const p of PLATFORMS) { this.official[p] = seedOfficialChannels(p); this.officialOrigin[p] = 'semente'; }
  }

  private showOperation(op: Redemption): void {
    const { slug, title, cost, at } = op;
    this.lastRedeem[op.platform] = { slug, title, cost, at };
  }

  private saveOperations(): void {
    try { this.journal?.save(this.operations); }
    catch { this.journalError = true; }
  }

  redemptionState(p: LivePlatform) {
    return this.operations.findLast(op => op.platform === p)?.state;
  }

  private checkCredit(p: LivePlatform, t: number): void {
    if (this.sending.has(p)) return;
    const op = this.operations.find(r => r.platform === p && r.state === 'pending');
    const game = this.game[p];
    if (!op || !game?.linked || (op.login && op.login !== game.login?.toLowerCase())) return;
    const until = game.bonus[op.type] ?? 0;
    if (until > op.prevUntil && until > op.at && t - op.at <= REFUND_WINDOW_MS) {
      op.state = 'credited';
      this.creditWarning[p] = null;
      this.note(p, `credit:${op.at}`, `O PokeIdle creditou o bônus ${BONUS_LABEL[op.type] ?? op.type} do resgate em ${op.slug}.`);
    } else if (t - op.at >= CREDIT_CHECK_MS) {
      op.state = 'unknown';
      this.creditWarning[p] = `Resgate inconclusivo em ${op.slug}. Sem confirmação após 3 min. Confira se a plataforma não está vinculada no jogo a outra conta.`;
      this.note(p, `nocredit:${op.at}`, this.creditWarning[p]!);
    } else return;
    this.saveOperations();
  }

  loadSavedOfficials(platform: LivePlatform, list: LiveChannel[], savedAt: number | null): void {
    if (!list.length) return;
    this.official[platform] = list.map((c) => ({ ...c, source: 'official' as const, origin: 'jogo' as const }));
    this.officialOrigin[platform] = 'salva';
    this.officialSavedAt[platform] = savedAt;
    this.officialSig[platform] = list.map((c) => c.slug).sort().join(',');
  }

  /** Registra um diagnóstico legível (no máximo 1 por chave a cada 30 min). */
  note(platform: LivePlatform, key: string, text: string): void {
    const t = this.now();
    const last = this.noteAt.get(`${platform}:${key}`);
    if (last !== undefined && t - last < NOTE_REPEAT_MS) return;
    this.noteAt.set(`${platform}:${key}`, t);
    this.notes[platform] = [{ at: t, text }, ...this.notes[platform]].slice(0, MAX_NOTES);
    this.onNote?.(platform, text);
  }

  /** Memória salva dos canais que não creditaram (entradas vencidas ficam de fora). */
  loadNoCredit(list: NoCreditEntry[]): void {
    const t = this.now();
    this.noCredit.clear();
    for (const e of list) if (e.until > t - NO_CREDIT_MEMORY_MS) this.noCredit.set(chKey(e.platform, e.slug), { ...e });
  }

  /** Para salvar: marcas ativas e as vencidas há menos de 7 dias (guardam a reincidência). */
  getNoCredit(): NoCreditEntry[] {
    const t = this.now();
    return [...this.noCredit.values()].filter((e) => e.until > t - NO_CREDIT_MEMORY_MS).map((e) => ({ ...e }));
  }

  /** Até quando o canal fica no fim da fila (null = credita normalmente). */
  noCreditUntil(platform: LivePlatform, slug: string): number | null {
    const e = this.noCredit.get(chKey(platform, slug));
    return e && e.until > this.now() ? e.until : null;
  }

  /**
   * O canal tocou ao vivo por `NO_CREDIT_SWAP_MS` sem o saldo subir: vai para o fim da fila (3 h, dobrando
   * a cada reincidência até 24 h). O reconcile seguinte troca por outro canal ao vivo, se houver.
   */
  private markNoCredit(platform: LivePlatform, slug: string, balance: number, p: Playing): void {
    const t = this.now();
    const k = chKey(platform, slug);
    const prev = this.noCredit.get(k);
    const min = Math.round(p.sinceGainMs / 60_000);
    p.sinceGainMs = 0;
    if (prev && prev.until > t) return; // já marcado e sem substituto: segue tocando sem dobrar a pena
    const strikes = (prev && prev.until > t - NO_CREDIT_MEMORY_MS ? prev.strikes : 0) + 1;
    const until = t + Math.min(NO_CREDIT_MAX_MS, NO_CREDIT_BASE_MS * 2 ** (strikes - 1));
    this.noCredit.set(k, { platform, slug, until, strikes });
    this.onNoCreditChange?.();
    const name = platform === 'twitch' ? 'Twitch' : 'Kick';
    const d = new Date(until);
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    this.note(platform, `nocreditswap:${slug}`, `${name}: ${min} min assistindo ${slug} ao vivo e o saldo parado em ${balance}. Troco por outro canal ao vivo, se houver; ${slug} fica no fim da fila até ${hhmm}.`);
  }

  setHistory(list: DailyLivesStat[]): void { this.history = trimHistory(list.map((x) => ({ ...x })), this.now()); }
  getHistory(): DailyLivesStat[] { return this.history.map((x) => ({ ...x })); }
  setChannelHistory(list: DailyChannelStat[]): void { this.channelHistory = trimChannelHistory(list.map((x) => ({ ...x })), this.now()); }
  getChannelHistory(): DailyChannelStat[] { return this.channelHistory.map((x) => ({ ...x })); }
  setCustomChannels(list: LiveChannel[]): void { this.custom = list.map((c) => ({ ...c, source: 'custom' as const })); }

  /**
   * Lê a lista oficial e os bônus do PokeIdle de qualquer conta do jogo aberta. `labels[i]` é o nome da conta
   * de `estados[i]`: a Twitch/Kick só pode ser vinculada a uma conta do PokeIdle, e é ela que recebe os prêmios.
   * `goals[i]` é o objetivo da Progressão dessa conta (para o resgate inteligente).
   */
  sync(estados: EstadoState[], labels: string[] = [], goals: (RedeemGoal | null)[] = []): void {
    const seen: Record<LivePlatform, Map<string, LiveChannel>> = { twitch: new Map(), kick: new Map() };
    const rewards: Record<LivePlatform, PokeIdleReward[]> = { twitch: [], kick: [] };
    const game: Record<LivePlatform, GameLiveState | null> = { twitch: null, kick: null };
    const linkedLabel: Record<LivePlatform, string | null> = { twitch: null, kick: null };
    const t0 = this.now();
    estados.forEach((e, idx) => {
      for (const c of parseOfficialChannels(e)) {
        seen[c.platform].set(c.slug, { ...c, origin: 'jogo' });
        if (c.live !== undefined) this.gameLive.set(chKey(c.platform, c.slug), { live: c.live, at: t0 });
      }
      const r = parseRewards(e);
      for (const p of PLATFORMS) {
        if (r[p].length && !rewards[p].length) rewards[p] = r[p];
        const g = parseGameLive(e, p);
        if (g) g.goal = goals[idx] ?? null;
        // Prefere a conta do jogo com a plataforma vinculada (é ela que recebe o bônus).
        if (g && (!game[p] || (!game[p]!.linked && g.linked))) game[p] = g;
        if (g?.linked && !linkedLabel[p]) linkedLabel[p] = labels[idx] ?? null;
      }
    });
    let any = false;
    const t = this.now();
    for (const p of PLATFORMS) {
      this.game[p] = game[p];
      if (linkedLabel[p]) this.rewardAccount[p] = linkedLabel[p];
      if (seen[p].size) {
        const list = [...seen[p].values()];
        this.official[p] = list;
        this.officialOrigin[p] = 'jogo';
        this.officialSavedAt[p] = t;
        any = true;
        const sig = list.map((c) => c.slug).sort().join(',');
        if (sig !== this.officialSig[p]) { this.officialSig[p] = sig; this.onOfficials?.(p, list); }
      }
      if (rewards[p].length) this.rewards[p] = rewards[p];
      this.checkCredit(p, t);
    }
    if (any) this.lastSyncAt = t;
  }

  /** Canais seguidos da plataforma: os seus primeiro, depois os oficiais (se estiver seguindo), sem repetir. */
  followed(platform: LivePlatform, cfg: Pick<LivePlatformConfig, 'followOfficial'>): LiveChannel[] {
    const map = new Map<string, LiveChannel>();
    for (const c of this.custom) if (c.platform === platform) map.set(c.slug, c);
    if (cfg.followOfficial) for (const c of this.official[platform]) if (!map.has(c.slug)) map.set(c.slug, c);
    return [...map.values()];
  }

  /** Todos os canais conhecidos (compatibilidade com quem lia `lives.channels`). */
  allChannels(): LiveChannel[] {
    const map = new Map<string, LiveChannel>();
    for (const c of [...this.custom, ...this.official.twitch, ...this.official.kick]) if (!map.has(chKey(c.platform, c.slug))) map.set(chKey(c.platform, c.slug), c);
    return [...map.values()];
  }

  /**
   * Deixa tocando até `maxConcurrent` canais seguidos que estão ao vivo, na ordem de prioridade.
   * Sem conta conectada não toca nada: assistir anônimo não junta ponto para ninguém.
   */
  reconcile(platform: LivePlatform, cfg: LivePlatformConfig, connected: boolean): void {
    const mine = [...this.playing.values()].filter((p) => p.platform === platform);
    if (!cfg.enabled || !connected) { for (const p of mine) this.stopOne(platform, p.slug); this.slotView[platform] = []; return; }
    const t = this.now();
    const choices = slotChoices(cfg);
    const isLive = (slug: string) => this.info.get(chKey(platform, slug))?.live === true;
    // Vagas fixas com o canal ao vivo; a escolha explícita vale mesmo com o SwapGuard.
    const pinned = new Set<string>();
    const assign: (string | null)[] = choices.map((c) => {
      if (typeof c !== 'object' || !isLive(c.channel) || pinned.has(c.channel)) return null;
      pinned.add(c.channel);
      return c.channel;
    });
    // Vagas automáticas (e o substituto da fixa offline): quem já toca fica (sem troca à toa), depois a ordem de prioridade.
    const eligible = this.byPayout(platform, this.followed(platform, cfg)
      .filter((c) => isLive(c.slug) && !pinned.has(c.slug) && (this.skipped.get(chKey(platform, c.slug)) ?? 0) <= t));
    // Canal que não creditou vai para o fim: só toca se não houver outro ao vivo.
    const bad = (s: string) => (this.noCredit.get(chKey(platform, s))?.until ?? 0) > t;
    const playingNow = (s: string) => this.playing.has(chKey(platform, s));
    const pool = [
      ...eligible.filter((s) => !bad(s) && playingNow(s)), ...eligible.filter((s) => !bad(s) && !playingNow(s)),
      ...eligible.filter((s) => bad(s) && playingNow(s)), ...eligible.filter((s) => bad(s) && !playingNow(s)),
    ];
    choices.forEach((c, i) => { if (c !== 'off' && !assign[i]) assign[i] = pool.shift() ?? null; });
    const want = new Set(assign.filter((s): s is string => !!s));
    for (const p of mine) if (!want.has(p.slug)) this.stopOne(platform, p.slug);
    for (const slug of assign) {
      if (!slug || this.playing.has(chKey(platform, slug))) continue;
      this.playing.set(chKey(platform, slug), { platform, slug, startedAt: t, lastTick: t, watchedMs: 0, sinceGainMs: 0 });
      this.host.openPlayer(platform, slug, { mode: cfg.mode, quality160p: cfg.quality160p });
    }
    this.slotView[platform] = choices.map((c, i) => ({ choice: c, slug: assign[i], standIn: typeof c === 'object' && !!assign[i] && assign[i] !== c.channel }));
  }

  /** SwapGuard: o usuário tirou o canal (pulou ou removeu); não volta sozinho por 30 min. */
  skipChannel(platform: LivePlatform, slug: string): void {
    this.skipped.set(chKey(platform, slug), this.now() + SWAP_GUARD_MS);
    this.stopOne(platform, slug);
  }

  /** Escolha explícita do canal (adicionado de novo, por exemplo): libera o SwapGuard. */
  unskipChannel(platform: LivePlatform, slug: string): void { this.skipped.delete(chKey(platform, slug)); }

  /**
   * Ordem de escolha quando há mais lives do que vagas: os seus canais primeiro (na sua ordem), depois os
   * oficiais do que mais paga por hora (medido nos últimos 14 dias) ao que menos paga. Canal sem 1 h de
   * amostra entra com a mediana dos medidos, para também ser medido. Empate mantém a ordem da lista.
   */
  private byPayout(platform: LivePlatform, list: LiveChannel[]): string[] {
    const t = this.now();
    let rank = this.rankCache[platform];
    if (!rank || t - rank.at >= RANK_CACHE_MS) {
      rank = { at: t, ...channelScores(this.channelHistory, platform, RANK_DAYS, t) };
      this.rankCache[platform] = rank;
    }
    const r = rank;
    const score = (slug: string) => r.scores.get(slug) ?? r.fallback ?? 0;
    const custom = list.filter((c) => c.source === 'custom');
    const official = list.filter((c) => c.source !== 'custom').map((c, i) => ({ c, i, s: score(c.slug) }))
      .sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.c);
    return [...custom, ...official].map((c) => c.slug);
  }

  private stopOne(platform: LivePlatform, slug: string): void {
    if (!this.playing.delete(chKey(platform, slug))) return;
    this.host.closePlayer(platform, slug);
  }

  /** Fecha os players da plataforma (ex.: mudou modo/160p, ou saiu da conta); o reconcile reabre. */
  stopPlatform(platform: LivePlatform): void {
    for (const p of [...this.playing.values()]) if (p.platform === platform) this.stopOne(platform, p.slug);
  }

  stopAll(): void { for (const p of [...this.playing.values()]) this.stopOne(p.platform, p.slug); }

  /** Player sumiu (travou ou a página caiu): esquece a sessão sem chamar closePlayer de novo. */
  playerGone(platform: LivePlatform, slug: string): void { this.playing.delete(chKey(platform, slug)); }

  /** Ao vivo pela última leitura da plataforma (null = sem leitura). */
  liveStatus(platform: LivePlatform, slug: string): boolean | null { return this.info.get(chKey(platform, slug))?.live ?? null; }

  isPlaying(platform: LivePlatform, slug: string): boolean { return this.playing.has(chKey(platform, slug)); }
  playingCount(platform: LivePlatform): number { let n = 0; for (const p of this.playing.values()) if (p.platform === platform) n++; return n; }

  /**
   * Slugs a consultar: seguidos + fixados nas vagas + os que estão tocando. Na Kick (uma chamada por canal),
   * oficial que o jogo diz offline (`aoVivo === false`) e que já teve saldo lido nos últimos 10 min fica de
   * fora: a releitura a cada 10 min cobre o atraso do jogo.
   */
  slugsToPoll(platform: LivePlatform, cfg: LivePlatformConfig): string[] {
    const t = this.now();
    const set = new Set(this.followed(platform, cfg).filter((c) => !this.canSkipPoll(platform, c, t)).map((c) => c.slug));
    for (const op of this.operations) {
      if (op.platform === platform && (op.state === 'pending' || op.state === 'unknown') && t - op.at <= REFUND_WINDOW_MS) set.add(op.slug);
    }
    for (const c of slotChoices(cfg)) if (typeof c === 'object') set.add(c.channel);
    for (const p of this.playing.values()) if (p.platform === platform) set.add(p.slug);
    return [...set];
  }

  private canSkipPoll(platform: LivePlatform, c: LiveChannel, t: number): boolean {
    if (platform !== 'kick' || c.source === 'custom') return false;
    const k = chKey(platform, c.slug);
    const g = this.gameLive.get(k);
    if (!g || g.live !== false || t - g.at > GAME_LIVE_FRESH_MS) return false;
    if (this.info.get(k)?.live === true) return false;
    const at = this.polledAt.get(k);
    return at !== undefined && t - at < OFFLINE_SKIP_MS;
  }

  private bucket(platform: LivePlatform, t: number): DailyLivesStat {
    const date = dayKey(t);
    let b = this.history.find((h) => h.date === date && h.platform === platform);
    if (!b) {
      this.history = trimHistory([...this.history, { date, platform, watchedMs: 0, points: 0, chests: 0 }], t);
      b = this.history.find((h) => h.date === date && h.platform === platform)!;
    }
    return b;
  }

  private chBucket(platform: LivePlatform, slug: string, t: number): DailyChannelStat {
    const date = dayKey(t);
    let b = this.channelHistory.find((h) => h.date === date && h.platform === platform && h.slug === slug);
    if (!b) {
      this.channelHistory = trimChannelHistory([...this.channelHistory, { date, platform, slug, watchedMs: 0, points: 0, chests: 0 }], t);
      b = this.channelHistory.find((h) => h.date === date && h.platform === platform && h.slug === slug)!;
    }
    return b;
  }

  pauseForIntegrity(platform: LivePlatform): void {
    this.redeemPaused[platform] = OFFICIAL_ACTION;
    this.onRedeemPauseChange?.(this.redeemPaused);
    this.note(platform, 'integrity', OFFICIAL_ACTION);
  }

  invalidateOffer(platform: LivePlatform, slug: string, id: string): boolean {
    const channel = chKey(platform, slug);
    const key = JSON.stringify([channel, id]);
    const count = (this.mismatches.get(key) ?? 0) + 1;
    this.mismatches.set(key, count);
    const info = this.info.get(channel);
    if (info) info.rewards = info.rewards.filter(r => r.id !== id);
    if (count === 1) this.refreshOffers[platform].add(slug);
    return count === 1;
  }

  takeRewardRefreshes(platform: LivePlatform): string[] {
    const slugs = [...this.refreshOffers[platform]];
    this.refreshOffers[platform].clear();
    return slugs;
  }

  /** Aplica uma leitura da plataforma. Alta de saldo entre duas leituras vira "pontos ganhos" do dia. */
  applyPoll(platform: LivePlatform, poll: PlatformPoll): void {
    const t = this.now();
    this.lastPollAt[platform] = t;
    this.pollError[platform] = poll.error ?? null;
    let gained = false;
    for (const c of poll.channels) {
      const k = chKey(platform, c.slug);
      const prev = this.info.get(k);
      const balance = typeof c.balance === 'number' && Number.isFinite(c.balance) ? c.balance : (c.balance === null ? null : prev?.balance ?? null);
      const playing = this.playing.get(k);
      const lastPoll = this.polledAt.get(k);
      const watch = this.watchRefund(platform, c.slug, balance, t, poll.username);
      if (prev && prev.balance !== null && balance !== null && balance > prev.balance) {
        const delta = balance - prev.balance;
        const wasPlaying = !!playing || t - (this.lastPlayedAt.get(k) ?? -Infinity) < PLAY_GRACE_MS;
        const chests = this.chestsSincePoll.get(k) ?? 0;
        // A delayed balance may still include the spent points. Only count the
        // excess above the pre-spend balance on a suspected return.
        const returned = watch?.state === 'refunded' || watch?.state === 'credited';
        const excluded = watch && returned ? Math.min(delta, Math.max(0, watch.after! + watch.cost - prev.balance)) : 0;
        const split = splitGain(delta - excluded, lastPoll === undefined ? 60_000 : t - lastPoll, chests, wasPlaying);
        if (watch && split.bonus > 0) {
          this.note(platform, `uncertain:${watch.at}`, `Alta inconclusiva de ${split.bonus} pontos em ${c.slug} após resgate. Fora dos ganhos.`);
          split.bonus = 0;
        }
        const d = split.passive + split.chest + split.bonus;
        this.bucket(platform, t).points += d;
        const cb = this.chBucket(platform, c.slug, t);
        cb.points += d;
        cb.passive = (cb.passive ?? 0) + split.passive;
        cb.chestPoints = (cb.chestPoints ?? 0) + split.chest;
        cb.bonus = (cb.bonus ?? 0) + split.bonus;
        this.chestsSincePoll.delete(k);
        gained ||= d > 0;
        if (playing && d > 0 && !excluded) {
          playing.sinceGainMs = 0;
          // Creditou tocando: sai da memória de "não credita".
          if (this.noCredit.delete(k)) this.onNoCreditChange?.();
        }
      }
      if (balance !== null) this.polledAt.set(k, t);
      if (playing && c.live === true && !poll.error) this.diagnose(platform, c, balance, playing);
      this.info.set(k, {
        live: c.live,
        viewers: c.viewers ?? null,
        title: c.title ?? null,
        displayName: c.displayName ?? prev?.displayName ?? null,
        avatarUrl: c.avatarUrl ?? prev?.avatarUrl ?? null,
        channelId: c.channelId ?? prev?.channelId ?? null,
        balance,
        claimAvailable: !!c.claimAvailable || !!c.claimId,
        claimId: c.claimId ?? null,
        owner: c.owner ?? prev?.owner ?? false,
        rewards: (c.rewards ?? prev?.rewards ?? []).filter(r => (this.mismatches.get(JSON.stringify([k, r.id])) ?? 0) < 2),
        error: c.error ?? null,
      });
    }
    if (gained) this.onHistoryChange?.();
  }

  /**
   * Anti-estorno: nos 30 min depois de um resgate, saldo do canal acima de `saldo logo depois + custo/2`
   * (descontado o que o player e os baús renderiam no período) sugere devolução ou leitura atrasada.
   * Pausa o resgate automático da plataforma até o usuário retomar, em vez de repetir resgates recusados.
   */
  private watchRefund(platform: LivePlatform, slug: string, balance: number | null, t: number, username?: string | null): Redemption | undefined {
    if (balance === null) return;
    const w = this.operations.findLast(op => op.platform === platform && op.slug === slug && t - op.at <= REFUND_WINDOW_MS);
    if (!w || w.after === null || (w.login && (username ?? this.game[platform]?.login)?.toLowerCase() !== w.login)) return;
    if (w.state === 'refunded') {
      const previous = this.info.get(chKey(platform, slug))?.balance;
      return typeof previous === 'number' && previous < w.after + w.cost ? w : undefined;
    }
    const k = chKey(platform, slug);
    const watched = this.playing.has(k) || t - (this.lastPlayedAt.get(k) ?? -Infinity) < PLAY_GRACE_MS;
    const allowance = (watched ? TYPICAL_POINTS_PER_HOUR[platform] * (t - w.at) / 3_600_000 : 0) + w.chests * CHEST_POINTS;
    if (balance <= w.after + w.cost / 2 + allowance) return w.state === 'credited' ? undefined : w;
    if (w.state === 'credited') {
      const previous = this.info.get(k)?.balance;
      return typeof previous === 'number' && balance - previous > w.cost / 2 ? w : undefined;
    }
    if (this.sending.has(platform)) return w;
    w.state = 'refunded';
    this.redeemPaused[platform] = `Possível devolução em ${slug}. Parece que os pontos voltaram (saldo de ${w.after} para ${balance}, custo de ${w.cost}). O saldo pode estar atrasado. Resgate pausado até você conferir o vínculo e retomar.`;
    this.onRedeemPauseChange?.(this.redeemPaused);
    this.saveOperations();
    this.note(platform, `refund:${w.at}`, this.redeemPaused[platform]!);
    return w;
  }

  /** Retoma o resgate automático pausado por estorno. */
  resumeRedeem(platform: LivePlatform): void {
    const resumed = { ...this.redeemPaused, [platform]: null };
    this.onRedeemPauseChange?.(resumed);
    this.redeemPaused = resumed;
    this.creditWarning[platform] = null;
  }

  /** Diagnóstico de um canal tocando: saldo que não vem ou que não sobe. */
  private diagnose(platform: LivePlatform, c: ChannelPoll, balance: number | null, p: Playing): void {
    const name = platform === 'twitch' ? 'Twitch' : 'Kick';
    if (balance === null) {
      this.note(platform, `nobalance:${c.slug}`, platform === 'twitch'
        ? `Twitch: a leitura de ${c.slug} veio sem saldo de pontos (communityPoints vazio). Ou a sessão do PokeAuto na Twitch não tem auth-token válido, ou o canal não tem pontos de canal ligados. Sem saldo não há como medir ganho.`
        : `Kick: a leitura de ${c.slug} veio sem saldo de pontos (/points não respondeu 200). Sem saldo não há como medir ganho.`);
      return;
    }
    if (p.sinceGainMs >= NO_CREDIT_SWAP_MS[platform]) this.markNoCredit(platform, c.slug, balance, p);
    else if (p.sinceGainMs >= NO_GAIN_NOTE_MS) {
      const min = Math.round(p.sinceGainMs / 60_000);
      this.note(platform, `nogain:${c.slug}`, `${name}: ${min} min assistindo ${c.slug} ao vivo e o saldo parado em ${balance}. A ${name} não está creditando este player.`);
    }
  }

  /** Saldo gasto num resgate: abaixa sem contar como ganho. */
  spend(platform: LivePlatform, slug: string, cost: number): void {
    const i = this.info.get(chKey(platform, slug));
    if (i && i.balance !== null) i.balance = Math.max(0, i.balance - cost);
  }

  /** Baú realmente resgatado (o botão existia e foi clicado). Os pontos dele entram pela alta de saldo. */
  recordChest(platform: LivePlatform, slug: string): void {
    const t = this.now();
    this.bucket(platform, t).chests += 1;
    this.chBucket(platform, slug, t).chests += 1;
    this.chestsSincePoll.set(chKey(platform, slug), (this.chestsSincePoll.get(chKey(platform, slug)) ?? 0) + 1);
    const w = this.operations.findLast(op => op.platform === platform && op.slug === slug && (op.state === 'pending' || op.state === 'unknown'));
    if (w && t - w.at <= REFUND_WINDOW_MS) { w.chests++; this.saveOperations(); }
    const i = this.info.get(chKey(platform, slug));
    if (i) { i.claimAvailable = false; i.claimId = null; }
    this.onHistoryChange?.();
  }

  /** Canais com baú disponível, tocando agora, sem tentativa nos últimos 90 s. Marca a tentativa. */
  takeChests(platform: LivePlatform, cfg: LivePlatformConfig): ChestTarget[] {
    if (!cfg.autoClaimBonus || platform !== 'twitch') return [];
    const t = this.now();
    const out: ChestTarget[] = [];
    for (const p of this.playing.values()) {
      if (p.platform !== platform) continue;
      const k = chKey(platform, p.slug);
      const i = this.info.get(k);
      if (!i?.claimAvailable) continue;
      if (t - (this.chestTry.get(k) ?? 0) < CHEST_RETRY_MS) continue;
      this.chestTry.set(k, t);
      out.push({ slug: p.slug, channelId: i.channelId, claimId: i.claimId });
    }
    return out;
  }

  /**
   * Resgate automático do bônus do PokeIdle (opção "Automático · XP/Captura/Shiny"), com a regra do jogo:
   * - o bônus só é creditado na conta do jogo com a plataforma vinculada (`vinculado ?? !!login`) e, para valer,
   *   a conta que resgata (Twitch/Kick conectada aqui) precisa ser essa mesma;
   * - cada resgate vale `minutos` de bônus e o jogo mostra o fim em `bonus[tipo]`; só resgata quando o bônus
   *   daquele tipo não está ativo (`bonus[tipo] <= agora`), para não gastar pontos à toa;
   * - o resgate é a recompensa de pontos de canal num canal oficial (`oficiais[].ativo` = streamer com pontos ligados),
   *   no mesmo custo de `recompensas[].custo`; o saldo usado é o daquele canal.
   * Sem estado do jogo não resgata às cegas: devolve o motivo.
   * Prefere canal offline (não aparece no chat da live); se nenhum offline tiver saldo, usa um ao vivo.
   */
  nextRedeem(platform: LivePlatform, cfg: LivePlatformConfig, username?: string | null): RedeemPlan {
    const plan = this.planRedeem(platform, cfg, username);
    this.redeemStatus[platform] = plan.action === 'skip' ? plan.reason : null;
    return plan;
  }

  checkRedeem(platform: LivePlatform, username?: string | null):
    | { action: 'skip'; reason: string }
    | { action: 'allow'; game: GameLiveState; name: string } {
    if (this.journalError) return { action: 'skip', reason: 'Falha no histórico de resgates. Verifique o disco antes de reiniciar.' };
    const pending = this.operations.find(op => op.platform === platform && op.state === 'pending');
    if (pending) return { action: 'skip', reason: `Resgate pendente em ${pending.slug}. Aguarde a confirmação no jogo.` };
    if (this.redeemPaused[platform]) return { action: 'skip', reason: this.redeemPaused[platform] };
    const game = this.game[platform];
    const name = platform === 'twitch' ? 'Twitch' : 'Kick';
    if (!game) return { action: 'skip', reason: `Sem estado do jogo (nenhuma conta em Modo Leve): não dá para saber se o bônus já está ativo, então não resgato às cegas.` };
    if (!game.linked) {
      const owner = this.rewardAccount[platform];
      return {
        action: 'skip',
        reason: owner
          ? `Os prêmios da ${name} vão para ${owner}, e ela não está aberta em Modo Leve: sem o estado dela não dá para ver o bônus, então não resgato.`
          : `Nenhuma conta do jogo aberta tem a ${name} vinculada: o resgate não seria creditado no PokeIdle. Só uma conta pode ter o vínculo, e é ela que recebe os prêmios.`,
      };
    }
    if (game.login && username && game.login.toLowerCase() !== username.toLowerCase()) {
      return { action: 'skip', reason: `A ${name} vinculada no jogo é ${game.login}, mas a conectada aqui é ${username}: o resgate cairia na conta errada.` };
    }
    return { action: 'allow', game, name };
  }

  private planRedeem(platform: LivePlatform, cfg: LivePlatformConfig, username?: string | null): RedeemPlan {
    let type = cfg.redeemReward;
    if (!type) return { action: 'skip', reason: null };
    const check = this.checkRedeem(platform, username);
    if (check.action === 'skip') return check;
    const { game, name } = check;
    let why: string | undefined;
    let reason: string | undefined;
    if (type === REDEEM_AUTO) {
      const d = this.decide(platform, game, username);
      if (!d) return { action: 'skip', reason: `Ainda sem saldo lido nos canais oficiais da ${name}.` };
      this.brain[platform] = { ...d, at: this.now() };
      if (d.action === 'save') {
        this.note(platform, `brain:${d.type}:${d.why.replace(/[\d.,:]+/g, '#')}`, `Bônus automático: ${d.why}`);
        return { action: 'skip', reason: d.why };
      }
      type = d.type;
      why = d.why;
      reason = d.reason;
    }
    const fallbackCost = DEFAULT_BONUS_COST[platform][type];
    const want = game.rewards.find((r) => r.type === type) ?? this.rewards[platform].find((r) => r.type === type)
      ?? (fallbackCost ? { type, title: BONUS_LABEL[type] ?? type, cost: fallbackCost } : undefined);
    if (!want) return { action: 'skip', reason: `O jogo não oferece o bônus "${BONUS_LABEL[type] ?? type}" na ${name} agora.` };
    const t = this.now();
    const until = game.bonus[type] ?? 0;
    if (until > t) {
      const d = new Date(until);
      return { action: 'skip', reason: `${want.title} ativo até ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}; resgato quando acabar.` };
    }
    type Cand = { slug: string; channelId: string | null; reward: ChannelReward & { hours: number }; live: boolean | null };
    const cands: Cand[] = [];
    let anyRead = false; let anyReward = false; let best = 0; let cheapest = Infinity;
    const own = (username ?? '').toLowerCase();
    for (const c of this.official[platform]) {
      if (own && c.slug === own) continue; // resgatar no próprio canal não conta (twitchRecusa/kickRecusa 'proprioCanal')
      const i = this.info.get(chKey(platform, c.slug));
      if (!i || i.balance === null || i.owner) continue;
      anyRead = true;
      // Maior pacote aberto (1h, 3h, 5h, 10h…) que o saldo deste canal paga.
      const reward = matchChannelReward(i.rewards, want, i.balance);
      if (!reward) continue;
      anyReward = true;
      best = Math.max(best, i.balance);
      cheapest = Math.min(cheapest, reward.cost);
      if (i.balance < reward.cost) continue;
      cands.push({ slug: c.slug, channelId: i.channelId, reward, live: i.live });
    }
    if (!anyRead) return { action: 'skip', reason: `Ainda sem saldo lido nos canais oficiais da ${name}.` };
    if (!anyReward) return { action: 'skip', reason: `Nenhum canal oficial lido tem a recompensa "${want.title}" (${want.cost} pontos) disponível agora.` };
    if (!cands.length) return { action: 'skip', reason: `Saldo insuficiente: o maior saldo num canal com "${want.title}" é ${best} de ${Number.isFinite(cheapest) ? cheapest : want.cost} pontos.` };
    // Pacote maior primeiro; no mesmo tamanho, canal offline (não aparece no chat da live).
    cands.sort((a, b) => b.reward.hours - a.reward.hours || Number(a.live === true) - Number(b.live === true));
    for (const c of cands) {
      const k = chKey(platform, c.slug);
      if (t - (this.redeemTry.get(k) ?? 0) < REDEEM_RETRY_MS) continue;
      this.redeemTry.set(k, t);
      return { action: 'redeem', slug: c.slug, channelId: c.channelId, reward: c.reward, type, minutes: game.minutes * c.reward.hours, ...(why ? { why, reason } : {}) };
    }
    return { action: 'skip', reason: 'Resgate tentado há menos de 10 min; aguardando para tentar de novo.' };
  }

  /** Bônus oferecidos com o saldo e o ritmo de pontos de cada um, para o cérebro decidir. null = nenhum saldo lido. */
  /** Bônus que o jogo oferece na plataforma (estado do jogo, último visto e custos da wiki). */
  private offers(platform: LivePlatform): PokeIdleReward[] {
    const offers = new Map<string, PokeIdleReward>();
    for (const r of [...(this.game[platform]?.rewards ?? []), ...this.rewards[platform]]) if (!offers.has(r.type)) offers.set(r.type, r);
    for (const [type, cost] of Object.entries(DEFAULT_BONUS_COST[platform])) if (!offers.has(type)) offers.set(type, { type, title: BONUS_LABEL[type] ?? type, cost });
    return [...offers.values()];
  }

  /** Pacotes do bônus do PokeIdle que o saldo do canal paga agora (para o resgate manual). */
  private redeemables(platform: LivePlatform, i: Info | undefined): NonNullable<LiveChannelStatus['redeemables']> {
    if (!i || i.balance === null || i.owner) return [];
    const out: NonNullable<LiveChannelStatus['redeemables']> = [];
    for (const want of this.offers(platform)) {
      for (const r of matchChannelRewards(i.rewards, want)) {
        if (r.cost > i.balance || out.some((x) => x.rewardId === r.id)) continue;
        out.push({ rewardId: r.id, type: want.type, title: r.title, hours: r.hours, cost: r.cost });
      }
    }
    return out.sort((a, b) => b.hours - a.hours || a.cost - b.cost);
  }

  /** Quanto falta para cada bônus neste canal (ausente sem saldo lido ou no próprio canal). */
  private progressOf(platform: LivePlatform, i: Info | undefined, official: boolean): { bonusProgress?: BonusProgress[] } {
    if (!i || i.balance === null || i.owner) return {};
    return { bonusProgress: bonusProgress(this.offers(platform), i.rewards, i.balance, official, this.now()) };
  }

  /** Resgate manual de 1 clique: só pacotes do bônus do PokeIdle que o saldo paga, fora do próprio canal. */
  manualRedeem(platform: LivePlatform, slug: string, rewardId: string, username?: string | null):
    | { ok: true; channelId: string | null; reward: ChannelReward; type: string; minutes: number }
    | { ok: false; error: string } {
    const i = this.info.get(chKey(platform, slug));
    if (!i || i.balance === null) return { ok: false, error: 'Saldo deste canal ainda não foi lido.' };
    const check = this.checkRedeem(platform, username);
    if (check.action === 'skip') return { ok: false, error: check.reason };
    if (i.owner || slug.toLowerCase() === username?.toLowerCase()) return { ok: false, error: 'Esse canal é seu: resgatar no próprio canal não conta no PokeIdle.' };
    const pick = this.redeemables(platform, i).find((r) => r.rewardId === rewardId);
    const reward = pick && i.rewards.find((r) => r.id === rewardId);
    if (!pick || !reward) return { ok: false, error: 'Essa recompensa não é um bônus do PokeIdle disponível com o saldo atual.' };
    return { ok: true, channelId: i.channelId, reward: { ...reward, hours: pick.hours }, type: pick.type, minutes: (this.game[platform]?.minutes ?? 60) * pick.hours };
  }

  private decide(platform: LivePlatform, game: GameLiveState, username?: string | null): RedeemDecision | null {
    const t = this.now();
    const offers = this.offers(platform);
    const own = (username ?? '').toLowerCase();
    let rank = this.rankCache[platform];
    if (!rank || t - rank.at >= RANK_CACHE_MS) { rank = { at: t, ...channelScores(this.channelHistory, platform, RANK_DAYS, t) }; this.rankCache[platform] = rank; }
    const r = rank;
    let anyRead = false;
    const options: RedeemOption[] = offers.map((want) => {
      let balance: number | null = null;
      let gain: number | null = null;
      for (const c of this.official[platform]) {
        if (own && c.slug === own) continue;
        const i = this.info.get(chKey(platform, c.slug));
        if (!i || i.balance === null || i.owner) continue;
        anyRead = true;
        if (!matchChannelReward(i.rewards, want)) continue;
        if (balance === null || i.balance > balance) { balance = i.balance; gain = r.scores.get(c.slug) ?? r.fallback ?? null; }
      }
      // Sem histórico medido: o ritmo típico da plataforma (assistindo), marcado como estimado no porquê.
      const estimated = gain === null;
      return {
        type: want.type, title: want.title, cost: want.cost, balance, gainPerHour: gain ?? TYPICAL_POINTS_PER_HOUR[platform],
        ...(estimated ? { gainEstimated: true } : {}), activeUntil: game.bonus[want.type] ?? 0,
      };
    });
    if (!anyRead) return null;
    return decideRedeem({ now: t, options, goal: game.goal ?? null, event: game.event ?? null });
  }

  /** Reserve synchronously, including the pre-request baseline, before any network I/O. */
  beginRedeem(platform: LivePlatform, slug: string, title: string, cost: number, type: string, rewardId: string): Redemption | null {
    if (this.checkRedeem(platform).action === 'skip') return null;
    const balance = this.info.get(chKey(platform, slug))?.balance;
    const at = this.now();
    const op: Redemption = {
      platform, slug, title, cost, type, rewardId, at, state: 'pending', chests: 0,
      login: this.game[platform]?.login?.toLowerCase() ?? null,
      prevUntil: this.game[platform]?.bonus[type] ?? 0,
      after: typeof balance === 'number' ? Math.max(0, balance - cost) : null,
    };
    this.operations = this.operations.filter(r => r.state === 'pending' || at - r.at <= REFUND_WINDOW_MS || this.lastRedeem[r.platform]?.at === r.at);
    this.operations.push(op);
    this.saveOperations();
    if (this.journalError) { this.operations.pop(); return null; }
    this.sending.add(platform);
    this.showOperation(op);
    return op;
  }

  finishRedeem(op: Redemption, accepted: boolean): void {
    this.sending.delete(op.platform);
    if (!accepted) {
      this.operations = this.operations.filter(r => r !== op);
      const prev = this.operations.findLast(r => r.platform === op.platform);
      if (prev) this.showOperation(prev);
      else this.lastRedeem[op.platform] = null;
      this.saveOperations();
      return;
    }
    const info = this.info.get(chKey(op.platform, op.slug));
    if (info && op.after !== null) info.balance = op.after;
  }

  recordRedeem(platform: LivePlatform, slug: string, title: string, cost: number, type = 'xp'): void {
    const op = this.beginRedeem(platform, slug, title, cost, type, title);
    if (op) this.finishRedeem(op, true);
  }

  /** Conta tempo só enquanto o player está aberto e o canal está ao vivo. */
  tick(): void {
    const t = this.now();
    let changed = false;
    for (const p of this.playing.values()) {
      const dt = Math.min(Math.max(0, t - p.lastTick), MAX_TICK_MS);
      p.lastTick = t;
      if (dt <= 0 || this.info.get(chKey(p.platform, p.slug))?.live !== true) continue;
      p.watchedMs += dt;
      p.sinceGainMs += dt;
      this.lastPlayedAt.set(chKey(p.platform, p.slug), t);
      this.totalsByPlatform[p.platform] += dt;
      this.bucket(p.platform, t).watchedMs += dt;
      this.chBucket(p.platform, p.slug, t).watchedMs += dt;
      changed = true;
    }
    if (changed) this.onHistoryChange?.();
  }

  private platformView(platform: LivePlatform, cfg: LivePlatformConfig): LivesPlatformView {
    const date = dayKey(this.now());
    const channels: LiveChannelStatus[] = this.followed(platform, cfg).map((c) => {
      const i = this.info.get(chKey(platform, c.slug));
      const h = this.channelHistory.find((x) => x.date === date && x.platform === platform && x.slug === c.slug);
      return {
        platform, slug: c.slug, name: i?.displayName || c.name, source: c.source ?? 'custom', ...(c.origin ? { origin: c.origin } : {}),
        live: i?.live ?? null, viewers: i?.viewers ?? null, title: i?.title ?? null, balance: i?.balance ?? null,
        pointsToday: h?.points ?? 0, chestsToday: h?.chests ?? 0, watchedMsToday: h?.watchedMs ?? 0,
        watching: this.playing.has(chKey(platform, c.slug)), error: i?.error ?? null,
        redeemables: this.redeemables(platform, i),
        ...(i?.avatarUrl ? { avatarUrl: i.avatarUrl } : {}),
        ...this.progressOf(platform, i, c.source === 'official'),
        skippedUntil: (this.skipped.get(chKey(platform, c.slug)) ?? 0) > this.now() ? this.skipped.get(chKey(platform, c.slug))! : null,
        noCreditUntil: this.noCreditUntil(platform, c.slug),
      };
    });
    return {
      channels,
      officialCount: this.official[platform].length,
      followingOfficial: cfg.followOfficial,
      rewards: this.rewards[platform].map((r) => ({ ...r })),
      lastPollAt: this.lastPollAt[platform],
      pollError: this.pollError[platform],
      lastRedeem: this.lastRedeem[platform],
      redemptions: this.operations.filter(op => op.platform === platform).slice(-8).reverse()
        .map(({ at, slug, title, cost, state }) => ({ at, slug, title, cost, state })),
      officialOrigin: this.officialOrigin[platform],
      officialSavedAt: this.officialSavedAt[platform],
      redeemStatus: cfg.redeemReward ? this.creditWarning[platform] ?? this.redeemStatus[platform] : null,
      redeemBrain: cfg.redeemReward === REDEEM_AUTO && this.brain[platform] ? {
        at: this.brain[platform]!.at, action: this.brain[platform]!.action, type: this.brain[platform]!.type, text: this.brain[platform]!.why,
        scores: this.brain[platform]!.scores.map((x) => ({ type: x.type, title: x.title, cost: x.cost, perPoint: Math.round(x.perPoint * 100) / 100, note: x.note, active: x.active, affordable: x.affordable })),
      } : null,
      bonusUntil: this.game[platform]?.linked ? { ...this.game[platform]!.bonus } : null,
      rewardAccount: this.rewardAccount[platform],
      notes: this.notes[platform].map((n) => ({ ...n })),
      verificationRequired: this.redeemPaused[platform] === OFFICIAL_ACTION,
      redeemPausedReason: this.redeemPaused[platform],
      slots: this.slotView[platform].map((s) => ({ ...s })),
    };
  }

  view(cfgs: Record<LivePlatform, LivePlatformConfig>): Omit<LivesView, 'auth'> {
    const date = dayKey(this.now());
    const today = {} as LivesView['today'];
    for (const platform of PLATFORMS) {
      const h = this.history.find((x) => x.date === date && x.platform === platform);
      today[platform] = { watchedMs: h?.watchedMs ?? 0, points: h?.points ?? 0, chests: h?.chests ?? 0, activeSessions: this.playingCount(platform) };
    }
    const watchedMsByAccount: Record<string, number> = {};
    for (const p of PLATFORMS) if (this.totalsByPlatform[p]) watchedMsByAccount[p] = this.totalsByPlatform[p];
    return {
      platforms: { twitch: this.platformView('twitch', cfgs.twitch), kick: this.platformView('kick', cfgs.kick) },
      channelHistory: this.getChannelHistory(),
      channels: this.allChannels(),
      // `accountId` = plataforma: quem assiste é a conta da Twitch/Kick conectada, não uma conta do jogo.
      sessions: [...this.playing.values()].map((p) => ({ id: chKey(p.platform, p.slug), accountId: p.platform, platform: p.platform, slug: p.slug, startedAt: p.startedAt, watchedMs: p.watchedMs })),
      watchedMsByAccount,
      watchedMsByPlatform: { ...this.totalsByPlatform },
      today,
      history: this.getHistory(),
      lastSyncAt: this.lastSyncAt,
    };
  }
}
