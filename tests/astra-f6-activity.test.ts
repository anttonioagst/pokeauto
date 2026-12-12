import { expect, it } from 'vitest';
import { parseActivityLines } from '../shared/activity';

// Anonymized legacy sample, preserving platform, bonus, cost and origin.
const sample = [
  ['kick', 'channel0', 'xp', 200, false],
  ['kick', 'channel1', 'xp', 200, false],
  ['kick', 'channel0', 'xp', 200, false],
  ['twitch', 'channel2', 'xp', 300, false],
  ['twitch', 'channel2', 'shiny', 1000, false],
  ['twitch', 'channel1', 'xp', 300, false],
  ['twitch', 'channel3', 'xp', 3000, false],
  ['twitch', 'channel3', 'captura', 500, true],
  ['twitch', 'channel4', 'captura', 500, true],
  ['twitch', 'channel2', 'captura', 500, true],
  ['kick', 'channel5', 'captura', 500, true],
  ['kick', 'channel6', 'xp', 200, true],
  ['kick', 'channel0', 'captura', 500, true],
  ['kick', 'channel0', 'captura', 500, true],
  ['kick', 'channel0', 'captura', 500, true],
  ['kick', 'channel0', 'captura', 500, true],
  ['kick', 'channel6', 'xp', 200, true],
  ['kick', 'channel5', 'xp', 200, true],
  ['kick', 'channel0', 'xp', 2000, true],
  ['kick', 'channel0', 'xp', 2000, true],
  ['kick', 'channel0', 'xp', 2000, true],
  ['kick', 'channel7', 'xp', 600, true],
  ['kick', 'channel7', 'xp', 200, true],
  ['kick', 'channel8', 'xp', 2000, true],
  ['kick', 'channel9', 'xp', 200, true],
  ['kick', 'channel1', 'xp', 200, true],
  ['kick', 'channel10', 'xp', 600, true],
  ['kick', 'channel0', 'xp', 1000, true],
  ['kick', 'channel0', 'xp', 200, true],
  ['kick', 'channel0', 'xp', 200, true],
] as const;

it('recovers only complete legacy redemptions alongside current records', () => {
  const lines = sample.map(([platform, channel, type, cost, manual], ts) => ({ platform, channel, type, cost, manual, ts, reward: 'Bonus' }));
  const invalid = ['platform', 'channel', 'reward', 'cost'].map(k => ({ ...lines[0], [k]: undefined }));
  const raw = [...invalid, ...lines, { ...lines[0], type: 'lives_redeem', rewardType: 'xp' }].map(x => JSON.stringify(x)).join('\n');
  const events = parseActivityLines(raw, 0, 100);
  expect(events).toHaveLength(31);
  expect(events.every(e => e.type === 'lives_redeem')).toBe(true);
  expect(events.pop()?.rewardType).toBe('xp');
  expect(events.filter(e => e.manual)).toHaveLength(23);
  expect(events.reduce((sum, e) => sum + e.cost!, 0)).toBe(21000);
  expect(['xp', 'captura', 'shiny'].map(t => events.filter(e => e.rewardType === t).length)).toEqual([21, 8, 1]);
});

it('never lets a lives payload rename the logged event', async () => {
  const { eventPayload } = await import('../electron/lives/redemptions');
  const data = { platform: 'kick', type: 'xp', ts: 1, rewardType: 'xp' };
  expect(eventPayload(data)).toEqual({ platform: 'kick', rewardType: 'xp' });
  expect(data.type).toBe('xp');
});
