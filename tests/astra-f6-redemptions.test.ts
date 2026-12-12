import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { LiveFarmer } from '../electron/lives/farmer';
import { redemptionJournal } from '../electron/lives/redemptions';
import { DEFAULT_CONFIG } from '../electron/store';

const now = Date.now();
const game = (xp = 0, login = 'user') => [{ pokemons: {}, dex: {}, twitch: { login, bonus: { xp } } }];
const reward = { id: 'r', title: 'PokeIdle XP', cost: 300, available: true, inputRequired: false };
function boot(journal?: ReturnType<typeof redemptionJournal>) {
  const f = new LiveFarmer({ openPlayer: vi.fn(), closePlayer: vi.fn() }, { journal, now: () => now });
  f.sync(game());
  f.applyPoll('twitch', { channels: ['one', 'two'].map(slug => ({ slug, live: true, balance: 1000, rewards: [reward] })) });
  return f;
}

it('serializes competing channels and reconciles the original baseline on restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-f6-'));
  try {
    const journal = redemptionJournal(dir);
    const f = boot(journal);
    const op = f.beginRedeem('twitch', 'one', reward.title, 300, 'xp', 'r')!;
    expect(journal.load()).toMatchObject([{ slug: 'one', rewardId: 'r', state: 'pending' }]);
    expect(f.beginRedeem('twitch', 'two', reward.title, 300, 'xp', 'r')).toBeNull();
    f.finishRedeem(op, true);
    expect(f.manualRedeem('twitch', 'two', 'r')).toMatchObject({ ok: false });
    expect(f.nextRedeem('twitch', { ...DEFAULT_CONFIG.lives.platforms.twitch, redeemReward: 'xp' })).toMatchObject({ action: 'skip', reason: expect.stringContaining('pendente') });
    const restarted = new LiveFarmer({ openPlayer: vi.fn(), closePlayer: vi.fn() }, { journal, now: () => now + 1000 });
    restarted.sync(game(now + 3600000, 'other'));
    expect(restarted.redemptionState('twitch')).toBe('pending');
    restarted.sync(game(now + 3600000));
    expect(journal.load()[0].state).toBe('credited');
    expect(restarted.checkRedeem('twitch').action).toBe('allow');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it('does not send when the durable reservation fails', () => {
  const f = boot({ load: () => [], save: () => { throw new Error('disk'); } });
  expect(f.beginRedeem('twitch', 'one', reward.title, 300, 'xp', 'r')).toBeNull();
});

it('keeps refunds out of gains and preserves the no-credit diagnosis', () => {
  const f = boot();
  f.official.twitch = [{ platform: 'twitch', slug: 'one', name: 'one', source: 'official' }];
  f.reconcile('twitch', { ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, followOfficial: true }, true);
  f.loadNoCredit([{ platform: 'twitch', slug: 'one', until: now + 10000, strikes: 1 }]);
  f.recordRedeem('twitch', 'one', reward.title, 300, 'xp');
  f.applyPoll('twitch', { channels: [{ slug: 'one', live: true, balance: 1000 }] });
  expect(f.redemptionState('twitch')).toBe('refunded');
  expect(f.noCreditUntil('twitch', 'one')).toBe(now + 10000);
  expect(f.view(DEFAULT_CONFIG.lives.platforms).today.twitch.points).toBe(0);
  expect(f.getChannelHistory()[0].points).toBe(0);
});

it('separates a chest, passive points and an unexplained excess from a return', () => {
  const f = boot();
  f.official.twitch = [{ platform: 'twitch', slug: 'one', name: 'one', source: 'official' }];
  f.reconcile('twitch', { ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, followOfficial: true }, true);
  f.recordRedeem('twitch', 'one', reward.title, 300, 'xp');
  f.recordChest('twitch', 'one');
  f.applyPoll('twitch', { channels: [{ slug: 'one', live: true, balance: 1100 }] });
  expect(f.getChannelHistory()[0]).toMatchObject({ points: 70, passive: 20, chestPoints: 50, bonus: 0 });
  expect(f.notes.twitch[0].text).toContain('inconclusiva');
});

it('refreshes a mismatch once then suspends only the affected channel and reward', () => {
  const f = boot();
  expect(f.invalidateOffer('twitch', 'one', 'r')).toBe(true);
  expect(f.manualRedeem('twitch', 'one', 'r').ok).toBe(false);
  expect(f.takeRewardRefreshes('twitch')).toEqual(['one']);
  const refresh = () => f.applyPoll('twitch', { channels: [{ slug: 'one', live: true, balance: 1000, rewards: [reward, { ...reward, id: 'other' }] }] });
  refresh();
  expect(f.manualRedeem('twitch', 'one', 'r').ok).toBe(true);
  expect(f.invalidateOffer('twitch', 'one', 'r')).toBe(false);
  expect(f.takeRewardRefreshes('twitch')).toEqual([]);
  refresh();
  expect(f.manualRedeem('twitch', 'one', 'r').ok).toBe(false);
  expect(f.manualRedeem('twitch', 'one', 'other').ok).toBe(true);
  expect(f.manualRedeem('twitch', 'two', 'r').ok).toBe(true);
});

it('stops on integrity refusal and directs the user to Twitch', async () => {
  const { integrityDenied } = await import('../electron/lives/rejection');
  expect(integrityDenied({ extensions: { challenge: true } })).toBe(true);
  expect(integrityDenied({ errors: [{ message: 'IntegrityCheckFailed' }] })).toBe(true);
  expect(integrityDenied({ data: { redeemCommunityPointsCustomReward: { error: { code: 'INTEGRITY_FAILED' } } } })).toBe(true);
  expect(integrityDenied({ data: { title: 'Integrity' } })).toBe(false);
  const f = boot();
  f.pauseForIntegrity('twitch');
  expect(f.manualRedeem('twitch', 'two', 'r')).toMatchObject({ ok: false, error: expect.stringContaining('interface oficial') });
});
