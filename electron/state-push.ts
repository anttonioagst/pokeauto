export const STATE_UPDATE = 'state:update';
export const STATE_TICK = 'state:tick';
export const STATE_DELTA = 'state:delta';

export interface StateSink { send(channel: string, ...args: unknown[]): void }

// Snapshots are plain records and arrays. A tuple replaces a subtree, including
// undefined. A record patches existing children only, never arbitrary new keys.
export type StateDelta = [unknown] | { [key: string]: StateDelta };

export function applyDelta<T>(base: T, delta: StateDelta): T {
  if (Array.isArray(delta)) return delta[0] as T;
  const next = (Array.isArray(base) ? base.slice() : { ...base }) as Record<string, unknown>;
  for (const key of Object.keys(delta)) {
    if (!Object.hasOwn(next, key)) throw new Error('Invalid snapshot delta');
    next[key] = applyDelta(next[key], delta[key]);
  }
  return next as T;
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? 'null');
interface SizeChange { bytes: number }

function diff(before: unknown, after: unknown, size: SizeChange): StateDelta | undefined {
  if (Object.is(before, after)) return;
  if (before && after && typeof before === 'object' && typeof after === 'object'
    && Array.isArray(before) === Array.isArray(after)) {
    const a = before as Record<string, unknown>;
    const b = after as Record<string, unknown>;
    const keys = Object.keys(b);
    // Replace on shape changes, including deletion of optional fields. This
    // keeps the wire format small and handles undefined without JSON round trips.
    if (keys.length === Object.keys(a).length && keys.every(k => Object.hasOwn(a, k)
      && (a[k] === undefined) === (b[k] === undefined))) {
      let changes: Record<string, StateDelta> | undefined;
      for (const k of keys) {
        const child = diff(a[k], b[k], size);
        if (child) (changes ??= Object.create(null))[k] = child;
      }
      return changes;
    }
  }
  size.bytes += bytes(after) - bytes(before);
  // The runtime mutates some histories in place. Never retain its references.
  return [structuredClone(after)];
}

const counters = () => ({ full: 0, deltas: 0, ticks: 0, bytesSent: 0, bytesSaved: 0, encodeMs: 0 });

export class StatePusher {
  private last: unknown;
  private size = 0;
  private versions = new WeakMap<StateSink, number>();
  private version = 0;
  readonly stats = counters();

  push(snap: unknown, sinks: StateSink[]): 'full' | 'tick' | 'delta' {
    const start = performance.now();
    const size = { bytes: this.size };
    const delta = this.version ? diff(this.last, snap, size) : undefined;
    const deltaBytes = delta ? bytes(delta) : 0;
    const previous = this.version;
    if (!previous) {
      this.last = structuredClone(snap);
      size.bytes = bytes(snap);
    } else if (delta) {
      this.last = applyDelta(this.last, delta);
    }
    this.size = size.bytes;
    if (!previous || delta) this.version++;
    this.stats.encodeMs += performance.now() - start;

    // IPC is ordered per WebContents. A new or skipped window needs a full
    // baseline. Legacy non-Snapshot callers use a single broadcast stream.
    const windowed = !!snap && typeof snap === 'object' && 'lives' in snap;
    const sent = new Set<'full' | 'tick' | 'delta'>();
    for (const sink of sinks) {
      let cost = 0;
      if (!previous || (windowed && this.versions.get(sink) !== previous) || (!windowed && delta) || deltaBytes >= this.size) {
        sink.send(STATE_UPDATE, snap);
        sent.add('full');
        cost = this.size;
      } else if (delta) {
        sink.send(STATE_DELTA, delta);
        sent.add('delta');
        cost = deltaBytes;
      } else {
        sink.send(STATE_TICK);
        sent.add('tick');
      }
      this.versions.set(sink, this.version);
      this.stats.bytesSent += cost;
      this.stats.bytesSaved += this.size - cost;
    }
    if (sent.has('tick')) this.stats.ticks++;
    if (sent.has('full')) this.stats.full++;
    if (sent.has('delta')) this.stats.deltas++;
    return sent.has('full') ? 'full' : sent.has('delta') ? 'delta' : 'tick';
  }

  invalidate(): void {
    this.version = 0;
    this.versions = new WeakMap();
  }

  takeStats(): StatePusher['stats'] {
    const out = { ...this.stats };
    Object.assign(this.stats, counters());
    return out;
  }
}
