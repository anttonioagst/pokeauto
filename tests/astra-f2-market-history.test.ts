import { expect, it } from 'vitest';
import { HISTORY_REFUSED_MS, HISTORY_TIMEOUT_BASE_MS, HISTORY_TIMEOUT_MAX_MS, MarketHistoryProbe } from '../electron/session/market-history';

it('treats a timeout as temporary, with one probe per growing wait', () => {
  const p = new MarketHistoryProbe();
  let now = 0;
  expect(p.probes(now)).toBe(1);
  expect(p.timedOut(now)).toBe(true);
  expect(p.timedOut(now)).toBe(false);
  expect(p.probes(now + HISTORY_TIMEOUT_BASE_MS - 1)).toBe(0);
  now += HISTORY_TIMEOUT_BASE_MS;
  expect(p.probes(now)).toBe(1);
  p.timedOut(now);
  expect(p.probes(now + 2 * HISTORY_TIMEOUT_BASE_MS - 1)).toBe(0);
  for (let i = 0; i < 10; i++) { now += HISTORY_TIMEOUT_MAX_MS; expect(p.probes(now)).toBe(1); p.timedOut(now); }
  expect(p.probes(now + HISTORY_TIMEOUT_MAX_MS)).toBe(1); // capped wait
  p.supported();
  expect(p.probes(now)).toBe(Infinity);
  expect(p.refused(now)).toBe(false);
});

it('pauses a day on explicit refusal, then probes once again', () => {
  const p = new MarketHistoryProbe();
  expect(p.refused(0)).toBe(true);
  expect(p.probes(HISTORY_REFUSED_MS - 1)).toBe(0);
  expect(p.probes(HISTORY_REFUSED_MS)).toBe(1);
  p.timedOut(HISTORY_REFUSED_MS);
  expect(p.probes(HISTORY_REFUSED_MS + HISTORY_TIMEOUT_BASE_MS)).toBe(1);
});
