import { expect, it } from 'vitest';
import type { AccountView } from '../shared/types';
import { accountStateLabel, isAccountOpen, isAutomating } from '../src/components/shellData';

const online = { active: true, status: 'online', mode: 'light', automation: { online: true } } as AccountView;

it('separates open windows, connections and automation', () => {
  expect(isAutomating(online)).toBe(true);
  for (const patch of [{ halted: 'session' }, { paused: true }, { globalPaused: true }, { backoffUntil: Date.now() + 5000 }, { online: false }]) {
    const account = { ...online, automation: { ...online.automation, ...patch } };
    expect(isAccountOpen(account)).toBe(true);
    expect(isAutomating(account)).toBe(false);
    expect(accountStateLabel(account)).not.toBe('Automatizando');
  }
  expect(isAutomating({ ...online, mode: 'visual' })).toBe(false);
  expect(isAutomating({ ...online, status: 'connecting' })).toBe(false);
});
