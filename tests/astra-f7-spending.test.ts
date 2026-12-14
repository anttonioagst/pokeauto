import { expect, it } from 'vitest';
import type { AccountView } from '../shared/types';
import { spendingWarning } from '../src/components/ExtensionsView';

const account = {
  market: { enabled: true, dryRun: true, maxListingsPerDay: 3, maxSpendPerRun: 50, maxSpendPerDay: 200, minGoldReserve: 20 },
  automation: {
    sniper: { enabled: true, dryRun: true, dailyGoldCap: 300, minGoldReserve: 40 },
    routinesConfig: { enabled: true, raid: true, raidSpendToken: false },
  },
} as AccountView;

it('requires consent for real mode and reactivation, but not simulation', () => {
  expect(spendingWarning(account, { kind: 'Mercado', patch: { dryRun: false } })).toContain('200');
  expect(spendingWarning(account, { kind: 'Rotom Sniper', patch: { dryRun: false } })).toContain('300');
  const real = { ...account, market: { ...account.market, enabled: false, dryRun: false } };
  expect(spendingWarning(real, { kind: 'Mercado', patch: { enabled: true } })).toContain('50');
  expect(spendingWarning(real, { kind: 'Mercado', patch: { dryRun: true } })).toBeNull();
  expect(spendingWarning(account, { kind: 'Rotom Sniper', patch: { enabled: true } })).toBeNull();
});

it('requires consent for token use and later raid reactivation', () => {
  expect(spendingWarning(account, { kind: 'Raid', patch: { raidSpendToken: true } })).toContain('1 Boss Token');
  const routinesConfig = { ...account.automation.routinesConfig, raidSpendToken: true, raid: false };
  const real = { ...account, automation: { ...account.automation, routinesConfig } };
  expect(spendingWarning(real, { kind: 'Raid', patch: { raid: true } })).toContain('1 Boss Token');
  expect(spendingWarning(real, { kind: 'Raid', patch: { raidSpendToken: false } })).toBeNull();
});

it('confirms automatic upgrades separately from listing permissions', () => {
  const sniper = { ...account.automation.sniper, dryRun: false };
  const real = { ...account, automation: { ...account.automation, sniper } };
  expect(spendingWarning(real, { kind: 'Rotom Sniper', patch: { autoUpgrades: true } })).toContain('fragmentos');
  expect(spendingWarning(real, { kind: 'Rotom Sniper', patch: { autoUpgrades: false } })).toBeNull();
});
