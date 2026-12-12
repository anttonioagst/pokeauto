import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { applyDelta, type StateDelta } from '../../electron/state-push';
import type { LivePlatform, PokeautoApi, Snapshot } from '../../shared/types';

// One subscription per window, shared by every hook. Deltas keep unchanged subtrees by reference, so a
// selector only re-renders its component when its own slice changes. A tick (main saw no change) bumps
// `ticks` without touching the snapshot: only whole-snapshot consumers (`useSnapshot`) re-render on it,
// because their clocks and countdowns read Date.now() during render.
type StateApi = Pick<PokeautoApi, 'getState' | 'onState'> & Partial<Pick<PokeautoApi, 'onTick'>> & {
  subscribeState?: (full: (state: Snapshot) => void, patch: (delta: StateDelta) => void) => () => void;
};

export interface SnapshotStore {
  subscribe(notify: () => void): () => void;
  current(): Snapshot | null;
  ticks(): number;
}

export function createSnapshotStore(api: () => StateApi): SnapshotStore {
  let current: Snapshot | null = null;
  let ticks = 0;
  const subscribers = new Set<() => void>();
  let disconnect: (() => void) | undefined;

  function connect() {
    const source = api();
    let alive = true;
    const notify = () => { for (const cb of subscribers) cb(); };
    const publish = (state: Snapshot) => {
      if (!alive) return;
      current = state;
      notify();
    };
    const resync = () => {
      void source.getState().then(publish).catch(() => { /* AppLoading offers reload after 10s. */ });
    };
    const patch = (delta: StateDelta) => {
      if (!current) return;
      try { publish(applyDelta(current, delta)); } catch { resync(); }
    };
    const off = source.subscribeState ? source.subscribeState(publish, patch) : source.onState(publish);
    const offTick = source.onTick?.(() => { if (alive && current) { ticks++; notify(); } });
    if (!current) void source.getState().then(state => { if (!current) publish(state); })
      .catch(() => { /* AppLoading offers reload after 10s. */ });
    return () => { alive = false; off(); offTick?.(); current = null; };
  }

  return {
    subscribe(notify) {
      subscribers.add(notify);
      if (subscribers.size === 1) disconnect = connect();
      return () => {
        subscribers.delete(notify);
        if (!subscribers.size) { disconnect?.(); disconnect = undefined; }
      };
    },
    current: () => current,
    ticks: () => ticks,
  };
}

/** Getter for useSyncExternalStore: recomputes only on a new snapshot and keeps the old value while `equal`. */
export function selectorGetter<T>(store: SnapshotStore, select: (snap: Snapshot) => T, equal: (a: T, b: T) => boolean = Object.is) {
  let source: Snapshot | null = null;
  let result: T | null = null;
  return (): T | null => {
    const snap = store.current();
    if (!snap) return null;
    if (source !== snap) {
      const next = select(snap);
      if (result === null || !equal(result, next)) result = next;
      source = snap;
    }
    return result;
  };
}

/** Getter for the whole snapshot: a new root on every change and every tick (children keep their references). */
export function rootGetter(store: SnapshotStore) {
  let source: Snapshot | null = null;
  let tick = -1;
  let result: Snapshot | null = null;
  return (): Snapshot | null => {
    const snap = store.current();
    if (source !== snap || (snap && tick !== store.ticks())) {
      source = snap;
      tick = store.ticks();
      result = snap && { ...snap };
    }
    return result;
  };
}

const store = createSnapshotStore(() => window.pokeauto as StateApi);
const serverSnapshot = () => null;

/** Re-renders only when the selected value changes (by `equal`); ticks never reach it. */
export function useSnapshotSelector<T>(select: (snap: Snapshot) => T, equal: (a: T, b: T) => boolean = Object.is): T | null {
  const get = useMemo(() => selectorGetter(store, select, equal), [select, equal]);
  return useSyncExternalStore(store.subscribe, get, serverSnapshot);
}

/** Whole snapshot, as before the delta transport: re-renders on every change and every tick. */
export function useSnapshot(): Snapshot | null {
  const get = useMemo(() => rootGetter(store), []);
  return useSyncExternalStore(store.subscribe, get, serverSnapshot);
}

export function useAccountSnapshot(id: string) {
  return useSnapshotSelector(useCallback((s: Snapshot) => s.accounts.find(a => a.id === id), [id]));
}
export function usePlatformSnapshot(platform: LivePlatform) {
  return useSnapshotSelector(useCallback((s: Snapshot) => s.lives.platforms[platform], [platform]));
}

export const fmt = (n: number) => n.toLocaleString('pt-BR');
export const fmtCompact = (n: number) => new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
};
export const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtMb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`);
