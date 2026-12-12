import { isDeepStrictEqual as equal } from 'node:util';
import { CAMPOS_AUTO_SET, pacoteAutoSet } from '../automation/game-rules';
import type { Dict } from '../pokeidle/protocol';
import type { Owner } from './commands';

interface Intent { before: unknown; value: unknown; owner: Owner; expires: number; context: string }

/** How long a deferred intent or an unconfirmed packet stays valid. */
export const VIP_INTENT_MS = 8_000;
export const VIP_FLIGHT_MS = 12_000;

/** Producers send full snapshots. Keep only their changes, never replay a
 * snapshot over a newer echo or a manual change. */
export class VipUpdates {
  private waiting = new Map<string, Intent>();
  private flight?: { owner: Owner; patch: Dict; at: number; base: Dict };

  submit(owner: Owner, packet: Dict, state: Dict, now: number, context: string, send: (msg: Dict) => boolean) {
    this.expire(now);
    const patch: Dict = {};
    for (const key of CAMPOS_AUTO_SET) {
      if (!Object.hasOwn(packet, key) || equal(state[key], packet[key])) continue;
      patch[key] = packet[key];
    }
    if (!Object.keys(patch).length) return false;
    if (this.flight) {
      for (const [key, value] of Object.entries(patch)) {
        if (Object.hasOwn(this.flight.patch, key)) continue;
        const existing = this.waiting.get(key);
        if (existing?.owner === 'routines' && owner !== 'routines') continue;
        this.waiting.set(key, { before: state[key], value, owner, expires: now + VIP_INTENT_MS, context });
      }
      // No producer starts a confirmation timer for deferred work.
      return false;
    }
    if (!send(pacoteAutoSet(state, patch))) return false;
    this.flight = { owner, patch, at: now, base: state };
    return true;
  }

  observe(state: Dict, now: number): Owner | undefined {
    const f = this.flight;
    if (!f) return;
    if (Object.entries(f.patch).every(([key, value]) => equal(state[key], value))) {
      this.flight = undefined;
      return f.owner;
    }
    // A new automation snapshot that still lacks our fields means the packet was not applied.
    if (now - f.at >= VIP_FLIGHT_MS && state !== f.base) this.reject();
  }

  /** In flight with no echo at all (no VIP, silent drop): release after the deadline so the slot never sticks. */
  expire(now: number) {
    if (this.flight && now - this.flight.at >= VIP_FLIGHT_MS) this.reject();
  }

  flush(state: Dict, now: number, context: string, send: (packet: Dict) => boolean) {
    this.expire(now);
    if (this.flight || !this.waiting.size) return;
    const patch: Dict = {};
    for (const [key, intent] of this.waiting) {
      if (intent.context === context && now < intent.expires && equal(state[key], intent.before)) patch[key] = intent.value;
    }
    this.waiting.clear();
    if (Object.keys(patch).length) send(pacoteAutoSet(state, patch));
  }

  reject() {
    this.flight = undefined;
    this.waiting.clear();
  }
}
