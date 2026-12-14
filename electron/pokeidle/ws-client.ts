import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { parseGameError, type GameError } from './hunt';
import { type Dict, type EstadoState, type Catalogs, type WsWireEntry, emptyEstado, mergeEstado } from './protocol';
import { type Bucket, SendThrottle, bucketOf, isFloodWarning } from './send-throttle';

export const WS_URL = 'wss://pokeidle.io/';
export const PING_MS = 25_000;
export const VIVO_FIRST_TIMEOUT_MS = 120_000;
export const VIVO_NEXT_TIMEOUT_MS = 40_000;
export const IP_LIMIT_WAIT_MS = 30_000;
/** Mensagens esperando o limite central de envio; acima disso o envio é recusado (o gate trata como falha). */
export const SEND_QUEUE_MAX = 60;
/** Sem isso um TCP aceito que nunca responde ao upgrade deixava a conta em "conectando" para sempre (o watchdog só arma no open). */
export const HANDSHAKE_TIMEOUT_MS = 20_000;

export const TERMINAL_CLOSE_CODES = new Set([4001, 4003]);
export const TERMINAL_ERRORS = new Set([
  'auth.contaBanida',
  'auth.ipBanido',
  'auth.provedorBanido',
  'auth.sessaoInvalida',
  'login.precisaNick',
]);

/**
 * Atraso de reconexão (ms). `attempt` começa em 1.
 * 1ª: 0.8–2.5s · close 1012: 1–15s · depois min(30s, 2s·2^(n-2)) com jitter ±25%.
 */
export function reconnectDelay(attempt: number, closeCode?: number, rnd: () => number = Math.random): number {
  if (closeCode === 1012) return 1000 + rnd() * 14_000;
  if (attempt <= 1) return 800 + rnd() * 1700;
  const base = Math.min(30_000, 2000 * 2 ** (attempt - 2));
  return Math.min(30_000, base * (0.75 + rnd() * 0.5));
}

export interface WsClientOptions {
  nick: string;
  token: string;
  dispositivo: string;
  url?: string;
  handshakeTimeoutMs?: number;
  /** Relógio (testes). */
  now?: () => number;
}

export interface TerminalInfo { reason: string; code?: number }

export interface WsClientEvents {
  status: [status: 'connecting' | 'online' | 'reconnecting' | 'terminal' | 'closed', detail?: string];
  estado: [estado: EstadoState];
  welcome: [catalogs: Catalogs, estado: EstadoState];
  campo: [huntSlug: string];
  batalha: [msg: Dict];
  amigos: [msg: Dict];
  pvp: [msg: Dict];
  token: [token: string];
  terminal: [info: TerminalInfo];
  message: [msg: Dict];
  /** Recusa do servidor ({t:'erro', chave, params, msg}) que não derruba a conexão. */
  erro: [err: GameError];
  /** Um ouvinte lançou exceção ao tratar uma mensagem; a conexão segue e as próximas mensagens continuam chegando. */
  fault: [error: unknown];
  /** O servidor reclamou de excesso de mensagens e o limite central de envio caiu (mensagens por segundo). */
  throttle: [info: { read: number; write: number; complaints: number }];
}

export class PokeIdleClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private pingTimer?: NodeJS.Timeout;
  private watchdog?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  private attempt = 0;
  private connectedAt = 0;
  private lastVivo: number | null = null;
  private stopped = true;
  private nextDelayOverride: number | null = null;
  private readonly clock: () => number;
  readonly throttle: SendThrottle;
  private queue: { msg: Dict; bucket: Bucket; expiresAt: number }[] = [];
  private flushTimer?: NodeJS.Timeout;
  estado: EstadoState = emptyEstado();
  catalogs: Catalogs = {};
  welcomed = false;
  /** Socket aberto atual (1, 2, 3...). Pacote de um socket trocado nunca chega com a geração nova. */
  private gen = 0;
  private wireSeq = 0;
  private readonly wireTaps = new Set<(entry: Readonly<WsWireEntry>) => void>();

  constructor(private opts: WsClientOptions) {
    super();
    this.clock = opts.now ?? Date.now;
    this.throttle = new SendThrottle(this.clock());
  }

  get token(): string { return this.opts.token; }

  /** Geração do socket atual (0 antes do primeiro open). */
  get generation(): number { return this.gen; }

  /**
   * Trilha somente leitura para a medição por visita: welcome, estado, campo.init e batalha na ordem do socket,
   * com geração e sequência, mais a queda do socket. Não reemite nada para os ouvintes do app (`batalha` segue
   * igual). Quem lança exceção aqui vira `fault`, sem derrubar a conexão. Devolve a função que desliga.
   */
  tapWire(cb: (entry: Readonly<WsWireEntry>) => void): () => void {
    this.wireTaps.add(cb);
    return () => { this.wireTaps.delete(cb); };
  }

  private toWire(msg: Dict | null, estado?: EstadoState, status?: WsWireEntry['status']): void {
    if (!this.wireTaps.size) return;
    const entry: WsWireEntry = Object.freeze({
      generation: this.gen, seq: ++this.wireSeq, receivedAt: this.clock(), msg,
      ...(estado ? { estado: estado as unknown as Dict } : {}), ...(status ? { status } : {}),
    });
    for (const cb of [...this.wireTaps]) {
      try { cb(entry); } catch (e) { this.emitFault(e); }
    }
  }

  start(): void {
    this.stopped = false;
    this.attempt = 0;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.ws) this.toWire(null, undefined, 'disconnected');
    this.cleanup();
    clearTimeout(this.retryTimer);
    try { this.ws?.close(1000); } catch { /* noop */ }
    this.ws = null;
    this.emit('status', 'closed');
  }

  /**
   * Envia pelo limite central (send-throttle.ts): dentro da taxa sai na hora; acima dela entra numa fila que sai na
   * ordem, no ritmo vigente. ping/hello não esperam. false = socket fechado ou fila cheia.
   */
  send(msg: Dict, immediateOnly = false): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const bucket = bucketOf(typeof msg.t === 'string' ? msg.t : '');
    if (bucket === null) { this.ws.send(JSON.stringify(msg)); return true; }
    const now = this.clock();
    if (!this.queue.length && this.throttle.waitMs(bucket, now) === 0) {
      this.throttle.take(bucket, now);
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    // Synchronous producers start their confirmation clock on true.
    if (immediateOnly || this.queue.length >= SEND_QUEUE_MAX) return false;
    this.queue.push({ msg, bucket, expiresAt: now + 8_000 });
    this.scheduleFlush();
    return true;
  }

  /** Mensagens esperando o limite de envio. */
  get queued(): number { return this.queue.length; }

  private scheduleFlush(): void {
    if (this.flushTimer || !this.queue.length) return;
    const wait = Math.max(1, this.throttle.waitMs(this.queue[0].bucket, this.clock()));
    this.flushTimer = setTimeout(() => { this.flushTimer = undefined; this.flush(); }, wait);
  }

  /** Manda o que a taxa deixa, na ordem; o resto espera o próximo turno. */
  flush(): void {
    while (this.queue.length) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) { this.dropQueue(); return; }
      const head = this.queue[0];
      const now = this.clock();
      if (now >= head.expiresAt) { this.queue.shift(); continue; }
      if (this.throttle.waitMs(head.bucket, now) > 0) break;
      this.throttle.take(head.bucket, now);
      this.queue.shift();
      this.ws.send(JSON.stringify(head.msg));
    }
    this.scheduleFlush();
  }

  private dropQueue(): void {
    this.queue = [];
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
  }

  /** Aviso de excesso de mensagens (`{t:'erro'}` com "Devagar aí — muitas mensagens"): freia o envio. */
  private checkFlood(msg: Dict): void {
    const text = [msg.chave, msg.msg, msg.texto].filter((x) => typeof x === 'string').join(' ');
    if (!text || !isFloodWarning(text)) return;
    if (!this.throttle.complain(this.clock())) return;
    this.emit('throttle', { read: this.throttle.rate('read'), write: this.throttle.rate('write'), complaints: this.throttle.complaints });
  }

  get isOnline(): boolean { return this.welcomed && this.ws?.readyState === WebSocket.OPEN; }

  private open(): void {
    this.emit('status', this.attempt === 0 ? 'connecting' : 'reconnecting');
    this.welcomed = false;
    this.gen += 1;
    this.wireSeq = 0;
    const ws = new WebSocket(this.opts.url ?? WS_URL, { origin: 'https://pokeidle.io', handshakeTimeout: this.opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS });
    this.ws = ws;
    // Eventos de um socket que já foi trocado (stop/start rápidos) não podem mexer nos timers do atual.
    const current = () => this.ws === ws;
    ws.on('open', () => {
      if (!current()) { try { ws.close(1000); } catch { /* noop */ } return; }
      this.connectedAt = Date.now();
      this.lastVivo = null;
      this.cleanup();
      ws.send(JSON.stringify({ t: 'hello', nick: this.opts.nick, token: this.opts.token, delta: 2, dispositivo: this.opts.dispositivo }));
      this.pingTimer = setInterval(() => this.send({ t: 'ping' }), PING_MS);
      this.watchdog = setInterval(() => this.checkWatchdog(), 5000);
    });
    ws.on('message', (data) => {
      if (!current()) return;
      const text = data.toString();
      // Cena 2D não é usada aqui: descarta por prefixo antes do parse (campo.init não casa: `"campo.init"`).
      if (text.startsWith('{"t":"campo",')) return;
      let msg: unknown;
      try { msg = JSON.parse(text); } catch { return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
      try { this.handle(msg as Dict); } catch (e) { this.emitFault(e); }
    });
    ws.on('close', (code) => { if (current()) this.onClose(code); });
    ws.on('error', () => { /* 'close' cuida da reconexão */ });
  }

  private emitFault(e: unknown): void {
    try { this.emit('fault', e); } catch { /* quem registra a falha também falhou: ignora */ }
  }

  private checkWatchdog(): void {
    const now = Date.now();
    const limit = this.lastVivo === null ? this.connectedAt + VIVO_FIRST_TIMEOUT_MS : this.lastVivo + VIVO_NEXT_TIMEOUT_MS;
    if (now > limit) {
      this.emit('status', 'reconnecting', 'watchdog: sem sinal de vida');
      try { this.ws?.terminate(); } catch { /* noop */ }
    }
  }

  private handle(msg: Dict): void {
    const t = typeof msg.t === 'string' ? msg.t : '';
    this.emit('message', msg);
    if (t === 'erro' || t === 'aviso' || t === 'toast') this.checkFlood(msg);
    // O cliente oficial lê a chave em {t:'erro', chave} (ALERTAS_DO_SOCKET em app.js).
    const errCode = String(msg.codigo ?? msg.code ?? msg.erro ?? (t === 'erro' ? msg.chave : undefined) ?? (t.startsWith('auth.') || t.startsWith('login.') ? t : ''));
    if (TERMINAL_ERRORS.has(errCode)) {
      this.terminate({ reason: errCode });
      return;
    }
    if (errCode === 'login.limiteOnlineIp') {
      this.nextDelayOverride = IP_LIMIT_WAIT_MS;
      this.emit('status', 'reconnecting', 'limite de contas online por IP: aguardando 30s');
      try { this.ws?.close(); } catch { /* noop */ }
      return;
    }
    switch (t) {
      case 'vivo':
        this.lastVivo = Date.now();
        break;
      case 'sessao.renovada': {
        if (typeof msg.token === 'string' && msg.token) {
          this.opts.token = msg.token;
          this.emit('token', msg.token);
        }
        break;
      }
      case 'welcome': {
        this.welcomed = true;
        this.attempt = 0;
        this.lastVivo = Date.now();
        this.catalogs = {
          hunts: msg.hunts,
          tabelaTipos: msg.tabelaTipos,
          outlandTiers: msg.outlandTiers,
          catalogoBolas: msg.catalogoBolas,
          captura: msg.captura,
          lojaProdutos: msg.lojaProdutos,
          itensNossos: msg.itensNossos,
          casas: msg.casas,
          bicicletas: msg.bicicletas,
          shinyStone: msg.shinyStone,
          ovoShiny: msg.ovoShiny,
          // welcome.mercado: catalogo (itens negociáveis), reanuncioMin, precoMinGold, taxaGoldPct (app.js: estado.mercado).
          mercado: msg.mercado,
          pedrasEvolucao: msg.pedrasEvolucao,
          multHpSelvagem: msg.multHpSelvagem,
          multDanoSelvagem: msg.multDanoSelvagem,
          bossesCatalogo: msg.bossesCatalogo,
          bossesJogaveis: msg.bossesJogaveis,
          tiposBoost: msg.tiposBoost,
          chanceShiny: msg.chanceShiny,
          chanceBossToken: msg.chanceBossToken,
        };
        const est = msg.estado && typeof msg.estado === 'object' ? (msg.estado as Dict) : {};
        this.estado = mergeEstado(emptyEstado(), { ...est, cheio: true });
        this.toWire(msg, this.estado);
        this.emit('status', 'online');
        this.emit('welcome', this.catalogs, this.estado);
        this.emitHuntFromEstado();
        break;
      }
      case 'estado': {
        const delta = msg.estado && typeof msg.estado === 'object' ? (msg.estado as Dict) : msg;
        this.estado = mergeEstado(this.estado, delta);
        this.toWire(msg, this.estado);
        this.emit('estado', this.estado);
        this.emitHuntFromEstado();
        break;
      }
      case 'campo.init':
        this.toWire(msg);
        if (typeof msg.huntSlug === 'string') this.emit('campo', msg.huntSlug);
        else if (typeof msg.hunt === 'string') this.emit('campo', msg.hunt);
        break;
      case 'batalha':
        this.toWire(msg);
        if (Array.isArray(msg.ev)) {
          for (const ev of msg.ev as unknown[]) {
            if (ev && typeof ev === 'object' && (ev as Dict).k === 'hunt' && typeof (ev as Dict).slug === 'string') {
              this.emit('campo', (ev as Dict).slug as string);
            }
          }
        }
        this.emit('batalha', msg);
        break;
      case 'pvp':
        this.emit('pvp', msg);
        break;
      case 'amigos':
        this.emit('amigos', msg);
        break;
      case 'erro':
        this.emit('erro', parseGameError(msg)!);
        break;
      default:
        break;
    }
  }

  private terminate(info: TerminalInfo): void {
    this.stopped = true;
    this.cleanup();
    try { this.ws?.close(); } catch { /* noop */ }
    this.emit('status', 'terminal', info.reason);
    this.emit('terminal', info);
  }

  private onClose(code: number): void {
    this.cleanup();
    this.toWire(null, undefined, 'disconnected');
    if (this.stopped) return;
    if (TERMINAL_CLOSE_CODES.has(code)) {
      this.terminate({ reason: code === 4001 ? 'sessao_tomada' : 'ip_provedor_banido', code });
      return;
    }
    this.attempt += 1;
    const delay = this.nextDelayOverride ?? reconnectDelay(this.attempt, code);
    this.nextDelayOverride = null;
    this.emit('status', 'reconnecting', `reconectando em ${(delay / 1000).toFixed(1)}s (close ${code})`);
    this.retryTimer = setTimeout(() => { if (!this.stopped) this.open(); }, delay);
  }

  private cleanup(): void {
    this.dropQueue();
    clearInterval(this.pingTimer);
    clearInterval(this.watchdog);
    this.pingTimer = undefined;
    this.watchdog = undefined;
  }

  private lastHuntSlug: string | null = null;

  /** O jogo informa a hunt atual em `estado.huntSlug` (app.js: pintarHudHunt / mudouCena). */
  private emitHuntFromEstado(): void {
    const slug = (this.estado as unknown as Dict | null)?.huntSlug;
    if (typeof slug === 'string' && slug && slug !== this.lastHuntSlug) {
      this.lastHuntSlug = slug;
      this.emit('campo', slug);
    }
  }
}
