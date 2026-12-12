// Limite central de envio por conexão: tudo o que sai pelo WebSocket passa por aqui (o gate.ts limita por ação
// automática; isto é o teto do socket). Dois baldes, leitura (consultas de mercado, ranking...) a 2/s e escrita a
// 1/s com rajada de 3. Cada aviso de excesso do servidor ("Devagar aí — muitas mensagens") corta as duas taxas pela
// metade (piso de 1 leitura a cada 8 s e 1 escrita a cada 4 s); 3 min sem aviso, elas sobem 25% por minuto até o
// teto. Ideia do pokeidle-piloto e do recuo do bot-pokeidle-rust, reimplementada. Puro: sem Electron.

export type Bucket = 'read' | 'write';

/** Mensagens que só consultam (não mudam nada na conta). */
const READ_RE = /^(market\.(itens|item|listar|historico|historicoCompras|historicoGlobal|meus|cotarLote|favoritos|especies|medias)|ranking\.|guild\.info|pvp\.info|ginasio\.info|orbs\.painel|amigos\.info)/;
/** Fora do limite: manter a conexão viva não pode esperar na fila. */
const UNLIMITED = new Set(['ping', 'hello']);

export const bucketOf = (t: string): Bucket | null => (UNLIMITED.has(t) ? null : READ_RE.test(t) ? 'read' : 'write');

export const RATE_MAX: Record<Bucket, number> = { read: 2, write: 1 };
export const RATE_MIN: Record<Bucket, number> = { read: 0.125, write: 0.25 };
export const BURST: Record<Bucket, number> = { read: 2, write: 3 };
/** Sem aviso por esse tempo, a taxa começa a subir (25% a cada RECOVER_STEP_MS). */
export const RECOVER_AFTER_MS = 3 * 60_000;
export const RECOVER_STEP_MS = 60_000;
/** Avisos dentro dessa janela são a mesma rajada. */
export const COMPLAINT_DEDUP_MS = 2_000;

/** O texto do aviso do servidor de excesso de mensagens. */
export const isFloodWarning = (text: string): boolean => /devagar a[ií]|muitas mensagens|too many messages|slow down/i.test(text);

interface State { rate: number; tokens: number; at: number }

export class SendThrottle {
  private b: Record<Bucket, State>;
  private lastComplaint = -Infinity;
  private lastRecover = 0;
  complaints = 0;

  constructor(now: number) {
    this.b = {
      read: { rate: RATE_MAX.read, tokens: BURST.read, at: now },
      write: { rate: RATE_MAX.write, tokens: BURST.write, at: now },
    };
  }

  private refill(k: Bucket, now: number): State {
    const s = this.b[k];
    s.tokens = Math.min(BURST[k], s.tokens + (Math.max(0, now - s.at) / 1000) * s.rate);
    s.at = now;
    return s;
  }

  rate(k: Bucket): number { return this.b[k].rate; }

  /** ms até poder mandar uma mensagem desse balde (0 = já). */
  waitMs(k: Bucket, now: number): number {
    this.recover(now);
    const s = this.refill(k, now);
    return s.tokens >= 1 ? 0 : Math.ceil(((1 - s.tokens) / s.rate) * 1000);
  }

  /** Gasta a ficha da mensagem que saiu. */
  take(k: Bucket, now: number): void {
    const s = this.refill(k, now);
    s.tokens -= 1;
  }

  /** Aviso de excesso do servidor: corta as taxas pela metade. Retorna false se foi a mesma rajada. */
  complain(now: number): boolean {
    if (now - this.lastComplaint < COMPLAINT_DEDUP_MS) return false;
    this.lastComplaint = now;
    this.complaints++;
    for (const k of ['read', 'write'] as Bucket[]) {
      const s = this.refill(k, now);
      s.rate = Math.max(RATE_MIN[k], s.rate / 2);
      s.tokens = Math.min(s.tokens, 0);
    }
    return true;
  }

  /** Sobe 25% por minuto depois de 3 min sem aviso. */
  private recover(now: number): void {
    if (now - this.lastComplaint < RECOVER_AFTER_MS || now - this.lastRecover < RECOVER_STEP_MS) return;
    this.lastRecover = now;
    for (const k of ['read', 'write'] as Bucket[]) {
      const s = this.refill(k, now);
      s.rate = Math.min(RATE_MAX[k], s.rate * 1.25);
    }
  }
}
