const TTL = 30 * 60_000;

interface BallEvent { k: 'bola'; slot: number; chance?: number | null; ballId: number }
interface CaptureSample { speciesId: number; ballId: number; predicted: number; observed: number; ts: number }
const probability = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;

/** One instance per account. Feed events in stream order, timestamps in milliseconds. */
export class CaptureCalibrator {
  private slots = new Map<number, { speciesId: number; ts: number }>();
  private samples = new Map<string, CaptureSample>();

  /** Call on hunt change and reconnect, before accepting events from the new stream. */
  resetSlots() { this.slots.clear(); }

  spawn(slot: number, speciesId: number | null, ts: number) {
    if (speciesId === null || !Number.isInteger(speciesId) || speciesId <= 0 || !Number.isFinite(ts)) {
      this.slots.delete(slot);
      return;
    }
    this.slots.set(slot, { speciesId, ts });
  }

  record(event: BallEvent, ts: number, predict: (speciesId: number, ballId: number) => number | null) {
    const spawn = this.slots.get(event.slot);
    if (!spawn || !Number.isFinite(ts) || ts < spawn.ts || ts - spawn.ts >= TTL ||
        !probability(event.chance) || !Number.isInteger(event.ballId) || event.ballId <= 0) return null;
    const predicted = predict(spawn.speciesId, event.ballId);
    if (!probability(predicted)) return null;
    const sample = { speciesId: spawn.speciesId, ballId: event.ballId, predicted, observed: event.chance, ts };
    this.samples.set(sample.speciesId + ':' + sample.ballId, sample);
    return { ...sample };
  }

  latest(speciesId: number, ballId: number, now: number) {
    const key = speciesId + ':' + ballId;
    const sample = this.samples.get(key);
    if (!sample || !Number.isFinite(now) || now < sample.ts) return null;
    if (now - sample.ts >= TTL) {
      this.samples.delete(key);
      return null;
    }
    return { ...sample };
  }
}
