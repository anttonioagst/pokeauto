import { expect, it, vi } from 'vitest';
import type { StateDelta } from '../electron/state-push';
import type { Snapshot } from '../shared/types';
import { selectAccountCount, selectLives } from '../src/components/LivesTab';
import { createSnapshotStore, selectorGetter } from '../src/lib/store';

it('lives tab slices ignore ticks and account deltas, and keep the other platform view', () => {
  const base = {
    accounts: [{ id: 'a', wallet: 1 }],
    config: { lives: { platforms: { twitch: { enabled: true }, kick: { enabled: false } } } },
    lives: { platforms: { twitch: { channels: [] }, kick: { channels: [] } }, auth: {}, today: {}, history: [], channelHistory: [] },
  } as unknown as Snapshot;
  let patch!: (d: StateDelta) => void, tick!: () => void;
  const store = createSnapshotStore(() => ({
    getState: vi.fn(async () => base), onState: () => () => {},
    onTick: (cb) => { tick = cb; return () => {}; },
    subscribeState: (f, p) => { patch = p; f(base); return () => {}; },
  }));
  const off = store.subscribe(() => {});
  const lives = selectorGetter(store, selectLives);
  const count = selectorGetter(store, selectAccountCount);
  const twitch = selectorGetter(store, (s) => s.lives.platforms.twitch);
  const l0 = lives(), t0 = twitch();
  tick();
  patch({ accounts: { 0: { wallet: [5] } } });
  expect(lives()).toBe(l0);
  expect(count()).toBe(1);
  patch({ lives: { platforms: { kick: { channels: [[{ slug: 'x' }]] } } } });
  expect(lives()).not.toBe(l0);
  expect(twitch()).toBe(t0);
  off();
});
