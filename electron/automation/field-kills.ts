import type { FieldLog } from '../../shared/types';
import { deathSide, type Dict } from '../pokeidle/protocol';

const validId = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const limit = 512;

export function readFieldLog(saved: FieldLog | undefined, now: number): FieldLog {
  const counts: Record<string, number> = {};
  for (const [id, count] of Object.entries(saved?.counts ?? {}).slice(-limit)) {
    if (validId(id) && Number.isSafeInteger(count) && count > 0) counts[id] = count;
  }
  return {
    since: saved && Number.isSafeInteger(saved.since) && saved.since > 0 && saved.since <= now ? saved.since : now,
    counts,
  };
}

// A battle packet only identifies the active Pokémon through the last state.
// Stop attributing kills after a faint until a new state confirms the active slot.
export class FieldCounter {
  private active: number | null = null;
  observe(id: unknown) {
    this.active = validId(id) ? Number(id) : null;
  }

  record(log: FieldLog, event: Dict): boolean {
    if (!this.active || event.k !== 'morte') return false;
    const side = deathSide(event);
    if (side === 'own') this.active = null;
    if (side !== 'wild' || event.quem !== 'selvagem' || !this.active) return false;
    const counts = log.counts;
    if (!(this.active in counts) && Object.keys(counts).length >= limit) return false;
    counts[this.active] = (counts[this.active] ?? 0) + 1;
    return true;
  }
}
