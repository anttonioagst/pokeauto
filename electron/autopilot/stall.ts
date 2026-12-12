// Batalha parada: antes só havia o alerta ("sem eventos de batalha há X min", 49× no log de 11/12). Agora há uma
// escada de recuperação, como os outros clientes fazem (PokeIdle-Autopilot: 3 min sem XP leva a outra hunt e
// depois a recarregar): 3 min sem XP → troca de hunt (a parada vai para a quarentena); mais 3 min sem XP →
// reconecta; mais 3 min → desiste e só alerta até o XP voltar. No máximo 3 recuperações por hora, para não entrar
// em loop de troca e reconexão. Puro: sem Electron.

export const STALL_SWITCH_MS = 3 * 60_000;
export const STALL_RECONNECT_MS = 3 * 60_000;
export const STALL_MAX_PER_HOUR = 3;
/** Quanto tempo a hunt parada fica fora do ranking. */
export const STALL_QUARANTINE_MS = 15 * 60_000;

export interface StallInput {
  /** Último XP recebido (abate ou boss); null = nenhum desde que conectou. */
  lastXpAt: number | null;
  /** Quando a conexão atual ficou online. */
  onlineSince: number;
  /** Em hunt e livre para lutar (fora do Centro, sem pausa nem parada por segurança). */
  fighting: boolean;
  /** O Autopilot pode trocar de hunt (modo automático e fora da Outland). */
  canSwitch: boolean;
}

export type StallAction =
  | { kind: 'switch'; idleMs: number }
  | { kind: 'reconnect'; idleMs: number }
  | { kind: 'giveup'; idleMs: number; reason: string }
  | { kind: 'recovered'; afterMs: number };

export class StallGuard {
  /** 0 = nada feito; 1 = trocou de hunt; 2 = reconectou; 3 = desistiu (espera o XP voltar). */
  private step = 0;
  private lastActionAt = 0;
  private stallStartedAt: number | null = null;
  /** Contagem pausada (Centro, pausa) até aqui. */
  private pausedAt = 0;
  private actions: number[] = [];

  get stage(): number { return this.step; }

  reset(): void { this.step = 0; this.lastActionAt = 0; this.stallStartedAt = null; this.pausedAt = 0; }

  tick(now: number, s: StallInput): StallAction | null {
    const xpAt = s.lastXpAt ?? 0;
    if (this.step > 0 && xpAt > this.lastActionAt) {
      const afterMs = now - (this.stallStartedAt ?? now);
      this.reset();
      return { kind: 'recovered', afterMs };
    }
    if (!s.fighting) { this.pausedAt = now; return null; }
    if (this.step >= 3) return null;
    const since = Math.max(xpAt, s.onlineSince, this.lastActionAt, this.pausedAt);
    const idleMs = now - since;
    const wait = this.step === 0 ? STALL_SWITCH_MS : STALL_RECONNECT_MS;
    if (idleMs < wait) return null;
    if (this.step === 0) this.stallStartedAt = since;
    this.actions = this.actions.filter((t) => now - t < 3_600_000);
    const totalIdle = now - (this.stallStartedAt ?? since);
    if (this.step === 2 || this.actions.length >= STALL_MAX_PER_HOUR) {
      this.step = 3;
      this.lastActionAt = now;
      const reason = this.actions.length >= STALL_MAX_PER_HOUR ? `${STALL_MAX_PER_HOUR} recuperações na última hora` : 'trocar de hunt e reconectar não resolveram';
      return { kind: 'giveup', idleMs: totalIdle, reason };
    }
    this.actions.push(now);
    this.lastActionAt = now;
    if (this.step === 0 && s.canSwitch) { this.step = 1; return { kind: 'switch', idleMs: totalIdle }; }
    this.step = 2;
    return { kind: 'reconnect', idleMs: totalIdle };
  }
}
