import { expect, it } from 'vitest';
import { CaptureCalibrator } from '../electron/autopilot/capture-cal';

const ball = { k: 'bola' as const, slot: 0, chance: 0.22, ballId: 2 };
const ttl = 30 * 60_000;

it('associa a previsão e a chance informada ao ocupante atual e à bola', () => {
  const cal = new CaptureCalibrator();
  const predict = (species: number, id: number) => (species + id) / 100;
  cal.spawn(0, 7, 0);
  cal.spawn(1, 10, 0);
  cal.record(ball, 1, predict);
  cal.spawn(0, 4, 2);
  expect(cal.record({ ...ball, chance: null }, 3, predict)).toBeNull();
  expect(cal.latest(4, 2, 3)).toBeNull();
  cal.record({ ...ball, chance: 0 }, 4, predict);
  expect(cal.latest(4, 2, 4)).toMatchObject({ predicted: 0.06, observed: 0 });
  expect(cal.latest(7, 2, 4)).toMatchObject({ predicted: 0.09, observed: 0.22 });
  expect(cal.latest(4, 1, 4)).toBeNull();
  expect(cal.latest(10, 2, 4)).toBeNull();
});

it('descarta slot limpo na mudança de hunt ou reconexão e expira spawn e observação', () => {
  const cal = new CaptureCalibrator();
  cal.spawn(0, 7, 0);
  cal.resetSlots();
  expect(cal.record(ball, 1, () => 0.2)).toBeNull();
  cal.spawn(0, 4, 2);
  expect(cal.record(ball, 1, () => 0.2)).toBeNull();
  expect(cal.record(ball, 3, () => 0.2)).toBeTruthy();
  expect(cal.record(ball, ttl + 2, () => 0.2)).toBeNull();
  expect(cal.latest(4, 2, ttl + 2)).toBeTruthy();
  expect(cal.latest(4, 2, ttl + 3)).toBeNull();
});
