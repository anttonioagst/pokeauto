import { expect, it } from 'vitest';
import type { AccountView } from '../shared/types';
import { nextActions } from '../src/components/PokeIdleDetails';

it('does not recommend changing a manual hunt based on level alone', () => {
  const account = {
    status: 'online', mode: 'light', level: 50, autopilot: { mode: 'manual' },
    huntSlug: 'current', hunts: [{ name: 'Risky', slug: 'risky', minLevel: 49 }],
  } as AccountView;
  expect(nextActions(account, undefined, 0)).toEqual([]);
  expect(nextActions({ ...account, mode: 'visual' }, undefined, 0)[0]).toContain('Modo Leve');
});
