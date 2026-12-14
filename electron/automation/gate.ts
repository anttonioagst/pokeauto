// Porteiro de envio por conta: toda mensagem automática (Autopilot, rotinas, Mercado, Sniper) passa por aqui.
// Limite de taxa, pausa (conta e global), backoff em recusa repetida e parada dura por sessão/2FA.
// Puro: sem Electron, testável em Node.
import type { Owner } from '../session/commands';
import type { Dict } from '../pokeidle/protocol';

export interface GateDeps {
  now(): number;
  /** Envio cru pelo WebSocket; false = socket fechado. */
  rawSend(msg: Dict, owner: Owner): boolean;
  /** Pausa manual da conta. */
  accountPaused(): boolean;
  /** "Pausar tudo". */
  globalPaused(): boolean;
  /** Persistir parada/retomada (record.safety). */
  onHaltChange(reason: string | null): void;
  log(kind: 'warn' | 'info', message: string): void;
}

export interface GateLimits { burst: number; burstWindowMs: number; perMinute: number }
export const DEFAULT_LIMITS: GateLimits = { burst: 6, burstWindowMs: 10_000, perMinute: 30 };

/** Recusa atribuída a uma mensagem automática se chegar até aqui depois do envio. */
export const ERROR_ATTRIBUTION_MS = 8_000;
/** Recusas seguidas que disparam o backoff. */
export const BACKOFF_AFTER = 3;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 30 * 60_000;
/** Sem recusa por esse tempo, a sequência zera. */
const ERROR_DECAY_MS = 5 * 60_000;

export type SendResult = { ok: true } | { ok: false; reason: string };

export class ActionGate {
  generation = 0;

  invalidate(): void { this.generation++; }

  private sent: number[] = [];
  private streak = 0;
  private lastErrorAt = 0;
  backoffUntil = 0;
  lastSendAt = 0;

  constructor(private deps: GateDeps, public halted: string | null = null, private limits: GateLimits = DEFAULT_LIMITS) {}

  get limit(): number { return this.limits.perMinute; }

  lastMinute(now = this.deps.now()): number {
    this.prune(now);
    return this.sent.length;
  }

  private prune(now: number): void {
    while (this.sent.length && now - this.sent[0] >= 60_000) this.sent.shift();
  }

  /** Por que não pode mandar agora (null = pode). */
  blockReason(now = this.deps.now()): string | null {
    if (this.halted) return `Parada por segurança: ${this.halted}`;
    if (this.deps.globalPaused()) return 'Pausado: "Pausar tudo" está ligado';
    if (this.deps.accountPaused()) return 'Pausado nesta conta';
    if (now < this.backoffUntil) return `Muitas recusas seguidas do jogo; volto em ${Math.ceil((this.backoffUntil - now) / 1000)} s`;
    return this.rateReason(now);
  }

  private rateReason(now: number): string | null {
    this.prune(now);
    if (this.sent.length >= this.limits.perMinute) return `Limite de ${this.limits.perMinute} mensagens por minuto`;
    const inBurst = this.sent.filter((t) => now - t < this.limits.burstWindowMs).length;
    if (inBurst >= this.limits.burst) return 'Aguardando o limite de mensagens';
    return null;
  }

  /** Mensagem automática: respeita pausa, parada, backoff e limite. */
  send(msg: Dict, owner: Owner = 'market'): SendResult {
    const now = this.deps.now();
    const why = this.blockReason(now);
    if (why) return { ok: false, reason: why };
    return this.push(msg, now, owner);
  }

  /** Pedido feito à mão pelo Antonio (ex.: /hunt): só o limite de taxa vale. */
  sendManual(msg: Dict): SendResult {
    const now = this.deps.now();
    const why = this.rateReason(now);
    if (why) return { ok: false, reason: why };
    return this.push(msg, now, 'manual');
  }

  private push(msg: Dict, now: number, owner: Owner): SendResult {
    if (!this.deps.rawSend(msg, owner)) return { ok: false, reason: 'Conexão indisponível ou envio adiado (limite/ordem anterior em espera)' };
    this.sent.push(now);
    if (owner !== 'manual') this.lastSendAt = now; // recusa logo depois de envio manual não conta para o backoff
    return { ok: true };
  }

  /** Recusa do servidor ({t:'erro'}). Só conta se veio logo depois de um envio automático. */
  noteError(now = this.deps.now()): boolean {
    if (!this.lastSendAt || now - this.lastSendAt > ERROR_ATTRIBUTION_MS) return false;
    if (now - this.lastErrorAt > ERROR_DECAY_MS) this.streak = 0;
    this.streak++;
    this.lastErrorAt = now;
    if (this.streak >= BACKOFF_AFTER) {
      const ms = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (this.streak - BACKOFF_AFTER));
      this.backoffUntil = now + ms;
      this.deps.log('warn', `${this.streak} recusas seguidas do jogo: automação desta conta espera ${Math.round(ms / 60_000)} min`);
    }
    return true;
  }

  /** Ação confirmada: zera a sequência de recusas. */
  noteSuccess(): void { this.streak = 0; }

  get errorStreak(): number { return this.streak; }

  /** Parada dura (2FA, sessão). Só sai com resume(). */
  halt(reason: string): void {
    if (this.halted) return;
    this.invalidate();
    this.halted = reason;
    this.deps.onHaltChange(reason);
    this.deps.log('warn', `Automação parada: ${reason}`);
  }

  resume(): void {
    const was = this.halted;
    this.halted = null;
    this.backoffUntil = 0;
    this.streak = 0;
    if (was) { this.deps.onHaltChange(null); this.deps.log('info', 'Automação retomada pelo Antonio'); }
  }
}

/** Chaves de erro que significam sessão perdida ou pedido de 2FA: param a automação da conta. */
export function isSecurityError(chave: string): boolean {
  return /^(auth|login|tfa)\./.test(chave) || chave === 'sessao.invalida';
}

const TFA_ACOES: Record<string, string> = {
  anuncio: 'anunciar no mercado', compra: 'comprar no mercado', login: 'entrar', saque: 'sacar', descarte: 'descartar pokémon',
};

/** Evento de batalha {k:'tfaPedir', acao} (app.js aoPedidoDeCodigoTfa): o jogo quer o código 2FA. */
export function tfaRequestReason(ev: Dict): string | null {
  if (ev.k !== 'tfaPedir') return null;
  const acao = typeof ev.acao === 'string' ? ev.acao : '';
  return `o jogo pediu o código 2FA para ${TFA_ACOES[acao] ?? (acao || 'uma ação')}. O PokeAuto não automatiza ações com 2FA.`;
}

/** Atraso aleatório em [min, max] ms. */
export const jitter = (min: number, max: number, rnd: () => number = Math.random): number => Math.round(min + (max - min) * rnd());
