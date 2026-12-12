import { ERROR_ATTRIBUTION_MS } from '../automation/gate';
import type { GameError } from '../pokeidle/hunt';
import type { Dict } from '../pokeidle/protocol';
import { bucketOf } from '../pokeidle/send-throttle';

export type Owner = 'vip' | 'engine' | 'manual' | 'routines' | 'sniper' | 'economy' | 'progression' | 'market' | 'central';
interface Command {
  owner: Owner;
  action: string;
  seq?: number;
  at: number;
  write: boolean;
  settled: boolean;
}

/** One untagged mutation at a time. Keep settled entries briefly as
 * tombstones so a delayed anonymous refusal cannot consume the next action. */
export class CommandBook {
  private recent: Command[] = [];
  private awaitingState = new Set<string>();

  private prune(now: number) {
    this.recent = this.recent.filter(c => now - c.at <= ERROR_ATTRIBUTION_MS);
  }

  dispatch(msg: Dict, owner: Owner, at: number, send: () => boolean): boolean {
    this.prune(at);
    const action = String(msg.t);
    const write = bucketOf(action) === 'write';
    const seq = typeof msg.seq === 'number' ? msg.seq : undefined;
    if (write && (this.awaitingState.has(action) ||
      this.recent.some(c => c.write && !c.settled && (seq === undefined || c.seq === undefined)))) return false;
    if (!send()) return false;
    this.recent.push({ owner, action, at, write, seq, settled: false });
    if (write) this.awaitingState.add(action);
    return true;
  }

  observedState() { this.awaitingState.clear(); }

  confirm(owner: Owner, action?: string) {
    for (const c of this.recent) {
      if (!c.settled && c.owner === owner && c.write && (!action || c.action === action)) {
        c.settled = true;
        this.awaitingState.delete(c.action);
      }
    }
  }

  refuse(err: GameError, now: number): Command | undefined {
    this.prune(now);
    const candidates = this.recent.filter(c => {
      if (err.seq !== undefined && err.seq !== c.seq) return false;
      if (err.action) return c.action === err.action;
      if (err.seq !== undefined) return true;
      if (err.chave === 'market.tipoInvalido') return c.action === 'market.historicoGlobal';
      if (err.chave === 'mapa.travaCombate') return c.action === 'hunt.select';
      const family = err.chave.split('.')[0];
      return !err.chave.includes('.') || c.action.startsWith(family + '.');
    });
    if (candidates.length !== 1 || candidates[0].settled) return;
    const match = candidates[0];
    match.settled = true;
    if (match.write) this.awaitingState.add(match.action);
    return match;
  }
}
