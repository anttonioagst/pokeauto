// Trilha somente leitura (F2 → F6): socket → normalizador → assinantes, na ordem original do WS.
// Não reemite `batalha` para o app: só quem assina aqui recebe eventos normalizados, congelados.
import type { FarmEvent, FarmEventTrail } from '../../../shared/farm';
import type { WsWireEntry } from '../../pokeidle/protocol';
import type { MeasurementEvent } from './events';
import { FarmNormalizer, batchFromWire } from './normalize';

export type TrailOrigin = { batchId: string | number | null; confirmation: 'echo' | 'state' | 'none' };
export type TrailListener = (events: readonly MeasurementEvent[], origin: TrailOrigin) => void;

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}

const CONTRACT_KINDS = new Set<string>(['arrival-confirmed', 'state', 'combat', 'move', 'interrupt', 'reset']);

/**
 * A trilha entrega `MeasurementEvent` (contrato + uso e contador locais). `contract()` devolve a vista com só os
 * tipos de FarmEvent de F1, para consumidor que não conhece a extensão.
 */
export class FarmTrail {
  private readonly listeners = new Set<TrailListener>();
  private faults = 0;

  constructor(private readonly normalizer: FarmNormalizer = new FarmNormalizer()) {}

  /** Uma entrada do ws-client (tapWire). Devolve os eventos que saíram dela, já congelados. */
  push(entry: Readonly<WsWireEntry>): readonly MeasurementEvent[] {
    const batch = batchFromWire(entry);
    const events = deepFreeze(this.normalizer.normalize(batch));
    if (!events.length) return events;
    const arrival = events.find((e) => e.kind === 'arrival-confirmed');
    const origin: TrailOrigin = Object.freeze({
      batchId: batch.batchId ?? null,
      confirmation: !arrival || arrival.kind !== 'arrival-confirmed' ? 'none' : arrival.origin === 'echo' ? 'echo' : 'state',
    });
    for (const cb of [...this.listeners]) {
      try { cb(events, origin); } catch { this.faults++; }
    }
    return events;
  }

  subscribe(cb: TrailListener): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  contract(): FarmEventTrail {
    return {
      subscribe: (cb) => this.subscribe((events, origin) => {
        const only = events.filter((e): e is FarmEvent => CONTRACT_KINDS.has(e.kind));
        if (only.length) cb(only, origin);
      }),
    };
  }

  /** Assinantes que lançaram exceção (não interrompem os demais). */
  get faultCount(): number { return this.faults; }
}

/** Liga a trilha ao socket. Devolve a função que desliga (dispose da conta, troca de cliente). */
export function attachTrail(client: { tapWire(cb: (entry: Readonly<WsWireEntry>) => void): () => void }, trail: FarmTrail): () => void {
  return client.tapWire((entry) => { trail.push(entry); });
}
