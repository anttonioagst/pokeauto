import type { StarterProgress } from '../../shared/types';
import type { Dict } from '../pokeidle/protocol';

const TARGET = 150_000;
const HOUR = 3_600_000;
const MIN_SAMPLE_MS = 180_000;
const STALE_MS = 120_000;

export function readStarterKills(pokemon: Dict | undefined): number | null {
  const kills = pokemon?.abatesInicial;
  return pokemon?.starter === true && typeof kills === 'number' && Number.isSafeInteger(kills) && kills >= 0 ? kills : null;
}

export class StarterProgressTracker {
  private sample: { key: string; start: number; baseline: number; kills: number; lastGain: number } | null = null;

  observe(key: string | null, kills: number | null, now: number): void {
    if (key === null || kills === null) {
      this.sample = null;
      return;
    }
    const sample = this.sample;
    if (!sample || sample.key !== key || kills < sample.kills || now - sample.lastGain >= STALE_MS) {
      this.sample = { key, start: now, baseline: kills, kills, lastGain: now };
      return;
    }
    if (kills > sample.kills) sample.lastGain = now;
    sample.kills = kills;
  }

  progress(kills: number, key: string | null, now: number): StarterProgress {
    const remaining = Math.max(0, TARGET - kills);
    const sample = this.sample;
    const elapsed = sample ? now - sample.start : 0;
    const rate = sample && sample.key === key && sample.kills === kills &&
      elapsed >= MIN_SAMPLE_MS && now - sample.lastGain < STALE_MS && kills > sample.baseline
      ? (kills - sample.baseline) * HOUR / elapsed
      : null;
    return { kills, target: TARGET, remaining, killsPerHour: rate === null ? null : Math.round(rate), etaMs: remaining === 0 ? 0 : rate === null ? null : Math.ceil(remaining * HOUR / rate) };
  }
}
