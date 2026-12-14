// F6 · Narrow IPC validation for the farm: resetMeasurement and the autopilot:set patch.
//
// Nothing here sends a game command. resetMeasurement only closes the account's current reading; it never touches
// hunt.select, the hunt lock, Astra memory (huntMemory/benchmark), the ledger or the economy.
import type { ResetMeasurementError, ResetMeasurementResult } from '../../../shared/farm';
import type { AutopilotConfig, AutopilotMode, Starter } from '../../../shared/types';
import { normalizeObjectiveValue, normalizeShinyTargetId } from '../../autopilot/farm-policy';

const MODES: readonly AutopilotMode[] = ['manual', 'meta-rush', 'outland-farm', 'full'];
const STARTERS: readonly Exclude<Starter, null>[] = ['squirtle', 'charmander', 'bulbasaur'];
const ACCOUNT_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const VISIT_ID = /^[\w.:\-]{1,64}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const isAccountId = (v: unknown): v is string => typeof v === 'string' && ACCOUNT_ID.test(v);
export const isVisitId = (v: unknown): v is string => typeof v === 'string' && VISIT_ID.test(v);
export const isAutopilotMode = (v: unknown): v is AutopilotMode => typeof v === 'string' && (MODES as readonly string[]).includes(v);

export const resetError = (error: ResetMeasurementError): ResetMeasurementResult => ({ ok: false, error });

/**
 * Validates the renderer's arguments before any runtime is touched. A malformed id never matches an account
 * (unknown-account); a malformed visit id can never be the live one (visit-mismatch).
 */
export function checkResetArgs(id: unknown, expectedVisitId: unknown, has: (id: string) => boolean): { ok: true; id: string; visitId: string } | ResetMeasurementResult {
  if (!isAccountId(id) || !has(id)) return resetError('unknown-account');
  if (!isVisitId(expectedVisitId)) return resetError('visit-mismatch');
  return { ok: true, id, visitId: expectedVisitId };
}

const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

function mergeAuto(cur: AutopilotConfig['auto'], p: unknown): AutopilotConfig['auto'] {
  if (!isObj(p)) return cur;
  const out = { ...cur };
  for (const k of ['autoBallAteCapturar', 'autoBallSemParar', 'autoPotion', 'autoRevive'] as const) {
    const b = bool(p[k]);
    if (b !== undefined) out[k] = b;
  }
  if (Array.isArray(p.ballIds)) out.ballIds = p.ballIds.filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0).slice(0, 16);
  return out;
}

function mergeRestock(cur: AutopilotConfig['autoRestock'], p: unknown): AutopilotConfig['autoRestock'] {
  if (!isObj(p)) return cur;
  const out = { ...cur };
  const e = bool(p.enabled);
  if (e !== undefined) out.enabled = e;
  for (const k of ['minPotions', 'minRevives', 'qty'] as const) {
    const n = num(p[k], 0, 100_000);
    if (n !== undefined) out[k] = Math.floor(n);
  }
  const cap = num(p.maxGoldPerDay, 0, 1e12);
  if (cap !== undefined) out.maxGoldPerDay = Math.floor(cap);
  return out;
}

/**
 * autopilot:set with validation. Unknown keys are dropped; a field of the wrong type keeps the stored value.
 * mode is an enum; objective goes through F3's normalizer (anything else keeps the current objective, it does not
 * silently become XP); shinyTargetId must be a positive species id or null.
 */
export function mergeAutopilotPatch(cur: AutopilotConfig, patch: unknown): { next: AutopilotConfig; modeChanged: boolean } {
  if (!isObj(patch)) return { next: cur, modeChanged: false };
  const next: AutopilotConfig = { ...cur, auto: mergeAuto(cur.auto, patch.auto), autoRestock: mergeRestock(cur.autoRestock, patch.autoRestock) };
  if (isAutopilotMode(patch.mode)) next.mode = patch.mode;
  if (patch.starter === null || (typeof patch.starter === 'string' && (STARTERS as readonly string[]).includes(patch.starter))) next.starter = patch.starter as Starter;
  const ma = bool(patch.manageAuto);
  if (ma !== undefined) next.manageAuto = ma;
  const ranges: [keyof AutopilotConfig, number, number][] = [
    ['benchmarkSec', 10, 3_600], ['lockMin', 0, 24 * 60], ['cooldownSec', 0, 3_600], ['quarantineMin', 0, 24 * 60], ['wipesToQuarantine', 1, 100],
  ];
  for (const [k, min, max] of ranges) {
    const n = num(patch[k], min, max);
    if (n !== undefined) (next as unknown as Obj)[k] = n;
  }
  const rmt = bool(patch.strategicRmt);
  if (rmt !== undefined) next.strategicRmt = rmt;
  if ('objective' in patch && normalizeObjectiveValue(patch.objective) === patch.objective) next.objective = patch.objective as AutopilotConfig['objective'];
  if ('shinyTargetId' in patch) {
    const t = patch.shinyTargetId === null ? null : normalizeShinyTargetId(patch.shinyTargetId);
    if (patch.shinyTargetId === null || t !== null) next.shinyTargetId = t;
  }
  return { next, modeChanged: next.mode !== cur.mode };
}

/** Stored config (legacy or hand-edited): same rules, applied once on load. */
export function normalizeStoredAutopilot(cfg: AutopilotConfig): AutopilotConfig {
  const out: AutopilotConfig = { ...cfg, mode: isAutopilotMode(cfg.mode) ? cfg.mode : 'manual', objective: normalizeObjectiveValue(cfg.objective) };
  if ('shinyTargetId' in cfg) {
    const t = normalizeShinyTargetId(cfg.shinyTargetId);
    if (t === null) delete out.shinyTargetId; else out.shinyTargetId = t;
  }
  return out;
}
