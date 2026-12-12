// FarmRecorder (F2): leitura por visita de UMA conta. Puro: sem Electron, sem socket, relógio injetado.
//
// Visita abre na chegada confirmada (A→B→A são três visitas). Segmento = mesma visita com condições equivalentes
// (indivíduo em campo, tier confirmado, boosts ativos, evento, sazonal, automação, equipe). Nível do treinador,
// duração restante de boost e mediana de XP NÃO segmentam.
//
// Suspensões (buraco de conexão, Centro, outra área, inatividade, troca de modo, contador que caiu) param o tempo
// ativo. Só a recuperação de um nocaute (wipe → Centro → volta) conta como perda atribuível, uma vez. Retomar exige
// chegada confirmada; inatividade, recuperação e troca de modo retomam também com combate observado na mesma rota.
//
// Contagem: evento manda; contador do estado só cobre o que o evento não trouxe (máximo dos dois, nunca a soma).
// Replay com identidade (id, ou geração+lote+posição) é rejeitado; sem identidade a leitura fica parcial.
// reset() não toca em histórico, memória Astra, benchmark, ledger, saldo nem proteções: só fecha esta leitura.
import { FARM_LIMITS, FARM_RULES_VERSION, measured, unavailable } from '../../../shared/farm';
import type {
  BattleUseCost, BossObservation, Counter, DropTally, FamilyCost, FarmCheckpoint, FarmComparison, FarmContext, FarmCurrent,
  FarmEvent, FarmHistoryV1, FarmRecorder, FarmRecorderDeps, FarmSegment, FarmVisitSummary, GapCode, ItemId, MemberXp, Money,
  ReadingUnit, Reading, ResetMeasurementResult, SegmentCloseReason, SegmentOpenReason,
} from '../../../shared/farm';
import { compareSegments } from './compare';
import {
  IDLE_GAP_MS, REPLAY_MEMORY, SHORT_SAMPLE_MS, WIPE_DEDUP_MS,
  type FarmCounterEvent, type FarmUseEvent, type MeasurementEvent, type UseFamily,
} from './events';

const HOUR = 3_600_000;
const MIN = 60_000;
/** Queda do XP do treinador até esse tempo depois do nocaute é a penalidade da morte, não contador que caiu. */
const DEATH_PENALTY_WINDOW_MS = 120_000;

export interface FarmRecorderOptions {
  /** Preço de loja por item (F6 lê do catálogo). Sem preço, o custo daquele item é desconhecido, nunca zero. */
  shopPrices?: () => Record<number, number | null>;
  idleGapMs?: number;
}

type SuspendWhy = 'disconnect' | 'center' | 'other-area' | 'idle' | 'mode-change' | 'counter-dropped' | 'recovery';

interface Tally {
  kills: number;
  deaths: number;
  wipes: number;
  captures: number;
  shinyCaughtEvents: number;
  shinySeenDelta: number | null;
  shinyCaughtDelta: number | null;
  shinyTargetUses: number;
  trainerXp: number;
  trainerXpMissing: number;
  activeXp: number;
  activeXpMissing: number;
  reserves: Map<number, MemberXp>;
  lostXp: number;
  lostXpUnknown: boolean;
  gold: number;
  goldMissing: number;
  uses: Record<UseFamily, Map<ItemId | -1, number>>;
  drops: Map<ItemId, number>;
  dropsOverflow: boolean;
  sales: Money;
  noIdentity: boolean;
  gaps: Set<GapCode>;
}

interface OpenSegment {
  visitId: string;
  segmentId: string;
  openReason: SegmentOpenReason;
  startedAt: number;
  context: FarmContext;
  key: string;
  activeMs: number;
  downtimeMs: number;
  accountedAt: number;
  lastEvidenceAt: number;
  checkpoints: FarmCheckpoint[];
  tally: Tally;
}

const newTally = (): Tally => ({
  kills: 0, deaths: 0, wipes: 0, captures: 0, shinyCaughtEvents: 0, shinySeenDelta: null, shinyCaughtDelta: null, shinyTargetUses: 0,
  trainerXp: 0, trainerXpMissing: 0, activeXp: 0, activeXpMissing: 0, reserves: new Map(), lostXp: 0, lostXpUnknown: false,
  gold: 0, goldMissing: 0, uses: { ball: new Map(), heal: new Map(), revive: new Map() }, drops: new Map(), dropsOverflow: false,
  sales: {}, noIdentity: false, gaps: new Set(),
});

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clip = (s: string) => s.slice(0, FARM_LIMITS.maxReasonChars);

/** Chave de segmentação: só o que muda a taxa por condição. Expiração e nível ficam de fora. */
export function contextKey(c: FarmContext): string {
  return JSON.stringify([
    c.active?.pokemonId ?? null, c.tier?.current ?? null, c.boosts.map((b) => b.id).sort(),
    c.seasonal?.effectId ?? null, [...c.automation].sort((a, b) => a.id.localeCompare(b.id)).map((a) => [a.id, a.on]),
    c.team.map((m) => [m.pokemonId, m.role, m.eligible]),
  ]);
}

function emptyContext(accountId: string): FarmContext {
  return { accountId, slug: null, area: null, trainerLevel: null, active: null, team: [], tier: null, boosts: [], seasonal: null, automation: [], ruleVersion: FARM_RULES_VERSION };
}

/** Taxa por hora sem arredondar. Total null = desconhecido; tempo zero = amostra sem base. */
function perHour(total: number | null, ms: number, unit: ReadingUnit, opts: { partial?: GapCode | null; short?: boolean; reason?: string; asOf?: number } = {}): Reading {
  if (total === null) return unavailable(unit, opts.partial ?? 'not-observed');
  if (ms <= 0) return unavailable(unit, 'short-sample');
  const extra: Partial<Reading> = { version: FARM_RULES_VERSION };
  if (opts.partial) { extra.status = 'partial'; extra.gap = opts.partial; }
  if (opts.short) extra.shortSample = true;
  if (opts.reason) extra.reason = clip(opts.reason);
  if (opts.asOf !== undefined) extra.asOf = opts.asOf;
  return measured((total / ms) * HOUR, unit, 'event', extra);
}

export class AccountFarmRecorder implements FarmRecorder {
  private context: FarmContext;
  private open: OpenSegment | null = null;
  private suspended: { why: SuspendWhy; at: number } | null = null;
  private recoveringSince: number | null = null;
  private lastWipeAt = -Infinity;
  private maxGeneration = -Infinity;
  private baselines: { sv: number | null; sc: number | null; xp: number | null } = { sv: null, sc: null, xp: null };
  private closed: FarmSegment[] = [];
  private summaries: FarmVisitSummary[] = [];
  private bossObs: BossObservation[] = [];
  private visited = new Set<string>();
  private seenKeys = new Set<string>();
  private lastReset: { from: string; to: string } | null = null;
  private idSeq = 0;
  private readonly idleGapMs: number;
  /** Diagnóstico: eventos sem visita compatível e replays rejeitados. */
  private unattributed = 0;
  private replays = 0;

  constructor(private readonly deps: FarmRecorderDeps, private readonly opts: FarmRecorderOptions = {}) {
    this.context = emptyContext(deps.accountId);
    this.idleGapMs = opts.idleGapMs ?? IDLE_GAP_MS;
  }

  // ── API do contrato ──────────────────────────────────────────────────────────────────────────

  ingest(events: readonly (FarmEvent | MeasurementEvent)[]): void {
    for (const ev of events) {
      if (!isObj(ev) || typeof ev.kind !== 'string') continue;
      if (ev.kind !== 'reset') {
        if (ev.generation < this.maxGeneration) continue;
        this.maxGeneration = Math.max(this.maxGeneration, ev.generation);
      }
      if (this.isReplay(ev)) { this.replays++; continue; }
      const t = Number.isFinite(ev.receivedAt) ? ev.receivedAt : this.deps.clock.now();
      this.advance(t);
      this.apply(ev as MeasurementEvent, t);
    }
  }

  /** Tick: tempo ativo, inatividade, expiração de boost e checkpoints exatos de 30/60 min. */
  checkpoint(): void {
    this.advance(this.deps.clock.now());
  }

  reset(expectedVisitId?: string | null): ResetMeasurementResult {
    const now = this.deps.clock.now();
    this.advance(now);
    const open = this.open;
    if (!open) return { ok: false, error: 'no-active-reading' };
    if (expectedVisitId !== undefined && expectedVisitId !== null && expectedVisitId !== open.visitId) {
      // Repetição do mesmo pedido: a visita pedida já foi fechada por este reset.
      if (this.lastReset && this.lastReset.from === expectedVisitId && this.lastReset.to === open.visitId) return { ok: true, visitId: open.visitId };
      return { ok: false, error: 'visit-mismatch' };
    }
    if ((expectedVisitId === undefined || expectedVisitId === null) && open.openReason === 'reset' && this.pristine(open)) return { ok: true, visitId: open.visitId };
    const from = open.visitId;
    this.close('reset', now);
    const visitId = this.newId('v', now);
    this.openSegment(visitId, 'reset', now, open.context.slug);
    this.lastReset = { from, to: visitId };
    return { ok: true, visitId };
  }

  restore(history: FarmHistoryV1 | null | undefined): void {
    if (!isObj(history) || history.v !== 1) return;
    const updatedAt = Number.isFinite(history.updatedAt) ? history.updatedAt : null;
    const known = new Set(this.closed.map((s) => s.segmentId));
    for (const raw of Array.isArray(history.segments) ? history.segments : []) {
      if (!validSegment(raw) || known.has(raw.segmentId)) continue;
      const seg = clone(raw);
      if (seg.endedAt === null) {
        // Leitura aberta antes do reinício: fecha como interrompida no último horário conhecido.
        seg.endedAt = Math.max(seg.startedAt + seg.activeMs + seg.downtimeMs, updatedAt !== null && updatedAt >= seg.startedAt ? updatedAt : seg.startedAt);
        seg.closeReason = 'interrupted';
      }
      seg.context = { ...seg.context, accountId: this.deps.accountId };
      known.add(seg.segmentId);
      this.closed.push(seg);
      if (seg.context.slug) this.visited.add(seg.context.slug);
    }
    this.closed.sort((a, b) => a.startedAt - b.startedAt);
    for (const s of Array.isArray(history.summaries) ? history.summaries : []) {
      if (isObj(s) && typeof s.visitId === 'string' && !this.summaries.some((x) => x.visitId === s.visitId)) this.summaries.push(clone(s));
    }
    for (const b of Array.isArray(history.bossObservations) ? history.bossObservations : []) if (isObj(b) && Number.isFinite(b.at)) this.bossObs.push(clone(b));
    this.bossObs.sort((a, b) => a.at - b.at);
    this.enforceCaps();
  }

  snapshot(): { current: FarmCurrent | null; history: FarmHistoryV1; comparisons: FarmComparison[] } {
    const now = this.deps.clock.now();
    const segments = this.historySegments(now);
    return { current: this.current(now), history: { v: 1, origin: 'live', segments, summaries: clone(this.summaries), bossObservations: clone(this.bossObs), updatedAt: now }, comparisons: [this.compareWith(segments, 30), this.compareWith(segments, 60)] };
  }

  compare(windowMin: 30 | 60): FarmComparison {
    return this.compareWith(this.historySegments(this.deps.clock.now()), windowMin);
  }

  // ── Extras somente leitura (F6) ────────────────────────────────────────────────────────────────

  diagnostics(): { suspended: SuspendWhy | null; visitId: string | null; unattributed: number; replays: number; recovering: boolean } {
    return { suspended: this.suspended?.why ?? null, visitId: this.open?.visitId ?? null, unattributed: this.unattributed, replays: this.replays, recovering: this.recoveringSince !== null };
  }

  // ── Núcleo ───────────────────────────────────────────────────────────────────────────────────

  private compareWith(segments: FarmSegment[], windowMin: 30 | 60): FarmComparison {
    return compareSegments(segments, windowMin);
  }

  private isReplay(ev: MeasurementEvent | FarmEvent): boolean {
    let key: string | null = null;
    if (ev.id !== undefined && ev.id !== null) key = `id:${String(ev.id)}`;
    else if (ev.batchId !== undefined && ev.batchId !== null) key = `b:${ev.generation}:${String(ev.batchId)}:${ev.order}`;
    if (key === null) {
      if (this.open && ev.kind !== 'reset') this.open.tally.noIdentity = true;
      return false;
    }
    if (this.seenKeys.has(key)) return true;
    this.seenKeys.add(key);
    if (this.seenKeys.size > REPLAY_MEMORY) this.seenKeys.delete(this.seenKeys.values().next().value as string);
    return false;
  }

  private newId(prefix: 'v' | 's', at: number): string {
    return `${prefix}-${Math.max(0, Math.floor(at)).toString(36)}-${(++this.idSeq).toString(36)}`;
  }

  private pristine(o: OpenSegment): boolean {
    const t = o.tally;
    return t.kills + t.deaths + t.captures + t.wipes === 0 && t.trainerXp === 0 && o.activeMs < MIN;
  }

  /** Avança o relógio da leitura até `t`: tempo ativo (com teto de inatividade), expiração de boost, checkpoints. */
  private advance(t: number): void {
    const o = this.open;
    if (!o || t <= o.accountedAt) return;
    if (this.suspended) { o.accountedAt = t; return; }
    const expiry = o.context.boosts.reduce<number | null>((m, b) => (b.expiresAt !== null && b.expiresAt > o.accountedAt && b.expiresAt <= t && (m === null || b.expiresAt < m) ? b.expiresAt : m), null);
    const limit = o.lastEvidenceAt + this.idleGapMs;
    if (expiry !== null && expiry <= limit) {
      this.accrue(o, expiry);
      // Boost expirou no meio: a leitura com ele fecha ali, a seguinte começa sem ele.
      this.context = { ...this.context, boosts: this.context.boosts.filter((b) => b.expiresAt === null || b.expiresAt > expiry) };
      this.split(expiry);
      this.advance(t);
      return;
    }
    this.accrue(o, Math.min(t, limit));
    if (t > limit) this.suspend('idle', limit);
    if (this.open && this.suspended) this.open.accountedAt = Math.max(this.open.accountedAt, t);
  }

  private accrue(o: OpenSegment, until: number): void {
    const dt = until - o.accountedAt;
    if (dt <= 0) return;
    for (const m of FARM_LIMITS.checkpointMinutes) {
      const thr = m * MIN;
      if (o.activeMs < thr && o.activeMs + dt >= thr && !o.checkpoints.some((c) => c.atActiveMin === m) && o.checkpoints.length < FARM_LIMITS.maxCheckpointsPerSegment) {
        const at = o.accountedAt + (thr - o.activeMs);
        o.checkpoints.push({ atActiveMin: m, at, rates: this.rates(o, thr, at) });
      }
    }
    o.activeMs += dt;
    o.accountedAt = until;
  }

  private suspend(why: SuspendWhy, at: number): void {
    if (!this.open) return;
    const prev = this.suspended;
    // Centro depois de um nocaute continua a mesma recuperação (perda contada uma vez).
    if (prev && prev.why === why) return;
    if (prev && prev.why !== 'recovery' && prev.why !== 'idle' && why === 'idle') return;
    this.suspended = { why, at: prev ? prev.at : at };
    if (why === 'disconnect' || why === 'idle' || why === 'counter-dropped') this.open.tally.gaps.add('ambiguous-interval');
  }

  private resume(t: number): void {
    const o = this.open;
    if (!o || !this.suspended) return;
    if (this.recoveringSince !== null) {
      o.downtimeMs += Math.max(0, t - this.recoveringSince);
      this.recoveringSince = null;
    }
    this.suspended = null;
    o.accountedAt = t;
    o.lastEvidenceAt = t;
    if (contextKey(this.context) !== o.key) this.split(t);
  }

  /** Fecha o segmento e abre outro na MESMA visita com as condições atuais. */
  private split(t: number): void {
    const o = this.open;
    if (!o) return;
    this.close('interrupted', t);
    this.openSegment(o.visitId, 'context-change', t, o.context.slug);
    this.open!.lastEvidenceAt = Math.max(t, o.lastEvidenceAt);
  }

  private openVisit(slug: string, t: number): void {
    const reason: SegmentOpenReason = this.visited.has(slug) ? 'return' : 'arrival';
    this.visited.add(slug);
    if (this.visited.size > 512) this.visited.delete(this.visited.values().next().value as string);
    this.suspended = null;
    this.recoveringSince = null;
    this.openSegment(this.newId('v', t), reason, t, slug);
  }

  private openSegment(visitId: string, reason: SegmentOpenReason, t: number, slug: string | null): void {
    const context = clone({ ...this.context, slug: slug ?? this.context.slug });
    this.open = {
      visitId, segmentId: this.newId('s', t), openReason: reason, startedAt: t, context, key: contextKey(context),
      activeMs: 0, downtimeMs: 0, accountedAt: t, lastEvidenceAt: t, checkpoints: [], tally: newTally(),
    };
  }

  private close(reason: SegmentCloseReason, t: number): void {
    const o = this.open;
    if (!o) return;
    if (this.recoveringSince !== null && reason !== 'reset') {
      o.downtimeMs += Math.max(0, t - this.recoveringSince);
      this.recoveringSince = null;
    }
    if (reason === 'reset' && this.recoveringSince !== null) {
      // A recuperação continua na leitura nova; a fechada leva só a parte já decorrida.
      o.downtimeMs += Math.max(0, t - this.recoveringSince);
      this.recoveringSince = t;
    }
    this.closed.push(this.toSegment(o, t, reason));
    this.open = null;
    this.enforceCaps();
  }

  private closeReasonFor(why: SuspendWhy): SegmentCloseReason {
    switch (why) {
      case 'disconnect': return 'disconnected';
      case 'center': case 'recovery': return 'center';
      case 'other-area': return 'other-area';
      case 'idle': return 'idle';
      case 'mode-change': return 'mode-change';
      default: return 'interrupted';
    }
  }

  private apply(ev: MeasurementEvent, t: number): void {
    switch (ev.kind) {
      case 'state': return this.onState(ev.context, t);
      case 'arrival-confirmed': return this.onArrival(ev.slug, ev.tier ?? null, t);
      case 'combat': return this.onCombat(ev, t);
      case 'use': return this.onUse(ev);
      case 'counter': return this.onCounter(ev, t);
      case 'move': return this.onMove(ev);
      case 'interrupt': return this.onInterrupt(ev.why, t);
      case 'reset': { this.reset(ev.visitId); return; }
      default: return;
    }
  }

  private onState(ctx: Partial<Omit<FarmContext, 'accountId'>>, t: number): void {
    const next: FarmContext = { ...this.context };
    for (const [k, v] of Object.entries(ctx)) if (k !== 'accountId' && v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    next.accountId = this.deps.accountId;
    this.context = clone(next);
    const o = this.open;
    if (!o) return;
    const same = contextKey(this.context) === o.key;
    // Nível, área e expiração atualizam a leitura; condição nova segmenta (suspensa: segmenta ao retomar).
    if (same) o.context = clone({ ...this.context, slug: o.context.slug });
    else if (!this.suspended) this.split(t);
  }

  private onArrival(slug: string, tier: number | null, t: number): void {
    if (tier !== null) {
      const prev = this.context.tier;
      this.context = { ...this.context, tier: { current: tier, allowedMax: prev?.allowedMax ?? null, nextLevel: prev?.nextLevel ?? null, multiplier: prev?.multiplier ?? null, source: 'event', baseKnown: prev?.baseKnown ?? false, asOf: t } };
    }
    this.context = { ...this.context, slug, area: this.context.area === 'hunt' || this.context.area === 'outland' ? this.context.area : /^outland/i.test(slug) ? 'outland' : 'hunt' };
    const o = this.open;
    if (!o) { this.openVisit(slug, t); return; }
    if (o.context.slug !== slug) {
      this.close(this.suspended ? this.closeReasonFor(this.suspended.why) : 'left', this.suspended && this.suspended.why !== 'center' && this.suspended.why !== 'recovery' ? Math.max(o.startedAt, this.suspended.at) : t);
      this.openVisit(slug, t);
      return;
    }
    if (!this.suspended) {
      // Eco da mesma chegada (campo.init, evento hunt, estado): nada abre. Tier confirmado novo segmenta.
      if (contextKey(this.context) !== o.key) this.split(t);
      return;
    }
    if (this.suspended.why === 'other-area') {
      // Saída comprovada para outra área e volta: visita nova.
      this.close('other-area', Math.max(o.startedAt, this.suspended.at));
      this.openVisit(slug, t);
      return;
    }
    this.resume(t);
  }

  /**
   * Leitura que recebe um fato de combate na rota `slug`. Abate ou captura observados na mesma rota retomam
   * inatividade, recuperação e pausa de automação (`resumes`); morte própria durante a recuperação fica na leitura
   * sem retomar. Centro, outra área, queda e contador que caiu pedem chegada confirmada.
   */
  private attributable(slug: string | null, t: number, resumes: boolean): OpenSegment | null {
    const o = this.open;
    if (!o || slug === null || slug !== o.context.slug) return null;
    if (!this.suspended) return o;
    const w = this.suspended.why;
    if (w !== 'idle' && w !== 'recovery' && w !== 'mode-change') return null;
    if (!resumes) return w === 'recovery' ? o : null;
    this.resume(t);
    return this.open;
  }

  private onCombat(ev: Extract<MeasurementEvent, { kind: 'combat' }>, t: number): void {
    if (ev.outcome === 'boss-kill') {
      // Boss fica fora da caça: só observação, sem atribuição a edição.
      this.bossObs.push({ editionKey: null, bossLevel: null, at: t, drops: (ev.drops ?? []).slice(0, FARM_LIMITS.maxDropsPerSegment).map((d) => ({ itemId: d.itemId, qty: d.qty, by: d.by })), tokensObserved: null });
      this.enforceCaps();
      return;
    }
    if (ev.outcome === 'wipe') {
      if (t - this.lastWipeAt < WIPE_DEDUP_MS) return;
      const o = this.attributable(ev.slug, t, false);
      if (!o) { this.unattributed++; return; }
      this.lastWipeAt = t;
      o.tally.wipes++;
      this.recoveringSince ??= t;
      this.suspend('recovery', t);
      return;
    }
    const o = this.attributable(ev.slug, t, ev.outcome === 'kill' || ev.outcome === 'capture');
    if (!o) { this.unattributed++; return; }
    const tally = o.tally;
    if (!this.suspended) o.lastEvidenceAt = t;
    switch (ev.outcome) {
      case 'kill': {
        tally.kills++;
        const trainer = ev.xp?.trainer ?? null;
        if (trainer === null) tally.trainerXpMissing++; else tally.trainerXp += trainer;
        const active = ev.xp?.active ?? null;
        if (active === null) tally.activeXpMissing++; else tally.activeXp += active;
        for (const m of ev.xp?.members ?? []) this.addMember(tally, m);
        if (ev.gold === null || ev.gold === undefined) tally.goldMissing++; else tally.gold += ev.gold;
        for (const d of ev.drops ?? []) this.addDrop(tally, d);
        return;
      }
      case 'death':
        tally.deaths++;
        return;
      case 'capture':
        tally.captures++;
        if (ev.shiny === true) tally.shinyCaughtEvents++;
        return;
      default:
        return;
    }
  }

  private addMember(tally: Tally, m: MemberXp): void {
    if (m.role !== 'reserve' || m.pokemonId === null || m.xp === null) return;
    const prev = tally.reserves.get(m.pokemonId);
    if (prev) { prev.xp = (prev.xp ?? 0) + m.xp; return; }
    if (tally.reserves.size >= FARM_LIMITS.maxReserves) return;
    tally.reserves.set(m.pokemonId, { pokemonId: m.pokemonId, speciesId: m.speciesId, role: 'reserve', xp: m.xp, by: m.by });
  }

  private addDrop(tally: Tally, d: DropTally): void {
    if (!Number.isFinite(d.qty) || d.qty <= 0) return;
    if (!tally.drops.has(d.itemId) && tally.drops.size >= FARM_LIMITS.maxDropsPerSegment) { tally.dropsOverflow = true; return; }
    tally.drops.set(d.itemId, (tally.drops.get(d.itemId) ?? 0) + d.qty);
  }

  private onUse(ev: FarmUseEvent): void {
    const o = this.open;
    // Uso conta na leitura aberta, inclusive revive/cura durante a recuperação do nocaute.
    if (!o || (this.suspended && this.suspended.why !== 'recovery')) { this.unattributed++; return; }
    const key = ev.itemId ?? -1;
    const qty = Number.isFinite(ev.qty) && ev.qty > 0 ? ev.qty : 1;
    o.tally.uses[ev.family].set(key, (o.tally.uses[ev.family].get(key) ?? 0) + qty);
    if (ev.shinyTarget === true && ev.family === 'ball') o.tally.shinyTargetUses += qty;
  }

  private onMove(ev: Extract<MeasurementEvent, { kind: 'move' }>): void {
    // Movimento de carteira fica à parte do combate: venda em `sales`; depósito/compra/estorno nunca viram drop ou renda.
    if (ev.moveKind !== 'sale' || !this.open) return;
    const sales = this.open.tally.sales;
    for (const [cur, v] of Object.entries(ev.money ?? {}) as [keyof Money, number | null | undefined][]) {
      if (v === undefined) continue;
      sales[cur] = v === null || sales[cur] === null ? null : (sales[cur] ?? 0) + v;
    }
  }

  private onCounter(ev: FarmCounterEvent, t: number): void {
    const name = ev.counter === 'shiny-seen' ? 'sv' : ev.counter === 'shiny-caught' ? 'sc' : 'xp';
    const base = this.baselines[name];
    this.baselines[name] = ev.total;
    if (base === null) return; // âncora: sem delta
    const o = this.open;
    const running = o && !this.suspended;
    if (ev.total < base) {
      if (name === 'xp' && o && t - this.lastWipeAt <= DEATH_PENALTY_WINDOW_MS) { o.tally.lostXp += base - ev.total; return; }
      // Contador caiu sem explicação: reancora (já feito acima) e só retoma com chegada confirmada.
      if (o) this.suspend('counter-dropped', t);
      return;
    }
    if (!running || name === 'xp') return; // XP vem dos eventos; o contador só mede a perda.
    const d = ev.total - base;
    if (name === 'sv') o.tally.shinySeenDelta = (o.tally.shinySeenDelta ?? 0) + d;
    else o.tally.shinyCaughtDelta = (o.tally.shinyCaughtDelta ?? 0) + d;
  }

  private onInterrupt(why: Extract<MeasurementEvent, { kind: 'interrupt' }>['why'], t: number): void {
    if (why === 'disconnect' || why === 'counter-dropped') this.baselines = { sv: null, sc: null, xp: null };
    if (!this.open) return;
    if (why === 'center') {
      this.recoveringSince ??= t;
      this.suspended = { why: 'center', at: this.suspended?.at ?? t };
      return;
    }
    if (why === 'other-area' || why === 'disconnect') { this.suspended = { why, at: this.suspended && this.suspended.why !== 'recovery' ? this.suspended.at : t }; if (why === 'disconnect') this.open.tally.gaps.add('ambiguous-interval'); return; }
    this.suspend(why, t);
  }

  // ── Saídas ───────────────────────────────────────────────────────────────────────────────────

  private costs(o: OpenSegment): BattleUseCost {
    const prices = this.opts.shopPrices?.() ?? {};
    const list = (f: UseFamily) => [...o.tally.uses[f]].map(([itemId, qty]) => ({ itemId, qty }));
    const input = { balls: list('ball'), potions: list('heal'), revives: list('revive'), prices };
    try { return this.deps.priceBattleUse(input); } catch {
      const unknown = (f: UseFamily): FamilyCost => ({ units: { value: list(f).reduce((s, x) => s + x.qty, 0), by: 'event' }, cost: null, unknownCost: true });
      return { ball: unknown('ball'), heal: unknown('heal'), revive: unknown('revive'), total: null, unknownCost: true };
    }
  }

  private trainerXpTotal(t: Tally): number | null {
    return t.kills > 0 && t.trainerXpMissing === t.kills ? null : t.trainerXp;
  }

  private lostXp(t: Tally): number | null {
    return t.wipes > 0 && t.lostXp === 0 && this.baselines.xp === null ? null : t.lostXp;
  }

  /** Taxas de uma leitura com `activeMs` ativo: bruto sobre tempo ativo, líquido sobre ativo + recuperação. */
  private rates(o: OpenSegment, activeMs: number, asOf: number): FarmCheckpoint['rates'] {
    const t = o.tally;
    const short = activeMs < SHORT_SAMPLE_MS;
    const denom = activeMs + o.downtimeMs;
    const trainer = this.trainerXpTotal(t);
    const lost = this.lostXp(t);
    const xpPartial = t.trainerXpMissing > 0 ? 'not-observed' as const : null;
    const cost = this.costs(o);
    const goldTotal = t.kills > 0 && t.goldMissing === t.kills ? null : t.gold;
    const goldPartial = t.goldMissing > 0 ? 'not-observed' as const : null;
    const denomNote = `denominador ${Math.round(denom / MIN)} min (ativo + recuperação)`;
    return {
      xpPerHour: perHour(trainer, activeMs, 'xp/h', { partial: xpPartial, short, asOf }),
      netXpPerHour: perHour(trainer === null ? null : trainer - (lost ?? 0), denom, 'xp/h', {
        partial: xpPartial ?? (lost === null ? 'not-observed' : null), short, asOf,
        reason: `${denomNote}; perda de XP ${lost === null ? 'desconhecida' : lost}`,
      }),
      goldPerHour: perHour(goldTotal, activeMs, 'gold/h', { partial: goldPartial, short, asOf }),
      netGoldPerHour: cost.unknownCost || cost.total === null
        ? unavailable('gold/h', 'unknown-cost', 'custo de bola/cura/revive desconhecido')
        : perHour(goldTotal === null ? null : goldTotal - cost.total, denom, 'gold/h', { partial: goldPartial, short, asOf, reason: denomNote }),
      killsPerHour: perHour(t.kills, activeMs, 'kills/h', { short, asOf }),
    };
  }

  private counters(o: OpenSegment): Pick<FarmSegment, 'kills' | 'deaths' | 'wipes' | 'captures' | 'shiny'> {
    const t = o.tally;
    const amb = t.noIdentity ? { ambiguous: true } : {};
    const ev = (v: number): Counter => ({ value: v, by: 'event', ...amb });
    const pick = (events: number, delta: number | null): Counter =>
      delta !== null && delta > events ? { value: delta, by: 'counter-delta' } : ev(events);
    const seen: Counter = t.shinySeenDelta !== null ? { value: t.shinySeenDelta, by: 'counter-delta' }
      : this.baselines.sv !== null ? { value: 0, by: 'counter-delta' } : { value: null, by: 'none' };
    const caught = pick(t.shinyCaughtEvents, t.shinyCaughtDelta);
    const attempts: Counter = t.shinyTargetUses > 0 ? { value: t.shinyTargetUses, by: 'event' }
      : (caught.value ?? 0) > 0 ? { value: caught.value, by: 'inferred', ambiguous: true }
        : seen.value === 0 ? { value: 0, by: 'counter-delta' } : { value: null, by: 'none' };
    return { kills: ev(t.kills), deaths: ev(t.deaths), wipes: ev(t.wipes), captures: ev(t.captures), shiny: { seen, caught, attempts } };
  }

  private toSegment(o: OpenSegment, endedAt: number | null, closeReason: SegmentCloseReason): FarmSegment {
    const t = o.tally;
    const cost = this.costs(o);
    const gaps = new Set(t.gaps);
    if (t.noIdentity) gaps.add('no-stable-id');
    if (t.trainerXpMissing > 0 || t.goldMissing > 0 || t.dropsOverflow) gaps.add('not-observed');
    if (cost.unknownCost) gaps.add('unknown-cost');
    const end = endedAt ?? o.accountedAt;
    const wall = end - o.startedAt - o.downtimeMs;
    const trainer = this.trainerXpTotal(t);
    const lost = this.lostXp(t);
    const goldTotal = t.kills > 0 && t.goldMissing === t.kills ? null : t.gold;
    return {
      visitId: o.visitId, segmentId: o.segmentId, openReason: o.openReason, closeReason, startedAt: o.startedAt, endedAt,
      activeMs: o.activeMs, downtimeMs: o.downtimeMs,
      coverage: wall > 0 ? Math.min(1, o.activeMs / wall) : null,
      context: clone(o.context),
      ...this.counters(o),
      xp: {
        trainer: { value: trainer, by: trainer === null ? 'none' : 'event', ...(t.trainerXpMissing > 0 || t.noIdentity ? { ambiguous: true } : {}) },
        active: { value: t.kills > 0 && t.activeXpMissing === t.kills ? null : t.activeXp, by: t.kills > 0 && t.activeXpMissing === t.kills ? 'none' : 'event', ...(t.activeXpMissing > 0 && t.activeXpMissing < t.kills ? { ambiguous: true } : {}) },
        reserves: [...t.reserves.values()].map((m) => ({ ...m })),
        lostToDeaths: lost === null ? { value: null, by: 'none' } : { value: lost, by: 'counter-delta' },
      },
      income: { gold: goldTotal },
      costs: { ball: cost.ball, heal: cost.heal, revive: cost.revive },
      drops: [...t.drops].map(([itemId, qty]) => ({ itemId, qty, by: 'event' as const })),
      sales: { ...t.sales },
      checkpoints: o.checkpoints.map((c) => clone(c)),
      gaps: [...gaps],
    };
  }

  private current(now: number): FarmCurrent | null {
    const o = this.open;
    if (!o) return null;
    const seg = this.toSegment(o, null, 'open');
    const r = this.rates(o, o.activeMs, now);
    const cost = this.costs(o);
    const short = o.activeMs < SHORT_SAMPLE_MS;
    return {
      visitId: o.visitId, segmentId: o.segmentId, slug: o.context.slug, startedAt: o.startedAt, activeMs: o.activeMs, downtimeMs: o.downtimeMs,
      context: seg.context, xpPerHour: r.xpPerHour, netXpPerHour: r.netXpPerHour, goldPerHour: r.goldPerHour, netGoldPerHour: r.netGoldPerHour,
      killsPerHour: r.killsPerHour, deathsPerHour: perHour(o.tally.deaths, o.activeMs, 'deaths/h', { short, asOf: now }),
      consumptionPerHour: cost.unknownCost || cost.total === null ? unavailable('gold/h', 'unknown-cost') : perHour(cost.total, o.activeMs, 'gold/h', { short, asOf: now }),
      xp: { trainer: seg.xp.trainer, active: seg.xp.active, reserves: seg.xp.reserves }, sales: seg.sales, drops: seg.drops, shortSample: short,
    };
  }

  private historySegments(now: number): FarmSegment[] {
    const list = this.closed.map((s) => clone(s));
    if (this.open) list.push(this.toSegment(this.open, null, 'open'));
    void now;
    return list.slice(-FARM_LIMITS.maxClosedSegments);
  }

  /** Teto de histórico: segmentos antigos viram resumo por visita; resumos e bosses também têm teto. */
  private enforceCaps(): void {
    const cap = FARM_LIMITS.maxClosedSegments - 1; // uma vaga para o segmento aberto no histórico persistido
    while (this.closed.length > cap) {
      const s = this.closed.shift()!;
      const r = s.checkpoints.find((c) => c.atActiveMin === 30)?.rates;
      const prev = this.summaries.find((x) => x.visitId === s.visitId);
      if (prev) {
        prev.endedAt = Math.max(prev.endedAt, s.endedAt ?? s.startedAt);
        prev.activeMs += s.activeMs;
        prev.segments += 1;
      } else {
        const hours = s.activeMs / HOUR;
        const rate = (v: number | null, unit: ReadingUnit) => (v === null || hours <= 0 ? unavailable(unit, 'not-observed') : measured(v / hours, unit, 'derived'));
        this.summaries.push({
          visitId: s.visitId, slug: s.context.slug, startedAt: s.startedAt, endedAt: s.endedAt ?? s.startedAt, activeMs: s.activeMs, segments: 1,
          xpPerHour: rate(s.xp.trainer.value, 'xp/h'), netGoldPerHour: r?.netGoldPerHour ?? unavailable('gold/h', 'no-checkpoint'), killsPerHour: rate(s.kills.value, 'kills/h'),
        });
      }
    }
    if (this.summaries.length > FARM_LIMITS.maxVisitSummaries) this.summaries.splice(0, this.summaries.length - FARM_LIMITS.maxVisitSummaries);
    if (this.bossObs.length > FARM_LIMITS.maxBossObservations) this.bossObs.splice(0, this.bossObs.length - FARM_LIMITS.maxBossObservations);
  }
}

function validSegment(s: unknown): s is FarmSegment {
  if (!isObj(s)) return false;
  return typeof s.visitId === 'string' && typeof s.segmentId === 'string' && Number.isFinite(s.startedAt) && Number.isFinite(s.activeMs)
    && Number.isFinite(s.downtimeMs) && (s.endedAt === null || Number.isFinite(s.endedAt)) && isObj(s.context) && Array.isArray(s.checkpoints);
}

/** Fábrica do contrato: um recorder por conta. */
export function createFarmRecorder(deps: FarmRecorderDeps, opts?: FarmRecorderOptions): AccountFarmRecorder {
  return new AccountFarmRecorder(deps, opts);
}
