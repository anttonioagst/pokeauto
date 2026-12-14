// Lado Electron do farming de lives: login nas páginas oficiais, leituras na Twitch/Kick, players
// ocultos, baú e resgate de bônus. A lógica de decisão e as contas ficam em farmer.ts (puro).
//
// Login (técnica confirmada no app de referência, reimplementada aqui):
// - cada plataforma tem a própria partição persistente; o app só lê se o cookie de sessão existe;
// - para Twitch/Kick vai o UA do Chrome sem "Electron/x"; para as páginas do Google vai o UA verdadeiro
//   do Electron (quando o app finge ser Chrome, o Google recusa com "este navegador ou app pode não ser seguro");
// - pop-ups de login social (Google, Apple, Discord) abrem na mesma partição, com as mesmas regras;
// - alternativa: reaproveitar o login do Google que já existe numa conta do jogo deste app (cópia entre
//   partições do próprio PokeAuto; o perfil do Chrome do usuário nunca é lido).
import { integrityDenied, OFFICIAL_ACTION, RedemptionDenied } from './rejection';
import path from 'node:path';
import { eventPayload, redemptionJournal } from './redemptions';
import crypto from 'node:crypto';
import { BrowserWindow, app, session, shell } from 'electron';
import type {
  AppConfig, LiveChannel, LivePlatform, LivePlatformConfig, LivesAuthState, LivesView, PlatformAuth,
} from '../../shared/types';
import type { EstadoState } from '../pokeidle/protocol';
import {
  AUTH_COOKIE, AUTH_ORIGIN, AUTH_PARTITION, LOGIN_TITLE, LOGIN_URL, cleanUserAgent, emptyAuth, hasGoogleSession, isAllowedLoginUrl,
  isGoogleCookieDomain, isGoogleUrl, readAuth, userAgentFor,
} from './auth';
import {
  BONUS_LABEL, CREDITED_LIVES, type ChannelPoll, type ChannelReward, type ChestTarget, LiveFarmer, PLATFORMS, type PlatformPoll, type PlayerOpts, type StallState,
  httpsUrl, lowestVariantPlaylist, parseChannelInput, playerUrl, stallCheck,
} from './farmer';
import { mirrorLives, normalizePlatformConfig, type Store } from '../store';
import { firstOf, withTimeout as withTimeoutMs } from './timeout';
import { type LeanProfile, PLAYER_TRIM_MS, effectiveMaxConcurrent, shouldBlockLiveRequest } from './lean';
import type { RedeemGoal } from './redeem-brain';

const POLL_MS = 60_000;
const TIMEOUT_MS = 20_000;
const MAX_CUSTOM_CHANNELS = 50;
const TWITCH_GQL = 'https://gql.twitch.tv/gql';
/** Client-Id público do site da Twitch (o mesmo que o navegador usa em twitch.tv). */
const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

const withTimeout = <T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> => withTimeoutMs(p, ms);

// ---------------------------------------------------------------- user agent / sessão

let originalUa = '';
const preparedSessions = new WeakSet<Electron.Session>();
const guardedContents = new WeakSet<Electron.WebContents>();
/** Janelas de live com corte de requests (id do webContents → plataforma e perfil). Leitura e login ficam fora. */
const leanContents = new Map<number, { platform: LivePlatform; profile: LeanProfile }>();

/** UA original do Electron (para quem monta a própria janela de login). */
export function originalUserAgent(): string { return baseUa(); }

function baseUa(): string {
  if (!originalUa) originalUa = app.userAgentFallback;
  return originalUa;
}

/** UA por destino em toda requisição da partição + nenhuma permissão nem download. */
function prepareSession(ses: Electron.Session): Electron.Session {
  if (preparedSessions.has(ses)) return ses;
  preparedSessions.add(ses);
  const ua = baseUa();
  ses.setUserAgent(cleanUserAgent(ua));
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  // Leveza: só nas janelas de live marcadas (players e baú). Regras e por que não mexem nos pontos: lean.ts.
  ses.webRequest.onBeforeRequest((details, cb) => {
    const lean = details.webContentsId === undefined ? undefined : leanContents.get(details.webContentsId);
    cb({ cancel: !!lean && shouldBlockLiveRequest(lean.platform, lean.profile, details.url, details.resourceType) });
  });
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = details.requestHeaders;
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'user-agent') ?? 'User-Agent';
    headers[key] = userAgentFor(details.url, ua);
    cb({ requestHeaders: headers });
  });
  return ses;
}

/**
 * `navigator.userAgent` também precisa bater: ao entrar numa página do Google a navegação é refeita com
 * o UA verdadeiro; ao sair dela, volta o UA limpo.
 */
export function guardUserAgent(wc: Electron.WebContents): void {
  if (guardedContents.has(wc)) return;
  guardedContents.add(wc);
  const ua = baseUa();
  const clean = cleanUserAgent(ua);
  const needsReal = (url: string) => isGoogleUrl(url) && !wc.isDestroyed() && wc.getUserAgent() !== ua;
  const reload = (url: string) => setImmediate(() => { if (!wc.isDestroyed()) { wc.setUserAgent(ua); void wc.loadURL(url).catch(() => undefined); } });
  wc.on('will-navigate', (e) => { if (needsReal(e.url)) { e.preventDefault(); reload(e.url); } });
  wc.on('will-redirect', (e) => { if (e.isMainFrame && needsReal(e.url)) { e.preventDefault(); reload(e.url); } });
  wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument && needsReal(e.url)) reload(e.url); });
  const restore = () => {
    if (wc.isDestroyed() || isGoogleUrl(wc.getURL()) || wc.getUserAgent() === clean) return;
    if (wc.isLoading()) wc.once('did-stop-loading', restore); else wc.setUserAgent(clean);
  };
  wc.on('did-navigate', (_e, url) => { if (!isGoogleUrl(url)) restore(); });
  const first = wc.getURL();
  if (first && needsReal(first)) reload(first);
}

/** Copia os cookies do Google entre duas partições do próprio app. Nunca toca no perfil do Chrome. */
async function copyGoogleSession(from: Electron.Session, to: Electron.Session): Promise<number> {
  const src = (await from.cookies.get({})).filter((c) => isGoogleCookieDomain(c.domain));
  if (!hasGoogleSession(src)) throw new Error('Essa conta não está mais logada no Google.');
  for (const c of (await to.cookies.get({})).filter((x) => isGoogleCookieDomain(x.domain))) {
    const host = (c.domain ?? '').replace(/^\./, '');
    await to.cookies.remove(`${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`, c.name).catch(() => undefined);
  }
  let n = 0;
  for (const c of src) {
    const host = (c.domain ?? '').replace(/^\./, '');
    try {
      await to.cookies.set({
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`,
        name: c.name, value: c.value,
        ...(c.hostOnly || c.name.startsWith('__Host-') ? {} : { domain: c.domain }),
        path: c.path ?? '/', secure: c.secure, httpOnly: c.httpOnly,
        ...(c.session || !c.expirationDate ? {} : { expirationDate: c.expirationDate }),
        ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      });
      n++;
    } catch { /* cookie recusado: segue com os outros */ }
  }
  await to.cookies.flushStore().catch(() => undefined);
  return n;
}

/**
 * Janela que renderiza de verdade (vídeo toca), mas é invisível, sem foco e fora do Dock/Mission Control.
 * Leveza (o vídeo e os eventos de "assistindo" seguem iguais, ver lean.ts):
 * - `images: false` só no player: miniaturas, avatares e emotes não decodificam (o vídeo não é imagem);
 *   o baú mantém imagens porque o botão de resgate é achado pelo ícone;
 * - iframes de anúncio e analytics de terceiros barrados: cada um seria mais um processo do Chromium;
 * - `backgroundThrottling` continua false: com timers estrangulados o player da Twitch atrasa os eventos de
 *   minuto assistido e o heartbeat, e a contagem de pontos para. Não troque.
 * - sem WebGL desligado nem disable-gpu: o vídeo decodifica no GPU; sem ele vai para a CPU (mais quente).
 */
function hiddenWindow(partition: string, title: string, width: number, height: number, lean: { platform: LivePlatform; profile: LeanProfile }): BrowserWindow {
  const mac = process.platform === 'darwin';
  const w = new BrowserWindow({
    width, height, x: 0, y: 0, show: false, title, skipTaskbar: true, focusable: false, opacity: 0, autoHideMenuBar: true,
    ...(mac ? { type: 'panel', hiddenInMissionControl: true } : { type: 'toolbar' }),
    // autoplay sem gesto: senão o Chromium barra o play e o player fica pausado (a Twitch só dá pontos com o vídeo tocando).
    webPreferences: {
      partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required', images: lean.profile !== 'player', disableDialogs: true,
    },
  });
  const id = w.webContents.id;
  leanContents.set(id, lean);
  w.webContents.once('destroyed', () => leanContents.delete(id));
  if (mac) w.excludedFromShownWindowsMenu = true;
  w.webContents.setAudioMuted(true);
  w.setIgnoreMouseEvents(true);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => { try { if (new URL(e.url).protocol !== 'https:') e.preventDefault(); } catch { e.preventDefault(); } });
  w.showInactive();
  return w;
}

/** Lives em 160p: reescreve a playlist mestre HLS deixando só a menor variante (via protocolo de depuração do próprio Chromium). */
function forceLowestQuality(wc: Electron.WebContents): void {
  const dbg = wc.debugger;
  try { dbg.attach('1.3'); } catch { return; }
  dbg.on('message', (_e, method, params: { requestId: string; responseStatusCode?: number; responseHeaders?: unknown }) => {
    if (method !== 'Fetch.requestPaused') return;
    const pass = () => dbg.sendCommand('Fetch.continueRequest', { requestId: params.requestId }).catch(() => undefined);
    if (wc.isDestroyed()) return;
    void (async () => {
      try {
        const { body, base64Encoded } = await dbg.sendCommand('Fetch.getResponseBody', { requestId: params.requestId }) as { body: string; base64Encoded: boolean };
        const text = base64Encoded ? Buffer.from(body, 'base64').toString() : body;
        const low = text.includes('#EXT-X-STREAM-INF') ? lowestVariantPlaylist(text) : null;
        if (!low) { await pass(); return; }
        await dbg.sendCommand('Fetch.fulfillRequest', {
          requestId: params.requestId, responseCode: params.responseStatusCode || 200, responseHeaders: params.responseHeaders,
          body: Buffer.from(low).toString('base64'),
        });
      } catch { await pass(); }
    })();
  });
  void dbg.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*.m3u8*', requestStage: 'Response' }] }).catch(() => undefined);
}

/**
 * visible.js enxuto, só nos players ocultos (nunca no login nem no jogo): a página sempre se vê visível e com foco,
 * e os eventos de "aba escondida" não chegam ao player. Sem isso o player pode pausar sozinho com a janela coberta.
 */
const VISIBLE_JS = `(() => { try {
  if (window.__paVisible) return; window.__paVisible = true;
  const def = (o, k, v) => { try { Object.defineProperty(o, k, { configurable: true, get: () => v }); } catch (e) {} };
  def(Document.prototype, 'visibilityState', 'visible'); def(Document.prototype, 'hidden', false);
  def(Document.prototype, 'webkitVisibilityState', 'visible'); def(Document.prototype, 'webkitHidden', false);
  Document.prototype.hasFocus = () => true;
  const stop = (e) => e.stopImmediatePropagation();
  for (const t of ['visibilitychange', 'webkitvisibilitychange']) document.addEventListener(t, stop, true);
  for (const t of ['blur', 'pagehide']) window.addEventListener(t, stop, true);
} catch (e) {} })();`;

/** Injeta o visible.js antes dos scripts da página (CDP) e, de reserva, no dom-ready. */
function keepVisible(wc: Electron.WebContents): void {
  const dbg = wc.debugger;
  try { if (!dbg.isAttached()) dbg.attach('1.3'); } catch { /* segue só com o dom-ready */ }
  if (dbg.isAttached()) {
    void dbg.sendCommand('Page.enable').catch(() => undefined);
    void dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: VISIBLE_JS }).catch(() => undefined);
  }
  wc.on('dom-ready', () => { if (!wc.isDestroyed()) void wc.executeJavaScript(VISIBLE_JS).catch(() => undefined); });
}

function gqlScript(body: string, headers: Record<string, string>): string {
  return `(async () => {
    const headers = ${JSON.stringify(headers)};
    const send = async () => { const r = await fetch(${JSON.stringify(TWITCH_GQL)}, { method: 'POST', headers, body: ${JSON.stringify(body)}, credentials: 'include' }); return { status: r.status, text: await r.text() }; };
    return send();
  })()`;
}

const PLAYER_CHECK = `(() => {
  const gate = document.querySelector('[data-a-target="content-classification-gate-overlay-start-watching-button"], [data-a-target="player-overlay-mature-accept"]');
  if (gate) gate.click();
  const v = document.querySelector('#video-player') || document.querySelector('video');
  // Mudo dentro da página também: play mudo nunca é barrado por política de autoplay (o áudio já sai mudo pelo Electron).
  if (v && v.paused && !gate) { v.muted = true; v.play().catch(() => {}); }
  return { video: v ? { paused: v.paused, height: v.videoHeight, time: v.currentTime } : null };
})()`;

const CHEST_SCRIPT = `new Promise((done) => {
  let n = 0;
  const find = () => {
    const icon = document.querySelector('.claimable-bonus__icon');
    if (icon && icon.closest('button')) return icon.closest('button');
    const box = document.querySelector('[data-test-selector="community-points-summary"]');
    return [...(box || document).querySelectorAll('button')].find((b) => /claim bonus|resgatar b[oô]nus|coletar/i.test(b.getAttribute('aria-label') || ''));
  };
  const t = setInterval(() => {
    const b = find();
    if (b) { clearInterval(t); b.click(); done(true); return; }
    if (++n > 80) { clearInterval(t); done(false); }
  }, 500);
})`;

/** ID de transação no formato que a Kick usa (26 caracteres Crockford, tipo ULID). */
function kickTransactionId(): string {
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let t = Date.now(); let time = '';
  for (let i = 0; i < 10; i++) { time = A[t % 32] + time; t = Math.floor(t / 32); }
  const r = crypto.randomBytes(16);
  let rnd = '';
  for (let i = 0; i < 16; i++) rnd += A[r[i] % 32];
  return time + rnd;
}

// ---------------------------------------------------------------- leituras na plataforma

interface FetchResult { status: number; json: unknown }
type Obj = Record<string, unknown>;
const o = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Obj : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * Página oculta da plataforma (robots.txt, leve) na partição da conta: as chamadas saem de dentro
 * do site, com os cookies e o anti-bot da própria sessão, como o navegador faria.
 */
class PlatformClient {
  private win: BrowserWindow;
  private ready: Promise<void> = Promise.resolve();
  constructor(readonly platform: LivePlatform) {
    this.win = new BrowserWindow({
      show: false, width: 400, height: 300, title: `PokeAuto ${platform}`,
      webPreferences: { partition: AUTH_PARTITION[platform], sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    });
    this.win.webContents.setAudioMuted(true);
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.load();
  }

  get pid(): number { return this.win.isDestroyed() ? 0 : this.win.webContents.getOSProcessId(); }

  private load(): void {
    this.ready = firstOf(this.win.webContents as unknown as Parameters<typeof firstOf>[0], ['did-finish-load', 'did-fail-load']).then(() => undefined);
    void this.win.loadURL(`${AUTH_ORIGIN[this.platform]}/robots.txt`).catch(() => undefined);
  }

  reload(): void { if (!this.win.isDestroyed()) this.load(); }
  destroy(): void { if (!this.win.isDestroyed()) this.win.destroy(); }

  private async cookie(name: string): Promise<string> {
    const c = await session.fromPartition(AUTH_PARTITION[this.platform]).cookies.get({ url: AUTH_ORIGIN[this.platform], name }).catch(() => []);
    try { return c[0] ? decodeURIComponent(c[0].value) : ''; } catch { return c[0]?.value ?? ''; }
  }

  /** Roda o script num player aberto da plataforma (se veio) ou na página de leitura. */
  private async run<T>(script: string, via?: Electron.WebContents): Promise<T> {
    if (via && !via.isDestroyed()) {
      return withTimeout(via.executeJavaScript(script, true) as Promise<T>);
    }
    await withTimeout(this.ready);
    if (this.win.isDestroyed()) throw new Error('sessão fechada');
    return withTimeout(this.win.webContents.executeJavaScript(script, true) as Promise<T>);
  }

  private async exec(url: string, init: { method?: string; headers: Record<string, string>; body?: string }, xsrf: boolean): Promise<FetchResult> {
    await withTimeout(this.ready);
    if (this.win.isDestroyed()) throw new Error('sessão fechada');
    const script = `(async () => {
      const headers = ${JSON.stringify(init.headers)};
      ${xsrf ? "const x = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || ''); if (x) headers['X-XSRF-TOKEN'] = x;" : ''}
      const r = await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(init.method ?? 'GET')}, headers, credentials: 'include'${init.body !== undefined ? `, body: ${JSON.stringify(init.body)}` : ''} });
      return { status: r.status, text: await r.text() };
    })()`;
    const r = await withTimeout(this.win.webContents.executeJavaScript(script, true) as Promise<{ status: number; text: string }>);
    let json: unknown = null;
    try { json = JSON.parse(r.text); } catch { /* corpo não-JSON */ }
    return { status: r.status, json };
  }

  /** GraphQL da Twitch sem repetição; `via` = player da Twitch aberto (preferido). */
  async gql(query: string, via?: Electron.WebContents): Promise<FetchResult> {
    const token = await this.cookie('auth-token');
    const device = await this.cookie('unique_id');
    const headers: Record<string, string> = { 'Client-Id': TWITCH_CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' };
    if (token) headers.Authorization = `OAuth ${token}`;
    if (device) headers['X-Device-Id'] = device;
    const r = await this.run<{ status: number; text: string }>(gqlScript(JSON.stringify({ query }), headers), via);
    let json: unknown = null;
    try { json = JSON.parse(r.text); } catch { /* corpo não-JSON */ }
    if (integrityDenied(json)) throw new RedemptionDenied(OFFICIAL_ACTION);
    return { status: r.status, json };
  }

  /** Baú da Twitch pela mutation `claimCommunityPoints` (sem abrir o chat). Lança se a Twitch recusar. */
  async claimChest(channelId: string, claimId: string, via?: Electron.WebContents): Promise<void> {
    const { json } = await this.gql(`mutation { claimCommunityPoints(input: { channelID: ${JSON.stringify(channelId)}, claimID: ${JSON.stringify(claimId)} }) { error { code } } }`, via);
    const res = o(o(o(json)?.data)?.claimCommunityPoints);
    const err = str(o(res?.error)?.code) ?? str(o((o(json)?.errors as unknown[] | undefined)?.[0])?.message);
    if (!res || err) throw new Error(err ?? 'a Twitch recusou o baú');
  }

  /** Kick: canais da própria conta (is_broadcaster), lido uma vez por canal enquanto a sessão durar. */
  private kickOwner = new Map<string, boolean>();

  async kick(pathOrUrl: string, method = 'GET', body?: unknown): Promise<FetchResult> {
    const token = await this.cookie(AUTH_COOKIE.kick);
    const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${AUTH_ORIGIN.kick}${pathOrUrl}`;
    return this.exec(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, true);
  }

  // ---- Twitch: até 10 canais por consulta GraphQL
  private async pollTwitch(slugs: string[]): Promise<PlatformPoll> {
    const fields = 'id login displayName profileImageURL(width: 70) stream{ id viewersCount title } channel{ self{ communityPoints{ balance availableClaim{ id } } } communityPointsSettings{ isEnabled customRewards{ id title prompt cost isEnabled isPaused isInStock isUserInputRequired cooldownExpiresAt } } }';
    const channels: ChannelPoll[] = [];
    let username: string | null | undefined;
    let meId: string | null = null;
    const batches = slugs.length ? Math.ceil(slugs.length / 10) : 1;
    for (let b = 0; b < batches; b++) {
      const part = slugs.slice(b * 10, b * 10 + 10);
      const q = `query{ ${b === 0 ? 'currentUser{ id login displayName }' : ''} ${part.map((s, i) => `c${i}: user(login: ${JSON.stringify(s)}){ ${fields} }`).join(' ')} }`;
      const { status, json } = await this.gql(q);
      const data = o(o(json)?.data);
      if (status !== 200 || !data) {
        const err = o((o(json)?.errors as unknown[] | undefined)?.[0]);
        throw new Error(str(err?.message) ?? `a Twitch respondeu ${status}`);
      }
      if (b === 0) { const u = o(data.currentUser); username = u ? (str(u.displayName) ?? str(u.login)) : null; meId = str(u?.id); }
      part.forEach((slug, i) => {
        const u = o(data[`c${i}`]);
        if (!u) { channels.push({ slug, live: false, error: 'Canal não encontrado na Twitch' }); return; }
        const stream = o(u.stream);
        const ch = o(u.channel);
        const cp = o(o(ch?.self)?.communityPoints);
        const settings = o(ch?.communityPointsSettings);
        const rewards: ChannelReward[] = Array.isArray(settings?.customRewards)
          ? (settings!.customRewards as unknown[]).map(o).filter((r): r is Obj => !!r && !!str(r.id)).map((r) => {
            const on = r.isEnabled === true && r.isPaused !== true && r.isInStock !== false;
            const cooldown = Date.parse(str(r.cooldownExpiresAt) ?? '');
            // Em recarga (cooldownExpiresAt no futuro) conta como indisponível, mas guarda até quando (central).
            const cooling = cooldown > Date.now();
            return {
              id: String(r.id), title: str(r.title) ?? '', prompt: str(r.prompt) ?? null, cost: num(r.cost) ?? Infinity,
              available: on && !cooling, inputRequired: r.isUserInputRequired === true,
              ...(on && cooling ? { cooldownUntil: cooldown } : {}),
            };
          })
          : [];
        const claim = o(cp?.availableClaim);
        channels.push({
          slug, live: !!stream, viewers: num(stream?.viewersCount), title: str(stream?.title), displayName: str(u.displayName), avatarUrl: httpsUrl(u.profileImageURL),
          channelId: str(u.id), balance: cp ? num(cp.balance) : null, claimAvailable: !!claim, claimId: str(claim?.id), rewards, error: null,
          owner: !!meId && str(u.id) === meId,
        });
      });
    }
    return { username, channels, error: username === null ? 'A sessão da Twitch expirou. Entre de novo.' : null };
  }

  // ---- Kick: API v2 do site, um canal por vez (3 em paralelo)
  private async pollKick(slugs: string[], withRewards: Set<string>): Promise<PlatformPoll> {
    let username: string | null | undefined;
    let meId: string | null = null;
    for (const p of ['/api/v1/user', '/api/v2/user']) {
      try {
        const { status, json } = await this.kick(p);
        const name = status === 200 ? (str(o(json)?.username) ?? str(o(o(json)?.user)?.username)) : null;
        if (name) { username = name; const id = o(json)?.id ?? o(o(json)?.user)?.id; meId = id === undefined || id === null ? null : String(id); break; }
        if (status === 401) username = null;
      } catch { /* tenta a outra rota */ }
    }
    const one = async (slug: string): Promise<ChannelPoll> => {
      const base = `/api/v2/channels/${encodeURIComponent(slug)}`;
      const { status, json } = await this.kick(base);
      if (status === 404) return { slug, live: false, error: 'Canal não encontrado na Kick' };
      const j = o(json);
      if (status !== 200 || !j) return { slug, live: null, error: `A Kick respondeu ${status}` };
      const ls = o(j.livestream);
      const out: ChannelPoll = {
        slug, live: !!ls, viewers: num(ls?.viewer_count), title: str(ls?.session_title),
        displayName: str(o(j.user)?.username), avatarUrl: httpsUrl(o(j.user)?.profile_pic ?? j.profile_pic), channelId: j.id === undefined ? null : String(j.id), error: null,
      };
      if (username) {
        const ownerId = j.user_id ?? o(j.user)?.id;
        out.owner = (!!meId && ownerId !== undefined && String(ownerId) === meId) || str(o(j.user)?.username)?.toLowerCase() === username.toLowerCase();
        if (!out.owner && withRewards.has(slug)) {
          if (!this.kickOwner.has(slug)) {
            try {
              const me = await this.kick(`${base}/me`);
              if (me.status === 200) this.kickOwner.set(slug, o(me.json)?.is_broadcaster === true);
            } catch { /* tenta na próxima leitura */ }
          }
          out.owner = this.kickOwner.get(slug) === true;
        }
        try {
          const p = await this.kick(`${base}/points`);
          const pj = o(p.json);
          out.balance = p.status === 200 ? num(o(pj?.data)?.points ?? pj?.points) : null;
        } catch { /* saldo fica sem medir */ }
        if (withRewards.has(slug)) {
          try {
            const r = await this.kick(`${base}/rewards`);
            const list = Array.isArray(o(r.json)?.data) ? o(r.json)!.data as unknown[] : [];
            out.rewards = list.map(o).filter((x): x is Obj => !!x && !!str(x.id)).map((x) => ({
              id: String(x.id), title: str(x.title) ?? '', cost: num(Number(x.cost)) ?? Infinity,
              available: x.is_enabled !== false && x.is_paused !== true, inputRequired: x.is_user_input_required === true,
            }));
          } catch { /* sem recompensas */ }
        }
      } else out.balance = null;
      return out;
    };
    const channels: ChannelPoll[] = [];
    for (let i = 0; i < slugs.length; i += 3) {
      const res = await Promise.allSettled(slugs.slice(i, i + 3).map(one));
      res.forEach((r, k) => channels.push(r.status === 'fulfilled' ? r.value : { slug: slugs[i + k], live: null, error: 'A Kick não respondeu' }));
    }
    const allFailed = channels.length > 0 && channels.every((c) => c.live === null);
    return { username, channels, error: allFailed ? 'A Kick não respondeu. Tentando de novo em 1 minuto.' : username === null ? 'A sessão da Kick expirou. Entre de novo.' : null };
  }

  poll(slugs: string[], withRewards: Set<string>): Promise<PlatformPoll> {
    return this.platform === 'twitch' ? this.pollTwitch(slugs) : this.pollKick(slugs, withRewards);
  }

  async redeem(slug: string, channelId: string | null, reward: ChannelReward, via?: Electron.WebContents): Promise<void> {
    if (this.platform === 'twitch') {
      if (!channelId) throw new Error('canal ainda não consultado');
      const input = [
        `channelID: ${JSON.stringify(channelId)}`, `cost: ${Math.trunc(reward.cost)}`, `prompt: ${reward.prompt ? JSON.stringify(reward.prompt) : 'null'}`, `rewardID: ${JSON.stringify(reward.id)}`,
        'textInput: null', `title: ${JSON.stringify(reward.title)}`, `transactionID: ${JSON.stringify(crypto.randomBytes(16).toString('hex'))}`,
      ].join(', ');
      const { json } = await this.gql(`mutation { redeemCommunityPointsCustomReward(input: { ${input} }) { error { code } redemption { id } } }`, via);
      const res = o(o(o(json)?.data)?.redeemCommunityPointsCustomReward);
      if (!o(res?.redemption)) {
        const error = o((o(json)?.errors as unknown[] | undefined)?.[0]);
        const code = str(o(res?.error)?.code) ?? str(o(error?.extensions)?.code) ?? str(error?.message);
        if (code) throw new RedemptionDenied(code);
        throw new Error('Resposta da Twitch sem confirmação.');
      }
      return;
    }
    const { status, json } = await this.kick(`/api/v2/channels/${encodeURIComponent(slug)}/rewards/${encodeURIComponent(reward.id)}/redeem`, 'POST', { transaction_id: kickTransactionId(), message: '' });
    if (status >= 400 && status < 500) throw new RedemptionDenied(str(o(json)?.code) ?? `a Kick respondeu ${status}`);
    if (status < 200 || status >= 300) throw new Error(`a Kick respondeu ${status}`);
  }
}

// ---------------------------------------------------------------- gerente

/** `stalls`/`retries`: watchdog do vídeo parado (recarrega em 1 → 2 → 4 min, ver stallCheck). */
interface PlayerEntry extends StallState { win: BrowserWindow; since: number; timeouts: number; lastTime?: number; trimAt: number }

/**
 * Coleta de lixo + aviso de memória "moderado" no player, pelo protocolo de depuração do próprio Chromium.
 * É o que dá para fazer por janela: `--js-flags=--max-old-space-size` e `disable-gpu` são do processo inteiro
 * e pegariam também a janela do jogo e a interface. Não afeta a pontuação: o aviso moderado só esvazia
 * caches (imagem, fonte, código) e roda o GC; o buffer do vídeo e os timers da página seguem.
 */
function trimMemory(wc: Electron.WebContents): void {
  if (wc.isDestroyed()) return;
  const dbg = wc.debugger;
  try { if (!dbg.isAttached()) dbg.attach('1.3'); } catch { return; }
  void dbg.sendCommand('HeapProfiler.collectGarbage').catch(() => undefined);
  void dbg.sendCommand('Memory.simulatePressureNotification', { level: 'moderate' }).catch(() => undefined);
}

export interface LivesManagerDeps {
  getConfig(): AppConfig['lives'];
  setConfig(lives: AppConfig['lives']): void;
  emit(): void;
  store: Store;
  estados(): EstadoState[];
  gameAccounts(): { id: string; label: string }[];
  /** Teto de lives por plataforma (opção Leveza); sem isso vale 4. */
  livesCap?(): number;
  /** O que cada conta do jogo faz agora, na mesma ordem de `estados()` (resgate automático inteligente). */
  goals?(): (RedeemGoal | null)[];
}

export class LivesManager {
  readonly farmer: LiveFarmer;
  private readonly integrityBlockedReads = new Set<LivePlatform>();
  private auth: LivesAuthState = emptyAuth();
  private clients = new Map<LivePlatform, PlatformClient>();
  private players = new Map<string, PlayerEntry>();
  private loginWindows = new Map<LivePlatform, BrowserWindow>();
  /** Pop-ups de login social (Google, Apple, Discord) de cada plataforma: fecham junto com a janela de login. */
  private loginPopups = new Map<LivePlatform, Set<BrowserWindow>>();
  private disconnecting = new Set<LivePlatform>();
  private polling = new Set<LivePlatform>();
  private nextPollAt: Record<LivePlatform, number> = { twitch: 0, kick: 0 };
  private chestBusy = false;
  private chestPid = 0;
  private historyDirty = false;
  private lastCheckAt = 0;

  constructor(private deps: LivesManagerDeps) {
    this.farmer = new LiveFarmer(
      { openPlayer: (p, s, opts) => this.openPlayer(p, s, opts), closePlayer: (p, s) => this.closePlayer(p, s) },
      {
        journal: redemptionJournal(path.join(app.getPath('userData'), 'data')),
        redeemPauses: deps.store.loadRedeemPauses(),
        onRedeemPauseChange: (pauses) => deps.store.saveRedeemPauses(pauses),
        onHistoryChange: () => { this.historyDirty = true; },
        // Lista oficial que veio do jogo fica em disco: vale quando nenhuma conta estiver em Modo Leve.
        onOfficials: (p, list) => {
          try { deps.store.saveOfficials(p, list, Date.now()); } catch { /* disco cheio: segue com a lista em memória */ }
          deps.store.logEvent('lives_officials', eventPayload({ platform: p, count: list.length }));
        },
        onNote: (p, text) => deps.store.logEvent('lives_note', eventPayload({ platform: p, text })),
        onNoCreditChange: () => { try { deps.store.saveNoCredit(this.farmer.getNoCredit()); } catch { /* segue com a memória */ } },
      },
    );
    this.farmer.loadNoCredit(deps.store.loadNoCredit());
    const saved = deps.store.loadOfficials();
    for (const p of PLATFORMS) this.farmer.loadSavedOfficials(p, saved[p].channels, saved[p].savedAt);
    this.farmer.setHistory(deps.store.loadLivesHistory());
    this.farmer.setChannelHistory(deps.store.loadChannelHistory());
    this.farmer.setCustomChannels(deps.getConfig().customChannels);
  }

  private cfg(p: LivePlatform): LivePlatformConfig { return this.capped(p, this.deps.getConfig().platforms[p]); }

  private creditCapNoted = new Set<LivePlatform>();

  /**
   * Aplica o teto de Leveza (Configurações → Desempenho) e o limite de lives que a plataforma credita ao
   * mesmo tempo (CREDITED_LIVES) por cima do ajuste da página da plataforma.
   */
  private capped(p: LivePlatform, c: LivePlatformConfig): LivePlatformConfig {
    const leve = effectiveMaxConcurrent(c.maxConcurrent, this.deps.livesCap?.() ?? 4);
    const max = Math.min(leve, CREDITED_LIVES[p]) as LivePlatformConfig['maxConcurrent'];
    if (leve > max && c.enabled && !this.creditCapNoted.has(p)) {
      this.creditCapNoted.add(p);
      const name = p === 'twitch' ? 'Twitch' : 'Kick';
      this.farmer.note(p, 'creditcap', `${name}: só ${max} lives por vez creditam pontos na mesma conta; abro ${max} das ${leve} vagas. Player além disso fica parado em 0 e só gasta CPU.`);
    }
    return max === c.maxConcurrent ? c : { ...c, maxConcurrent: max };
  }

  /** Estado do jogo de cada conta aberta, com o nome dela (para saber qual recebe os prêmios). */
  private syncGame(): void {
    this.farmer.sync(this.deps.estados(), this.deps.gameAccounts().map((a) => a.label), this.deps.goals?.());
  }

  start(): void {
    for (const p of PLATFORMS) void this.checkAuth(p);
  }

  view(): LivesView {
    const view = this.farmer.view(this.deps.getConfig().platforms);
    for (const p of PLATFORMS) {
      const check = this.farmer.checkRedeem(p, this.auth[p].username);
      const redeemBlock = !this.auth[p].connected ? 'Entre na plataforma para resgatar.' : check.action === 'skip' ? check.reason : null;
      Object.assign(view.platforms[p], { redeemBlock, redemptionState: this.farmer.redemptionState(p) });
    }
    return { ...view, auth: this.auth };
  }

  // ---- ciclo (chamado a cada 1 s pelo main)
  tick(): void {
    this.syncGame();
    this.farmer.tick();
    const now = Date.now();
    for (const p of PLATFORMS) {
      this.farmer.reconcile(p, this.cfg(p), this.auth[p].connected);
      if (this.auth[p].connected && now >= this.nextPollAt[p]) void this.poll(p);
    }
    if (now - this.lastCheckAt >= 30_000) { this.lastCheckAt = now; void this.checkPlayers(); }
  }

  /** Lê já (botão Atualizar ou mudança de ajuste). */
  refreshSoon(p?: LivePlatform): void {
    for (const x of p ? [p] : PLATFORMS) this.nextPollAt[x] = Math.min(this.nextPollAt[x], Date.now() + 1500);
  }

  private client(p: LivePlatform): PlatformClient {
    let c = this.clients.get(p);
    if (!c) { prepareSession(session.fromPartition(AUTH_PARTITION[p])); c = new PlatformClient(p); this.clients.set(p, c); }
    return c;
  }

  async refresh(p: LivePlatform): Promise<void> {
    await this.checkAuth(p);
    if (this.auth[p].connected) await this.poll(p);
  }

  private async poll(p: LivePlatform): Promise<void> {
    if (this.polling.has(p) || this.integrityBlockedReads.has(p)) return;
    this.polling.add(p);
    this.nextPollAt[p] = Date.now() + POLL_MS;
    const cfg = this.cfg(p);
    try {
      const slugs = this.farmer.slugsToPoll(p, cfg);
      const rewardsFor = new Set(cfg.redeemReward ? this.farmer.official[p].map((c) => c.slug) : []);
      for (const slug of this.farmer.takeRewardRefreshes(p)) {
        rewardsFor.add(slug);
        if (!slugs.includes(slug)) slugs.push(slug);
      }
      const res = await this.client(p).poll(slugs, rewardsFor);
      this.farmer.applyPoll(p, res);
      if (res.username && res.username !== this.auth[p].username) this.auth = { ...this.auth, [p]: { ...this.auth[p], username: res.username } };
      this.farmer.reconcile(p, cfg, this.auth[p].connected);
      void this.claimChests(p);
      void this.redeem(p);
    } catch (e) {
      const text = `Não deu para ler a ${p === 'twitch' ? 'Twitch' : 'Kick'}: ${(e as Error).message}`;
      this.farmer.applyPoll(p, { channels: [], error: text });
      this.farmer.note(p, 'pollfail', `${text}. Sem leitura não há saldo, então os pontos do dia não sobem na tela.`);
      if (e instanceof RedemptionDenied && e.message === OFFICIAL_ACTION) {
        this.integrityBlockedReads.add(p);
        this.farmer.pauseForIntegrity(p);
      } else this.clients.get(p)?.reload();
    } finally {
      this.polling.delete(p);
      this.deps.emit();
    }
  }

  /** Player da Twitch aberto e carregado (de preferência o do canal): contexto para a GraphQL. */
  private twitchPlayer(slug?: string): Electron.WebContents | undefined {
    const live = [...this.players].filter(([k, e]) => k.startsWith('twitch:') && !e.win.isDestroyed() && !e.win.webContents.isLoading());
    const mine = slug ? live.find(([k]) => k === `twitch:${slug}`) : undefined;
    return (mine ?? live[0])?.[1].win.webContents;
  }

  private async claimChests(p: LivePlatform): Promise<void> {
    if (this.chestBusy) return;
    const targets = this.farmer.takeChests(p, this.cfg(p));
    if (!targets.length) return;
    this.chestBusy = true;
    try {
      for (const t of targets) {
        if (this.farmer.redeemPaused[p] === OFFICIAL_ACTION) break;
        if (await this.claimChestGql(p, t)) continue;
        await this.claimChestPopout(p, t.slug);
      }
    } finally { this.chestBusy = false; }
  }

  /** Baú pela GraphQL (sem janela extra). false = não deu; aí o popout do chat é o plano B. */
  private async claimChestGql(p: LivePlatform, t: ChestTarget): Promise<boolean> {
    if (!t.claimId || !t.channelId) return false;
    try {
      await this.client(p).claimChest(t.channelId, t.claimId, this.twitchPlayer(t.slug));
      this.farmer.recordChest(p, t.slug);
      this.refreshSoon(p);
      this.deps.emit();
      return true;
    } catch (e) {
      if (e instanceof RedemptionDenied && e.message === OFFICIAL_ACTION) {
        this.farmer.pauseForIntegrity(p);
        this.deps.emit();
        return true;
      }
      this.farmer.note(p, `chestgql:${t.slug}`, `Twitch: o baú de ${t.slug} pela GraphQL falhou (${(e as Error).message}); usando o chat como reserva.`);
      return false;
    }
  }

  private async claimChestPopout(p: LivePlatform, slug: string): Promise<void> {
    // Popout do chat só durante o resgate: abre aqui e é destruído no finally, com ou sem baú.
    const w = hiddenWindow(AUTH_PARTITION.twitch, `Baú ${slug}`, 400, 640, { platform: 'twitch', profile: 'chest' });
    guardUserAgent(w.webContents);
    this.chestPid = w.webContents.getOSProcessId();
    try {
      await withTimeout(w.loadURL(`https://www.twitch.tv/popout/${encodeURIComponent(slug)}/chat?popout=`), 45_000);
      const ok = await withTimeout(w.webContents.executeJavaScript(CHEST_SCRIPT) as Promise<boolean>, 50_000);
      if (ok === true) { await new Promise((r) => setTimeout(r, 3000)); this.farmer.recordChest(p, slug); this.refreshSoon(p); this.deps.emit(); }
    } catch { /* tenta de novo depois de 90 s, se o baú ainda estiver lá */ } finally {
      this.chestPid = 0;
      if (!w.isDestroyed()) w.destroy();
    }
  }

  private lastRedeemReason: Record<LivePlatform, string | null> = { twitch: null, kick: null };

  private async redeem(p: LivePlatform): Promise<void> {
    if (!this.auth[p].connected) return;
    const next = this.farmer.nextRedeem(p, this.cfg(p), this.auth[p].username ?? null);
    if (next.action === 'skip') {
      // Só registra quando o motivo muda (o ciclo roda a cada minuto).
      if (next.reason && next.reason !== this.lastRedeemReason[p]) this.deps.store.logEvent('lives_redeem_skip', eventPayload({ platform: p, reason: next.reason }));
      this.lastRedeemReason[p] = next.reason;
      return;
    }
    this.lastRedeemReason[p] = null;
    await this.submitRedeem(p, next.slug, next, false);
  }

  async redeemNow(p: LivePlatform, slug: string, rewardId: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.auth[p].connected) return { ok: false, error: `Entre na ${p === 'twitch' ? 'Twitch' : 'Kick'} primeiro.` };
    const plan = this.farmer.manualRedeem(p, slug, rewardId, this.auth[p].username);
    if (!plan.ok) return plan;
    return this.submitRedeem(p, slug, plan, true);
  }

  private async submitRedeem(p: LivePlatform, slug: string, plan: {
    channelId: string | null; reward: ChannelReward; type: string; minutes: number; reason?: string;
  }, manual: boolean): Promise<{ ok: boolean; error?: string }> {
    const { reward, type, reason } = plan;
    const op = this.farmer.beginRedeem(p, slug, reward.title, reward.cost, type, reward.id);
    if (!op) return { ok: false, error: 'Resgate bloqueado. Confira os avisos da plataforma.' };
    this.deps.emit();
    try {
      await this.client(p).redeem(slug, plan.channelId, reward, p === 'twitch' ? this.twitchPlayer(slug) : undefined);
    } catch (e) {
      const denied = e instanceof RedemptionDenied;
      this.farmer.finishRedeem(op, !denied);
      let error = denied ? e.message : 'Sem resposta conclusiva. Aguarde a verificação no jogo.';
      if (error === OFFICIAL_ACTION) this.farmer.pauseForIntegrity(p);
      else if (/PROPERTIES_MISMATCH/i.test(error)) {
        const refresh = this.farmer.invalidateOffer(p, slug, reward.id);
        if (refresh) this.refreshSoon(p);
        error = refresh ? 'Oferta divergente. Atualizando os dados do canal.' : 'Oferta divergente novamente. Recompensa suspensa nesta sessão.';
      }
      this.farmer.note(p, `redeemfail:${slug}`, `Resgate de "${reward.title}" em ${slug} falhou: ${error}`);
      this.deps.store.logEvent('lives_redeem_fail', eventPayload({ platform: p, channel: slug, error, manual }));
      this.deps.emit();
      return { ok: false, error };
    }
    this.farmer.finishRedeem(op, true);
    this.farmer.note(p, `redeem:${op.at}`, `Resgate ${manual ? 'manual' : 'automático'} de ${BONUS_LABEL[type] ?? reward.title} em ${slug} por ${reward.cost} pontos (${plan.minutes} min). Aguardando confirmação no jogo.`);
    this.deps.store.logEvent('lives_redeem', eventPayload({ platform: p, channel: slug, reward: reward.title, cost: reward.cost, rewardType: type, manual, ...(reason ? { why: reason } : {}) }));
    if (manual) this.refreshSoon(p);
    this.deps.emit();
    return { ok: true };
  }

  resumeRedeem(p: LivePlatform): void {
    this.integrityBlockedReads.delete(p);
    this.farmer.resumeRedeem(p);
    this.deps.store.logEvent('lives_redeem_resume', eventPayload({ platform: p }));
    this.refreshSoon(p);
    this.deps.emit();
  }

  /** Pular o canal: sai da vaga agora e não volta sozinho por 30 min (SwapGuard). */
  skipChannel(p: LivePlatform, slug: string): void {
    this.farmer.skipChannel(p, slug);
    this.farmer.reconcile(p, this.cfg(p), this.auth[p].connected);
    this.deps.emit();
  }

  // ---- players
  private openPlayer(p: LivePlatform, slug: string, opts: PlayerOpts): void {
    const key = `${p}:${slug}`;
    this.closePlayer(p, slug);
    prepareSession(session.fromPartition(AUTH_PARTITION[p]));
    const ultra = opts.mode === 'ultra-light';
    // A Twitch não conta espectador em player menor que 400×300 (regra dos embeds); 160p continua valendo pelo HLS.
    const [pw, ph] = p === 'twitch' ? [ultra ? 400 : 480, ultra ? 300 : 360] : [ultra ? 160 : 480, ultra ? 90 : 270];
    const w = hiddenWindow(AUTH_PARTITION[p], `${p === 'twitch' ? 'Twitch' : 'Kick'} ${slug}`, pw, ph, { platform: p, profile: 'player' });
    const wc = w.webContents;
    guardUserAgent(wc);
    if (opts.quality160p || ultra) forceLowestQuality(wc);
    keepVisible(wc);
    const entry: PlayerEntry = { win: w, since: Date.now(), timeouts: 0, trimAt: Date.now() + PLAYER_TRIM_MS, stalls: 0, retries: 0 };
    this.players.set(key, entry);
    const gone = () => setImmediate(() => {
      if (this.players.get(key) !== entry) return;
      this.closePlayer(p, slug);
      this.farmer.playerGone(p, slug);
    });
    wc.on('render-process-gone', gone);
    wc.on('did-fail-load', (_e, code, _d, _u, isMain) => { if (isMain && code !== -3) gone(); });
    void w.loadURL(playerUrl({ platform: p, slug })).catch(() => undefined);
  }

  private closePlayer(p: LivePlatform, slug: string): void {
    const key = `${p}:${slug}`;
    const e = this.players.get(key);
    if (!e) return;
    this.players.delete(key);
    if (!e.win.isDestroyed()) e.win.destroy();
  }

  /**
   * Dá play se o player parou, recarrega o vídeo que não avança (1 → 2 → 4 min) e fecha o que travou de vez
   * (o reconcile reabre).
   */
  private async checkPlayers(): Promise<void> {
    for (const [key, e] of [...this.players]) {
      if (e.win.isDestroyed()) continue;
      try {
        const r = await withTimeout(e.win.webContents.executeJavaScript(PLAYER_CHECK) as Promise<{ video: { paused: boolean; height: number; time: number } | null }>);
        e.timeouts = 0;
        const [p, slug] = key.split(':') as [LivePlatform, string];
        const name = p === 'twitch' ? 'Twitch' : 'Kick';
        const stuck = r?.video && e.lastTime !== undefined && r.video.time === e.lastTime;
        if (Date.now() - e.since > 90_000) {
          if (!r?.video) this.farmer.note(p, `novideo:${slug}`, `${name}: o player de ${slug} abriu sem vídeo na página (gate, erro ou layout). Sem vídeo tocando a ${name} não dá pontos.`);
          else if (r.video.paused || stuck) this.farmer.note(p, `paused:${slug}`, `${name}: o vídeo de ${slug} está ${r.video.paused ? 'pausado' : 'parado no mesmo ponto'} mesmo após o play automático. Sem vídeo tocando a ${name} não dá pontos.`);
        }
        const moving = !!r?.video && !r.video.paused && e.lastTime !== undefined && r.video.time > e.lastTime;
        if (r?.video) e.lastTime = r.video.time;
        // Watchdog: só depois do 1º minuto e com o canal ainda ao vivo (live caída o reconcile fecha).
        if (Date.now() - e.since > 60_000 && this.farmer.liveStatus(p, slug) === true && stallCheck(e, moving)) {
          this.farmer.note(p, `reload:${slug}`, `${name}: o vídeo de ${slug} não avançou; recarreguei o player (tentativa ${e.retries}; se parar de novo, espero ${(2 << Math.min(2, e.retries)) / 2} min antes de recarregar).`);
          e.lastTime = undefined;
          e.win.webContents.reloadIgnoringCache();
          continue;
        }
        if (Date.now() >= e.trimAt) { e.trimAt = Date.now() + PLAYER_TRIM_MS; trimMemory(e.win.webContents); }
      } catch {
        e.timeouts++;
        if (e.timeouts >= 3 && Date.now() - e.since > 3 * 60_000) {
          const [p, slug] = key.split(':') as [LivePlatform, string];
          this.closePlayer(p, slug);
          this.farmer.playerGone(p, slug);
        }
      }
    }
  }

  /**
   * pid → plataforma e dono (cada live, leitura, baú e login), para o monitor de processos. Inclui os
   * processos dos iframes de outros sites (o Chromium põe cada um num processo próprio), que antes
   * caíam como "PokeAuto" no Monitor.
   */
  pids(): { pid: number; platform: LivePlatform; owner: string }[] {
    const out: { pid: number; platform: LivePlatform; owner: string }[] = [];
    const name = (p: LivePlatform) => (p === 'twitch' ? 'Twitch' : 'Kick');
    const add = (wc: Electron.WebContents, platform: LivePlatform, owner: string) => {
      if (wc.isDestroyed()) return;
      const pids = new Set<number>([wc.getOSProcessId()]);
      try { for (const f of wc.mainFrame.framesInSubtree) pids.add(f.osProcessId); } catch { /* frame sendo destruído */ }
      for (const pid of pids) if (pid > 0) out.push({ pid, platform, owner });
    };
    for (const [key, e] of this.players) if (!e.win.isDestroyed()) { const [p, slug] = key.split(':') as [LivePlatform, string]; add(e.win.webContents, p, `${name(p)} · ${slug}`); }
    for (const [p, c] of this.clients) if (c.pid > 0) out.push({ pid: c.pid, platform: p, owner: `${name(p)} · leitura de pontos` });
    if (this.chestPid > 0) out.push({ pid: this.chestPid, platform: 'twitch', owner: 'Twitch · baú' });
    for (const [p, w] of this.loginWindows) if (!w.isDestroyed()) add(w.webContents, p, `${name(p)} · login`);
    for (const [p, set] of this.loginPopups) for (const w of set) if (!w.isDestroyed()) add(w.webContents, p, `${name(p)} · login`);
    return out;
  }

  stopAll(): void { this.farmer.stopAll(); }

  /** Fecha players, páginas de leitura e janelas de login (saída do app). */
  shutdown(): void {
    this.farmer.stopAll();
    for (const c of this.clients.values()) c.destroy();
    this.clients.clear();
    for (const w of this.loginWindows.values()) if (!w.isDestroyed()) w.destroy();
    for (const p of PLATFORMS) this.closeLoginPopups(p);
  }

  flush(): void {
    if (!this.historyDirty) return;
    this.historyDirty = false;
    try {
      this.deps.store.saveLivesHistory(this.farmer.getHistory());
      this.deps.store.saveChannelHistory(this.farmer.getChannelHistory());
    } catch { this.historyDirty = true; }
  }

  // ---- ajustes
  setLegacy(patch: Partial<Omit<AppConfig['lives'], 'customChannels'>>): void {
    const prev = this.deps.getConfig();
    const { platforms, customChannels: _c, enabled, mode, quality160p, maxConcurrent, autoClaimBonus, preferPlatform } = (patch ?? {}) as Partial<AppConfig['lives']>;
    const shared = Object.fromEntries(Object.entries({ enabled, mode, quality160p, maxConcurrent, autoClaimBonus }).filter(([, v]) => v !== undefined));
    let next = mirrorLives({ ...prev, preferPlatform: preferPlatform === 'twitch' || preferPlatform === 'kick' || preferPlatform === 'any' ? preferPlatform : prev.preferPlatform });
    for (const p of PLATFORMS) {
      const merged = normalizePlatformConfig({ ...prev.platforms[p], ...shared, ...(platforms?.[p] ?? {}) }, prev.platforms[p]);
      next = mirrorLives({ ...next, platforms: { ...next.platforms, [p]: merged } });
    }
    this.apply(prev, next);
  }

  setPlatform(p: LivePlatform, patch: Partial<LivePlatformConfig>): void {
    const prev = this.deps.getConfig();
    const merged = normalizePlatformConfig({ ...prev.platforms[p], ...(patch ?? {}) }, prev.platforms[p]);
    this.apply(prev, mirrorLives({ ...prev, platforms: { ...prev.platforms, [p]: merged } }));
  }

  private apply(prev: AppConfig['lives'], next: AppConfig['lives']): void {
    this.deps.setConfig(next);
    for (const p of PLATFORMS) {
      const a = prev.platforms[p]; const b = next.platforms[p];
      // modo e 160p só valem na abertura do player: fecha e o reconcile reabre com o ajuste novo.
      if (a.mode !== b.mode || a.quality160p !== b.quality160p) this.farmer.stopPlatform(p);
      if (a.followOfficial !== b.followOfficial || a.redeemReward !== b.redeemReward || (!a.enabled && b.enabled)) this.refreshSoon(p);
      this.farmer.reconcile(p, this.capped(p, b), this.auth[p].connected);
    }
    this.deps.emit();
  }

  sync(): void { this.syncGame(); this.refreshSoon(); this.deps.emit(); }

  addChannel(input: string, defaultPlatform: LivePlatform): { ok: boolean; error?: string } {
    const ch = parseChannelInput(String(input ?? ''), defaultPlatform === 'kick' ? 'kick' : 'twitch');
    if (!ch) return { ok: false, error: 'Canal inválido. Use o nome (ex.: gaules) ou o link da Twitch/Kick.' };
    const cfg = this.deps.getConfig();
    const list = cfg.customChannels;
    if (list.some((c) => c.platform === ch.platform && c.slug === ch.slug)) return { ok: false, error: 'Esse canal já está na lista.' };
    if (list.length >= MAX_CUSTOM_CHANNELS) return { ok: false, error: `Limite de ${MAX_CUSTOM_CHANNELS} canais próprios.` };
    this.farmer.unskipChannel(ch.platform, ch.slug);
    this.setChannels([...list, ch]);
    this.refreshSoon(ch.platform);
    return { ok: true };
  }

  removeChannel(platform: LivePlatform, slug: string): void {
    // SwapGuard: se o canal também for oficial, não volta sozinho para uma vaga por 30 min.
    this.farmer.skipChannel(platform, slug);
    this.setChannels(this.deps.getConfig().customChannels.filter((c) => !(c.platform === platform && c.slug === slug)));
  }

  private setChannels(list: LiveChannel[]): void {
    const cfg = this.deps.getConfig();
    this.deps.setConfig({ ...cfg, customChannels: list });
    this.farmer.setCustomChannels(list);
    for (const p of PLATFORMS) this.farmer.reconcile(p, this.cfg(p), this.auth[p].connected);
    this.deps.emit();
  }

  // ---- contas da plataforma
  private setAuth(p: LivePlatform, next: PlatformAuth): void {
    const prev = this.auth[p];
    const pending = this.loginWindows.has(p);
    const username = next.connected ? (next.username ?? (prev.connected ? prev.username : undefined)) : undefined;
    this.auth = { ...this.auth, [p]: { ...next, ...(username ? { username } : {}), ...(pending ? { pending: true } : {}) } };
    if (prev.connected !== next.connected) {
      this.farmer.stopPlatform(p);
      if (!next.connected) { this.clients.get(p)?.destroy(); this.clients.delete(p); }
      this.refreshSoon(p);
    }
    this.deps.emit();
  }

  async checkAuth(p: LivePlatform): Promise<PlatformAuth> {
    const ses = prepareSession(session.fromPartition(AUTH_PARTITION[p]));
    const cookies = await ses.cookies.get({ url: AUTH_ORIGIN[p] }).catch(() => []);
    this.setAuth(p, readAuth(p, cookies));
    return this.auth[p];
  }

  /** Contas do jogo deste app com Google logado (para reaproveitar no login com Google). */
  async googleSessions(): Promise<{ accountId: string; label: string }[]> {
    const out: { accountId: string; label: string }[] = [];
    for (const a of this.deps.gameAccounts()) {
      const cookies = await session.fromPartition(`persist:pokeauto-acc-${a.id}`).cookies.get({}).catch(() => []);
      if (hasGoogleSession(cookies)) out.push({ accountId: a.id, label: a.label });
    }
    return out;
  }

  private guardLogin(wc: Electron.WebContents, p: LivePlatform, prefs: Electron.WebPreferences, parent: BrowserWindow): void {
    guardUserAgent(wc);
    wc.on('will-navigate', (e) => { if (!isAllowedLoginUrl(p, e.url)) e.preventDefault(); });
    wc.on('will-redirect', (e) => { if (!isAllowedLoginUrl(p, e.url)) e.preventDefault(); });
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowedLoginUrl(p, url)) {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 500, height: 680, parent, autoHideMenuBar: true, webPreferences: prefs } };
      }
      if (url.startsWith('https://')) void shell.openExternal(url).catch(() => undefined);
      return { action: 'deny' };
    });
    wc.on('did-create-window', (child) => {
      let set = this.loginPopups.get(p);
      if (!set) { set = new Set(); this.loginPopups.set(p, set); }
      set.add(child);
      child.once('closed', () => set!.delete(child));
      this.guardLogin(child.webContents, p, prefs, child);
    });
  }

  /** Fecha os pop-ups de login social que sobraram (o pai nem sempre leva os filhos junto). */
  private closeLoginPopups(p: LivePlatform): void {
    const set = this.loginPopups.get(p);
    if (!set) return;
    for (const w of set) if (!w.isDestroyed()) w.destroy();
    this.loginPopups.delete(p);
  }

  async connect(p: LivePlatform, opts?: { googleFrom?: string }): Promise<{ ok: boolean; error?: string }> {
    const verification = p === 'twitch' && this.auth[p].connected && this.farmer.redeemPaused[p] === OFFICIAL_ACTION;
    const open = this.loginWindows.get(p);
    if (open && !open.isDestroyed()) { open.show(); open.focus(); return { ok: false, error: 'A janela de login já está aberta.' }; }
    const ses = prepareSession(session.fromPartition(AUTH_PARTITION[p]));
    if (opts?.googleFrom) {
      const acc = this.deps.gameAccounts().find((a) => a.id === opts.googleFrom);
      if (!acc) return { ok: false, error: 'Conta do jogo não encontrada.' };
      try { await copyGoogleSession(session.fromPartition(`persist:pokeauto-acc-${acc.id}`), ses); } catch (e) { return { ok: false, error: (e as Error).message }; }
    }
    const prefs: Electron.WebPreferences = { partition: AUTH_PARTITION[p], sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false };
    const w = new BrowserWindow({
      width: verification ? 1080 : 520, height: 720, title: LOGIN_TITLE[p], backgroundColor: '#181818', autoHideMenuBar: true,
      minimizable: false, fullscreenable: false, webPreferences: prefs,
    });
    this.loginWindows.set(p, w);
    this.setAuth(p, this.auth[p]);
    w.on('page-title-updated', (e) => e.preventDefault()); // o aviso de privacidade no título fica fixo
    this.guardLogin(w.webContents, p, prefs, w);

    return new Promise((resolve) => {
      let done = false;
      let loadFailed = false;
      const check = async () => {
        if (verification || done || w.isDestroyed() || this.disconnecting.has(p)) return;
        const cookies = await ses.cookies.get({ url: AUTH_ORIGIN[p] }).catch(() => []);
        if (!done && !this.disconnecting.has(p) && readAuth(p, cookies).connected) {
          done = true;
          await ses.cookies.flushStore().catch(() => undefined);
          setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 1500);
        }
      };
      const onCookie = (_e: unknown, cookie: Electron.Cookie, _cause: string, removed: boolean) => { if (!removed && cookie.name === AUTH_COOKIE[p]) void check(); };
      ses.cookies.on('changed', onCookie);
      const poll = setInterval(() => void check(), 2000);
      w.on('closed', () => {
        clearInterval(poll);
        ses.cookies.removeListener('changed', onCookie);
        this.loginWindows.delete(p);
        this.closeLoginPopups(p);
        if (this.disconnecting.has(p)) { resolve({ ok: false, error: 'Conexão encerrada.' }); return; }
        if (loadFailed) { resolve({ ok: false, error: 'Não foi possível abrir a página de login.' }); return; }
        void this.checkAuth(p).then((a) => {
          if (a.connected) void this.poll(p);
          resolve(a.connected ? { ok: true } : { ok: false, error: 'Login não concluído.' });
        });
      });
      void w.loadURL(verification ? AUTH_ORIGIN[p] : LOGIN_URL[p]).catch(() => { loadFailed = true; if (!w.isDestroyed()) w.close(); });
    });
  }

  async disconnect(p: LivePlatform): Promise<void> {
    this.integrityBlockedReads.delete(p);
    this.disconnecting.add(p);
    try {
      const open = this.loginWindows.get(p);
      if (open && !open.isDestroyed()) open.close();
      this.farmer.stopPlatform(p);
      this.clients.get(p)?.destroy();
      this.clients.delete(p);
      const ses = session.fromPartition(AUTH_PARTITION[p]);
      await ses.clearStorageData().catch(() => undefined);
      await ses.clearCache().catch(() => undefined);
      await ses.clearAuthCache().catch(() => undefined);
      this.setAuth(p, { connected: false, checkedAt: Date.now() });
    } finally {
      this.disconnecting.delete(p);
    }
  }
}
