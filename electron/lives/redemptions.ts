import fs from 'node:fs';
import path from 'node:path';
import type { LivePlatform } from '../../shared/types';
import { writeJsonAtomic } from '../store';

export interface Redemption {
  platform: LivePlatform;
  slug: string;
  rewardId: string;
  title: string;
  type: string;
  login: string | null;
  at: number;
  prevUntil: number;
  cost: number;
  after: number | null;
  chests: number;
  state: 'pending' | 'credited' | 'refunded' | 'unknown';
}

function valid(r: Redemption): boolean {
  return !!r && ['kick', 'twitch'].includes(r.platform)
    && [r.slug, r.rewardId, r.title, r.type].every(x => typeof x === 'string' && x.length > 0)
    && (r.login === null || typeof r.login === 'string')
    && [r.at, r.prevUntil, r.cost, r.chests].every(x => Number.isFinite(x) && x >= 0)
    && (r.after === null || Number.isFinite(r.after))
    && ['pending', 'credited', 'refunded', 'unknown'].includes(r.state);
}

export function redemptionJournal(dir: string) {
  const file = path.join(dir, 'lives-redemptions.json');
  return {
    load(): Redemption[] {
      if (!fs.existsSync(file) && !fs.existsSync(file + '.bak')) return [];
      for (const source of [file, file + '.bak']) {
        try {
          const rows = JSON.parse(fs.readFileSync(source, 'utf8'));
          if (Array.isArray(rows) && rows.every(valid)) return rows;
        } catch { /* try backup */ }
      }
      throw new Error('Invalid redemption journal');
    },
    save(rows: Redemption[]) { writeJsonAtomic(file, rows, { backup: true }); },
  };
}

/** The event log spreads the payload after `type`/`ts`: drop those keys so a payload can never rename the event. */
export function eventPayload(data: Record<string, unknown>): Record<string, unknown> {
  const { type: _type, ts: _ts, ...rest } = data;
  return rest;
}
