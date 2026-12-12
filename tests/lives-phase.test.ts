import { describe, expect, it } from 'vitest';
import { livesPhase, platformPhase } from '../shared/livesPhase';
import type { LivePlatformConfig, LivesConfig, LivesPlatformView, LivesView } from '../shared/types';

const pcfg = (enabled: boolean): LivePlatformConfig => ({
  enabled, mode: 'normal', quality160p: true, maxConcurrent: 2, autoClaimBonus: true, followOfficial: true, redeemReward: null,
});
const cfg = (tw: boolean, kk: boolean): LivesConfig => ({
  platforms: { twitch: pcfg(tw), kick: pcfg(kk) },
  enabled: tw || kk, mode: 'normal', quality160p: true, maxConcurrent: 2, autoClaimBonus: true, preferPlatform: 'any', customChannels: [],
});
const pview = (lastPollAt: number | null): LivesPlatformView => ({
  channels: [], officialCount: 0, followingOfficial: true, rewards: [], lastPollAt, pollError: null, lastRedeem: null,
});
const day = { watchedMs: 0, points: 0, chests: 0, activeSessions: 0 };

function view(o: { checked?: boolean; connected?: boolean; polled?: boolean; sessions?: number } = {}): LivesView {
  const auth = { connected: o.connected ?? false, checkedAt: o.checked ? 1 : null };
  const sessions = Array.from({ length: o.sessions ?? 0 }, (_, i) => ({ id: `s${i}`, accountId: 'a', platform: 'twitch' as const, slug: `c${i}`, startedAt: 1, watchedMs: 0 }));
  return {
    auth: { twitch: auth, kick: auth },
    platforms: { twitch: pview(o.polled ? 1 : null), kick: pview(o.polled ? 1 : null) },
    channelHistory: [], channels: [], sessions,
    watchedMsByAccount: {}, watchedMsByPlatform: { twitch: 0, kick: 0 },
    today: { twitch: { ...day, activeSessions: o.sessions ?? 0 }, kick: { ...day } },
    history: [], lastSyncAt: null,
  };
}

describe('livesPhase', () => {
  it('is starting right after launch, before the login check', () => {
    expect(livesPhase(view(), cfg(true, true))).toBe('starting');
  });
  it('is starting while connected but the first poll has not returned', () => {
    expect(livesPhase(view({ checked: true, connected: true }), cfg(true, false))).toBe('starting');
  });
  it('is idle when connected, polled and nothing live', () => {
    expect(livesPhase(view({ checked: true, connected: true, polled: true }), cfg(true, true))).toBe('idle');
  });
  it('is active with a player running', () => {
    expect(livesPhase(view({ checked: true, connected: true, polled: true, sessions: 1 }), cfg(true, true))).toBe('active');
  });
  it('is no-login when checked without an account', () => {
    expect(livesPhase(view({ checked: true }), cfg(true, true))).toBe('no-login');
  });
  it('is off when both platforms are disabled, even before the check', () => {
    expect(livesPhase(view(), cfg(false, false))).toBe('off');
    expect(platformPhase(view(), cfg(true, false), 'kick')).toBe('off');
  });
});
