// Troca de hunt com as mesmas travas do cliente oficial (pokeidle.io/app.js v1.540.10):
// - avisoTrocaDeHuntBloqueada(): recusa enquanto restaCombateHuntMs() > 0 ou trocaHuntLivreEm > agora;
// - restaCombateHuntMs() = max(0, centroLivreEm - agora), a não ser que huntSaidaLivreAgora();
//   sem cena (Modo Leve) huntSaidaLivreAgora() é sempre false, então vale o carimbo centroLivreEm;
// - centroLivreEm/ondaSeq/combateOndaSeq vêm do `estado` enquanto a conta está numa hunt (ou torre);
// - trocaHuntLivreEm vem do evento de batalha {k:'hunt', nome, trocaLivreEm} (e da entrada no safári);
// - o servidor recusa com {t:'erro', chave, params, msg}.
// Lógica pura (sem Electron), testável em Node.
import type { Dict, EstadoState } from './protocol';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export interface HuntLock { ms: number; reason: 'combate' | 'troca' | null }

/** Quanto falta para a troca de hunt ser aceita. `now` em relógio do servidor (ms). */
export function huntLock(estado: EstadoState, trocaHuntLivreEm: number, now: number): HuntLock {
  const e = estado as Dict;
  const naHunt = (typeof e.huntSlug === 'string' && !!e.huntSlug) || (!!e.torre && !e.noCentro);
  const combate = naHunt && !e.noCentro ? Math.max(0, n(e.centroLivreEm) - now) : 0;
  if (combate > 0) return { ms: combate, reason: 'combate' };
  const troca = Math.max(0, n(trocaHuntLivreEm) - now);
  if (troca > 0) return { ms: troca, reason: 'troca' };
  return { ms: 0, reason: null };
}

/** Diferença relógio local − servidor, a partir de `estado.servidorAgora` (0 sem dado). */
export function serverSkew(estado: EstadoState, receivedAt: number): number {
  const s = n((estado as Dict).servidorAgora);
  return s > 0 ? receivedAt - s : 0;
}

export interface GameError { seq?: number; action?: string; chave: string; params: Dict; msg: string }

export function parseGameError(msg: Dict): GameError | null {
  if (msg.t !== 'erro') return null;
  const params = isObj(msg.params) ? msg.params : {};
  const seq = msg.seq ?? params.seq;
  const action = msg.action ?? msg.acao ?? params.action ?? params.acao;
  return {
    ...(typeof seq === 'number' ? { seq } : {}),
    ...(typeof action === 'string' ? { action } : {}),
    chave: typeof msg.chave === 'string' ? msg.chave : '',
    params,
    msg: typeof msg.msg === 'string' ? msg.msg : '',
  };
}

/** Recusa que é só espera (trava de combate ou da troca): vale reagendar. */
export function isHuntWaitError(err: GameError): boolean {
  return /trava|espera|combate|cooldown|aguard/i.test(err.chave) || /aguarde|espere|combate/i.test(err.msg);
}

const KNOWN: Record<string, (p: Dict) => string> = {
  'mapa.travaCombate': (p) => `Em combate: a troca de hunt libera em ${p.s ?? '?'} s.`,
  'hunt.trocaEspera': (p) => `Troca de hunt em espera: libera em ${p.s ?? '?'} s.`,
};

/** Texto em pt-BR para uma recusa do servidor. */
export function describeGameError(err: GameError): string {
  const k = KNOWN[err.chave];
  if (k) return k(err.params);
  if (err.msg) return err.msg;
  if (err.chave) return `O jogo recusou (${err.chave}${typeof err.params.s === 'number' ? `, ${err.params.s} s` : ''}).`;
  return 'O jogo recusou o comando.';
}

export type HuntSwitchState = 'waiting' | 'sent' | 'confirmed' | 'failed';

export interface HuntSwitchStatus {
  slug: string;
  state: HuntSwitchState;
  message: string;
  /** Próxima tentativa (relógio local), quando aguardando. */
  retryAt: number | null;
  attempts: number;
  updatedAt: number;
}

export interface HuntSwitcherDeps {
  send(slug: string): boolean;
  now(): number;
  /** Trava atual, em ms, já no relógio local. */
  lock(): HuntLock;
  log(kind: 'switch' | 'warn' | 'info', message: string): void;
}

export const HUNT_MAX_ATTEMPTS = 5;
/** Sem `estado.huntSlug` igual ao pedido depois disso, conta como não confirmado e tenta de novo. */
export const HUNT_CONFIRM_MS = 12_000;
/** Erro do servidor só é atribuído à troca se chegar logo depois do envio. */
const ERROR_WINDOW_MS = 5_000;
const LOCK_MARGIN_MS = 600;
const MIN_RETRY_MS = 2_000;

/**
 * Pedido de troca de hunt com confirmação: envia quando a trava acaba, confirma só quando
 * `estado.huntSlug` vira o slug pedido, reagenda sozinho em recusa de trava (até HUNT_MAX_ATTEMPTS).
 */
export class HuntSwitcher {
  status: HuntSwitchStatus | null = null;
  private sentAt = 0;

  constructor(private deps: HuntSwitcherDeps) {}

  get pending(): boolean { return !!this.status && (this.status.state === 'waiting' || this.status.state === 'sent'); }

  /** Novo pedido. `current` = hunt atual conhecida. */
  request(slug: string, current: string | null): HuntSwitchStatus {
    const t = this.deps.now();
    if (current === slug) {
      this.status = { slug, state: 'confirmed', message: `Já está em ${slug}.`, retryAt: null, attempts: 0, updatedAt: t };
      return this.status;
    }
    this.status = { slug, state: 'waiting', message: '', retryAt: t, attempts: 0, updatedAt: t };
    this.tick(current);
    return this.status!;
  }

  cancel(): void { this.status = null; }

  /** Hunt atual mudou (estado.huntSlug / campo.init). */
  onHuntChanged(slug: string): void {
    const s = this.status;
    if (!s || !this.pending || slug !== s.slug) return;
    this.status = { ...s, state: 'confirmed', message: `Hunt trocada para ${slug}.`, retryAt: null, updatedAt: this.deps.now() };
    this.deps.log('switch', `hunt.select → ${slug} confirmado pelo jogo`);
  }

  /** Recusa do servidor. Devolve true se foi atribuída a este pedido. */
  onError(err: GameError): boolean {
    const s = this.status;
    const t = this.deps.now();
    if (!s || s.state !== 'sent' || t - this.sentAt > ERROR_WINDOW_MS) return false;
    const text = describeGameError(err);
    if (!isHuntWaitError(err)) {
      this.status = { ...s, state: 'failed', message: text, retryAt: null, updatedAt: t };
      this.deps.log('warn', `hunt.select → ${s.slug} recusado: ${text}`);
      return true;
    }
    const lock = this.deps.lock();
    const waitS = typeof err.params.s === 'number' ? err.params.s * 1000 : Number(err.params.s) * 1000 || 0;
    const wait = Math.max(MIN_RETRY_MS, lock.ms + LOCK_MARGIN_MS, waitS + LOCK_MARGIN_MS);
    this.schedule(s, t + wait, text);
    return true;
  }

  private schedule(s: HuntSwitchStatus, at: number, why: string): void {
    const t = this.deps.now();
    if (s.attempts >= HUNT_MAX_ATTEMPTS) {
      this.status = { ...s, state: 'failed', message: `Desisti após ${s.attempts} tentativas: ${why}`, retryAt: null, updatedAt: t };
      this.deps.log('warn', `hunt.select → ${s.slug}: desisti após ${s.attempts} tentativas (${why})`);
      return;
    }
    const secs = Math.max(1, Math.ceil((at - t) / 1000));
    this.status = { ...s, state: 'waiting', message: `Aguardando fim do combate (${secs}s). ${why}`.trim(), retryAt: at, updatedAt: t };
    this.deps.log('info', `hunt.select → ${s.slug} reagendado para daqui a ${secs}s (${why})`);
  }

  /** Chamar ~1×/s. */
  tick(current: string | null): void {
    const s = this.status;
    if (!s) return;
    const t = this.deps.now();
    if (s.state === 'sent') {
      if (current === s.slug) { this.onHuntChanged(s.slug); return; }
      if (t - this.sentAt > HUNT_CONFIRM_MS) this.schedule(s, t, 'o jogo não confirmou a troca');
      return;
    }
    if (s.state !== 'waiting') return;
    if (current === s.slug) { this.status = { ...s, state: 'confirmed', message: `Hunt trocada para ${s.slug}.`, retryAt: null, updatedAt: t }; return; }
    if (s.retryAt !== null && t < s.retryAt) {
      const secs = Math.max(1, Math.ceil((s.retryAt - t) / 1000));
      this.status = { ...s, message: s.message.replace(/\(\d+s\)/, `(${secs}s)`) };
      return;
    }
    const lock = this.deps.lock();
    if (lock.ms > 0) {
      const at = t + lock.ms + LOCK_MARGIN_MS;
      const secs = Math.ceil((at - t) / 1000);
      const label = lock.reason === 'troca' ? `Aguardando liberar a troca de hunt (${secs}s).` : `Aguardando fim do combate (${secs}s).`;
      this.status = { ...s, state: 'waiting', message: label, retryAt: at, updatedAt: t };
      return;
    }
    if (!this.deps.send(s.slug)) {
      this.status = { ...s, state: 'waiting', message: 'Conexão indisponível; tento de novo em instantes.', retryAt: t + 3000, updatedAt: t };
      return;
    }
    this.sentAt = t;
    this.status = { ...s, state: 'sent', message: `Enviado; aguardando o jogo confirmar ${s.slug}.`, retryAt: null, attempts: s.attempts + 1, updatedAt: t };
    this.deps.log('switch', `hunt.select → ${s.slug} (tentativa ${s.attempts + 1})`);
  }
}

/** URL do atalho oficial (aplicarAtalhosUrl): a página, ao receber o welcome, manda hunt.select. */
export function huntShortcutUrl(gameUrl: string, slug: string): string {
  return `${gameUrl.replace(/\/+$/, '')}/app?hunt=${encodeURIComponent(slug)}`;
}

export const HUNT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
