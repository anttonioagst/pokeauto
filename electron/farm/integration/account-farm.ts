// F6 · One farm reading per account: F2 recorder + read-only trail, F3/F4/F5 view parts, persistence and reset.
//
// Ownership:
//  - the trail is attached to the account's socket through `tapWire` (read-only). Socket generations restart at 1
//    with every new client, so they are lifted here into one increasing sequence per account: a late packet from a
//    replaced client can never look newer than the live one, and the old tap is detached before the new one exists;
//  - the recorder's clock is the runtime clock; the server clock (skew) only feeds projections and boss keys;
//  - history is written to the record on its own cadence (grouped) and on flush (app close), never per kill;
//  - the view is rebuilt on its own cadence (or right after a reset/mode change), so ticks reuse the same object and
//    the state pusher sends nothing for the farm in between. Only summaries reach the renderer, never the full history.
import { FARM_LIMITS, FARM_SCHEMA_VERSION } from '../../../shared/farm';
import type {
  FarmClock, FarmCurrent, FarmHistoryV1, FarmReadingsForEngine, FarmSegment, FarmView, FarmVisitSummary, ReadingUnit,
  ResetMeasurementResult,
} from '../../../shared/farm';
import { measured, unavailable } from '../../../shared/farm';
import type { WsWireEntry } from '../../pokeidle/protocol';
import { priceBattleUseByKind } from '../../autopilot/farm-policy';
import { createFarmRecorder, FarmNormalizer, FarmTrail, type AccountFarmRecorder, type MeasurementEvent, type TrailOrigin } from '../measurement';
import { EMPTY_EXTRAS, type FarmExtras, type FarmExtrasInput } from './extras';
import { fitHistory, sanitizeFarmHistory } from './history';

/** History written to the record at most this often while measuring. */
export const FARM_PERSIST_MS = 60_000;
/** View rebuilt at most this often (reset, mode change and connection changes rebuild at once). */
export const FARM_VIEW_MS = 5_000;
/** Visit summaries handed to the renderer. */
export const FARM_VIEW_SUMMARIES = 8;

export interface FarmWireSource { tapWire(cb: (entry: Readonly<WsWireEntry>) => void): () => void }

export interface AccountFarmDeps {
  accountId: string;
  clock: FarmClock;
  /** Shop prices per family: ball ids and item ids are separate spaces in the shop. */
  shopPrices(): { ball: Record<number, number | null>; item: Record<number, number | null> };
  /** Stored history (record.farmHistory); sanitized here. */
  load(): unknown;
  /** Writes the record field and asks for a grouped save. May throw (disk); the farm retries on the next cadence. */
  save(history: FarmHistoryV1): void;
  /** Server echo of the Outland tier (F3 engine.onOutlandTier). */
  onTier?(tier: number | null): void;
  isOutlandHunt?(slug: string): boolean;
  /** View parts from F3/F4/F5; omitted = measurement only. */
  extras?(base: Pick<FarmExtrasInput, 'current' | 'history' | 'now'>): FarmExtras;
  /** Legacy data (huntMemory) exists: the empty state says 'legacy' instead of 'unavailable'. */
  hasLegacy?(): boolean;
  /** Prices capability (rules + market extension on). */
  pricesEnabled?(): boolean;
  log?(type: string, data: Record<string, unknown>): void;
}

type Link = 'light' | 'visual' | 'off';

export class AccountFarm {
  readonly recorder: AccountFarmRecorder;
  private readonly trail: FarmTrail;
  private untap: (() => void) | null = null;
  private unsubscribe: () => void;
  /** Lifted generation: base of the attached client and highest seen. */
  private genBase = 0;
  private genSeen = 0;
  private link: Link = 'off';
  private dirty = false;
  private savedAt = -Infinity;
  private saveFailures = 0;
  private cached: FarmView | null = null;
  private builtAt = -Infinity;
  private snapshots = 0;
  private resetting = false;
  private disposed = false;
  private seq = 0;
  private lastTier: number | null | undefined;
  private currentCache: { at: number; current: FarmCurrent | null; segments: readonly FarmSegment[] } | null = null;

  constructor(private readonly deps: AccountFarmDeps) {
    this.trail = new FarmTrail(new FarmNormalizer(deps.isOutlandHunt));
    let ball: Record<number, number | null> = {};
    let item: Record<number, number | null> = {};
    this.recorder = createFarmRecorder({
      clock: deps.clock,
      accountId: deps.accountId,
      // The recorder hands one price map; balls and items are priced each with their own map (F3 proposal).
      priceBattleUse: (input) => priceBattleUseByKind({ balls: input.balls, potions: input.potions, revives: input.revives }, ball, item),
    }, {
      shopPrices: () => {
        const p = deps.shopPrices();
        ball = p.ball;
        item = p.item;
        return {};
      },
    });
    const restored = sanitizeFarmHistory(deps.load(), deps.accountId);
    if (restored) this.recorder.restore(restored);
    this.unsubscribe = this.trail.subscribe((events, origin) => this.onEvents(events, origin));
  }

  // ── Socket ─────────────────────────────────────────────────────────────────────────────────────

  /** Attach to a new client (light mode). The previous tap, if any, is detached first. */
  attach(client: Partial<FarmWireSource>): void {
    if (this.disposed) return;
    this.detach();
    // A client without the tap (older double) simply yields no reading; it is never an error for the account.
    if (typeof client.tapWire !== 'function') return;
    this.genBase = this.genSeen;
    this.link = 'light';
    this.untap = client.tapWire((entry) => {
      const generation = this.genBase + Math.max(0, entry.generation);
      if (generation > this.genSeen) this.genSeen = generation;
      this.trail.push({ ...entry, generation });
    });
    this.invalidate();
  }

  /** Detach the current tap (stopClient). Its last 'disconnected' entry must be pushed before calling this. */
  detach(): void {
    this.untap?.();
    this.untap = null;
    if (this.link === 'light') this.link = 'off';
    this.invalidate();
  }

  /** Visual mode: no socket, no injection; the view keeps the last snapshot marked stale. */
  setVisual(visual: boolean): void {
    if (visual) { this.detach(); this.link = 'visual'; }
    else if (this.link === 'visual') this.link = 'off';
    this.invalidate();
  }

  /** Autopilot mode changed: the reading pauses until combat resumes on the same route (or a new arrival). */
  modeChanged(): void {
    if (this.disposed) return;
    const now = this.deps.clock.now();
    this.recorder.ingest([{ kind: 'interrupt', why: 'mode-change', id: `f6-mode-${++this.seq}`, receivedAt: now, order: 0, generation: this.genSeen }]);
    this.dirty = true;
    this.invalidate();
  }

  private onEvents(events: readonly MeasurementEvent[], origin: TrailOrigin): void {
    if (this.disposed) return;
    this.recorder.ingest(events);
    this.dirty = true;
    for (const e of events) {
      if (e.kind !== 'arrival-confirmed') continue;
      // Echo only: the tier the server applied. A sent tier is never confirmation.
      const tier = (this.deps.isOutlandHunt?.(e.slug) || /^outland/i.test(e.slug)) && origin.confirmation !== 'none' ? e.tier ?? null : null;
      if (tier !== this.lastTier) { this.lastTier = tier; try { this.deps.onTier?.(tier); } catch { /* engine fault stays out of measurement */ } }
    }
  }

  // ── Tick, persistence ──────────────────────────────────────────────────────────────────────────

  tick(now: number = this.deps.clock.now()): void {
    if (this.disposed) return;
    if (this.link === 'light') this.recorder.checkpoint();
    if (this.dirty && now - this.savedAt >= FARM_PERSIST_MS) this.persist(now);
  }

  /** Writes now if anything changed (app close, account removal). */
  flush(): void {
    if (this.dirty && !this.disposed) this.persist(this.deps.clock.now());
  }

  private persist(now: number): void {
    const history = fitHistory(this.recorder.snapshot().history);
    try {
      this.deps.save(history);
      this.dirty = false;
      this.savedAt = now;
      this.saveFailures = 0;
    } catch (e) {
      // Disk or validation failure: keep measuring and keep the data dirty; retry on the next cadence.
      this.savedAt = now;
      this.saveFailures++;
      this.deps.log?.('farm_persist_failed', { account: this.deps.accountId, failures: this.saveFailures, error: e instanceof Error ? e.name : 'unknown' });
    }
  }

  // ── Reset (narrow IPC) ─────────────────────────────────────────────────────────────────────────

  reset(expectedVisitId: string): ResetMeasurementResult {
    if (this.disposed) return { ok: false, error: 'unknown-account' };
    if (this.resetting) return { ok: false, error: 'busy' };
    if (this.link !== 'light') return { ok: false, error: 'no-active-reading' };
    this.resetting = true;
    try {
      const r = this.recorder.reset(expectedVisitId);
      if (r.ok) { this.dirty = true; this.invalidate(); }
      return r;
    } finally { this.resetting = false; }
  }

  // ── Engine readings ────────────────────────────────────────────────────────────────────────────

  /** Only a live, running, compatible reading of that very route; short samples and suspended readings never. */
  readings(): FarmReadingsForEngine {
    return {
      previousVisits: () => this.currentCache?.segments ?? [],
      liveVisit: () => {
        if (this.link !== 'light' || this.disposed) return null;
        const d = this.recorder.diagnostics();
        if (d.suspended !== null || d.recovering || d.visitId === null) return null;
        const c = this.liveCurrent(this.deps.clock.now());
        return c?.visitId === d.visitId ? c : null;
      },
      current: (slug) => {
        if (this.link !== 'light' || this.disposed) return null;
        const d = this.recorder.diagnostics();
        if (d.suspended !== null || d.visitId === null) return null;
        const c = this.liveCurrent(this.deps.clock.now());
        if (!c || c.slug !== slug || c.visitId !== d.visitId || c.shortSample) return null;
        return { xpPerHour: c.xpPerHour, netXpPerHour: c.netXpPerHour, goldPerHour: c.goldPerHour, netGoldPerHour: c.netGoldPerHour, killsPerHour: c.killsPerHour, shortSample: c.shortSample };
      },
    };
  }

  /**
   * Current reading for the engine, cached on the view cadence. It never builds the view: the view asks the engine
   * for its decision, and the decision asks for readings (no snapshot ↔ ranking recursion).
   */
  private liveCurrent(now: number): FarmCurrent | null {
    if (!this.currentCache || now - this.currentCache.at >= FARM_VIEW_MS || now < this.currentCache.at) {
      const snap = this.recorder.snapshot();
      this.currentCache = { at: now, current: snap.current, segments: snap.history.segments };
    }
    return this.currentCache.current;
  }

  // ── View ───────────────────────────────────────────────────────────────────────────────────────

  invalidate(): void { this.builtAt = -Infinity; this.currentCache = null; }

  /** Number of view rebuilds (snapshot frequency measurement). */
  get rebuilds(): number { return this.snapshots; }

  view(now: number = this.deps.clock.now()): FarmView {
    if (this.cached && now - this.builtAt < FARM_VIEW_MS) return this.cached;
    this.cached = this.build(now);
    this.builtAt = now;
    this.snapshots++;
    return this.cached;
  }

  private build(now: number): FarmView {
    const live = this.link === 'light';
    const snap = this.recorder.snapshot();
    if (live) this.currentCache = { at: now, current: snap.current, segments: snap.history.segments };
    const prev = this.cached;
    let current: FarmCurrent | null = live ? snap.current : null;
    let stale = false;
    let asOf: number | null = live ? now : null;
    if (!live) {
      // Visual or disconnected: the last live reading, marked, never a new one.
      current = prev?.current ?? null;
      asOf = prev?.asOf ?? (snap.history.segments.length ? snap.history.updatedAt : null);
      stale = current !== null || snap.history.segments.length > 0;
    }
    let extras: FarmExtras = EMPTY_EXTRAS;
    if (this.deps.extras) {
      try { extras = this.deps.extras({ current, history: snap.history, now }); } catch { extras = EMPTY_EXTRAS; }
    }
    if (!live && prev) extras = { ...extras, decision: prev.decision, tier: prev.tier };
    const segments = snap.history.segments.filter((s) => s.endedAt !== null);
    const view: FarmView = {
      v: FARM_SCHEMA_VERSION,
      availability: this.availability(live, current, segments.length),
      asOf,
      stale,
      current,
      history: { segments: segments.length, summaries: summarize(segments, snap.history.summaries) },
      comparisons: snap.comparisons,
      decision: extras.decision,
      tier: extras.tier,
      shiny: extras.shiny,
      projections: extras.projections,
      prices: extras.prices,
      boss: extras.boss,
      reserves: extras.reserves,
      upgrades: extras.upgrades,
      capabilities: { reset: live && current !== null, objectiveDrops: true, shinyTarget: true, prices: !!this.deps.pricesEnabled?.() },
    };
    return fitView(view);
  }

  private availability(live: boolean, current: FarmCurrent | null, closed: number): FarmView['availability'] {
    if (!live) return 'unavailable';
    if (!current) return closed ? 'partial' : this.deps.hasLegacy?.() ? 'legacy' : 'warming';
    if (current.shortSample) return 'warming';
    const rs = [current.xpPerHour, current.goldPerHour, current.killsPerHour, current.netGoldPerHour];
    return rs.some((r) => r.status === 'partial' || r.status === 'unavailable') ? 'partial' : 'ready';
  }

  dispose(): void {
    if (this.disposed) return;
    this.flush();
    this.detach();
    this.unsubscribe();
    this.disposed = true;
  }

  /** Test/diagnostic counters. */
  get stats(): { listeners: boolean; genSeen: number; dirty: boolean; saveFailures: number; link: Link } {
    return { listeners: this.untap !== null, genSeen: this.genSeen, dirty: this.dirty, saveFailures: this.saveFailures, link: this.link };
  }
}

const HOUR = 3_600_000;

/** Last visits for the renderer: closed segments grouped by visit, then the older stored summaries. */
export function summarize(segments: readonly FarmSegment[], older: readonly FarmVisitSummary[]): FarmVisitSummary[] {
  const byVisit = new Map<string, FarmSegment[]>();
  for (const s of segments) byVisit.set(s.visitId, [...(byVisit.get(s.visitId) ?? []), s]);
  const rate = (total: number | null, ms: number, unit: ReadingUnit) =>
    total === null || ms <= 0 ? unavailable(unit, 'not-observed') : measured(total / ms * HOUR, unit, 'derived');
  const recent: FarmVisitSummary[] = [...byVisit.entries()].map(([visitId, segs]) => {
    const activeMs = segs.reduce((n, s) => n + s.activeMs, 0);
    const sum = (pick: (s: FarmSegment) => number | null) => {
      let total = 0;
      for (const s of segs) { const v = pick(s); if (v === null) return null; total += v; }
      return total;
    };
    const net = segs.at(-1)!.checkpoints.find((c) => c.atActiveMin === 30)?.rates.netGoldPerHour ?? unavailable('gold/h', 'no-checkpoint');
    return {
      visitId, slug: segs[0].context.slug, startedAt: segs[0].startedAt, endedAt: Math.max(...segs.map((s) => s.endedAt ?? s.startedAt)),
      activeMs, segments: segs.length, xpPerHour: rate(sum((s) => s.xp.trainer.value), activeMs, 'xp/h'), netGoldPerHour: net,
      killsPerHour: rate(sum((s) => s.kills.value), activeMs, 'kills/h'),
    };
  });
  return [...older, ...recent].sort((a, b) => a.endedAt - b.endedAt).slice(-FARM_VIEW_SUMMARIES);
}

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

/** Byte ceiling of the view: optional lists shrink first; the reading itself is never dropped. */
export function fitView(view: FarmView): FarmView {
  if (bytes(view) <= FARM_LIMITS.maxFarmViewBytes) return view;
  const v: FarmView = { ...view };
  const shrink: (() => boolean)[] = [
    () => { if (v.prices.length) { v.prices = v.prices.slice(0, Math.floor(v.prices.length / 2)); return true; } return false; },
    () => { if (v.projections.length) { v.projections = v.projections.slice(0, Math.floor(v.projections.length / 2)); return true; } return false; },
    () => { if (v.boss.length) { v.boss = v.boss.slice(0, Math.floor(v.boss.length / 2)); return true; } return false; },
    () => { if (v.decision && v.decision.rows.length > 3) { v.decision = { ...v.decision, rows: v.decision.rows.slice(0, 3) }; return true; } return false; },
    () => { if (v.history.summaries.length > 2) { v.history = { ...v.history, summaries: v.history.summaries.slice(-2) }; return true; } return false; },
    () => { if (v.upgrades.length) { v.upgrades = []; return true; } return false; },
  ];
  for (const step of shrink) {
    while (bytes(v) > FARM_LIMITS.maxFarmViewBytes && step()) { /* shrink */ }
    if (bytes(v) <= FARM_LIMITS.maxFarmViewBytes) break;
  }
  return v;
}
