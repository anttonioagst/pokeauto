// F6 · persistence hygiene, legacy hydration with a fictitious cipher, IPC validation and market reply correlation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FARM_LIMITS } from '../shared/farm';
import type { FarmHistoryV1 } from '../shared/farm';
import { Store } from '../electron/store';
import {
  checkResetArgs, fitHistory, historyBytes, mergeAutopilotPatch, normalizeStoredAutopilot, sanitizeFarmHistory, FarmMarketQueries,
} from '../electron/farm/integration';
import { FX_ACCOUNT_IDS, FX_SPECIES, makeAutopilotConfig, makeFarmHistory, makeOldAccount, makeSegment } from './farm-f1-fixtures';

const live = (id: string = FX_ACCOUNT_IDS[0]): FarmHistoryV1 => ({ ...makeFarmHistory(id), origin: 'live' });
/** Fictitious cipher: never the real safeStorage. */
const codec = { encrypt: (s: string) => 'enc:' + Buffer.from(s).toString('base64'), decrypt: (s: string) => (s.startsWith('enc:') ? Buffer.from(s.slice(4), 'base64').toString() : s) };

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-f6-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('F6 · higiene do histórico', () => {
  it('fixture nunca vira dado medido; histórico vivo passa inteiro e ida/volta em JSON', () => {
    expect(sanitizeFarmHistory(makeFarmHistory(), 'fx-main')).toBeNull();
    const h = live();
    const clean = sanitizeFarmHistory(h, 'fx-main')!;
    expect(clean.segments).toHaveLength(h.segments.length);
    expect(JSON.parse(JSON.stringify(clean))).toEqual(clean);
    expect(sanitizeFarmHistory(JSON.parse(JSON.stringify(clean)), 'fx-main')).toEqual(clean);
  });

  it('descarta campos desconhecidos (token, nick, pacote) em todos os níveis e força a conta dona', () => {
    const h = live() as unknown as Record<string, unknown>;
    const seg = (h.segments as Record<string, unknown>[])[0];
    h.token = 'tok-x';
    seg.raw = { t: 'batalha', ev: [] };
    (seg.context as Record<string, unknown>).nick = 'nick-x';
    (seg.context as Record<string, unknown>).accountId = 'outra-conta';
    (seg.kills as Record<string, unknown>).extra = 'x';
    const clean = sanitizeFarmHistory(h, 'fx-main')!;
    const json = JSON.stringify(clean);
    for (const bad of ['tok-x', 'nick-x', 'batalha', 'outra-conta', '"extra"']) expect(json).not.toContain(bad);
    expect(clean.segments[0].context.accountId).toBe('fx-main');
  });

  it('null, zero e ausente continuam distintos; segmento inválido sai sem derrubar o resto', () => {
    const h = live();
    h.segments[0].kills = { value: 0, by: 'event' };
    h.segments[1].kills = { value: null, by: 'none' };
    (h.segments as unknown[]).push({ visitId: 'x' }, null, 'lixo');
    const clean = sanitizeFarmHistory(h, 'fx-main')!;
    expect(clean.segments).toHaveLength(live().segments.length);
    expect(clean.segments[0].kills.value).toBe(0);
    expect(clean.segments[1].kills.value).toBeNull();
  });

  it('limites de lista e de bytes, os mais antigos saem primeiro', () => {
    const many = Array.from({ length: 300 }, (_, i) => makeSegment({ visitId: `v-${i}`, segmentId: `s-${i}`, startedAt: 1_000 + i, endedAt: 2_000 + i }));
    const h: FarmHistoryV1 = { v: 1, origin: 'live', segments: many, summaries: [], bossObservations: [], updatedAt: 9_999 };
    const clean = sanitizeFarmHistory(h, 'fx-main')!;
    expect(clean.segments).toHaveLength(FARM_LIMITS.maxClosedSegments);
    expect(clean.segments[0].segmentId).toBe(`s-${300 - FARM_LIMITS.maxClosedSegments}`);
    expect(historyBytes(clean)).toBeLessThanOrEqual(FARM_LIMITS.maxFarmHistoryBytes);
    const huge = { ...clean, segments: clean.segments.map((s) => ({ ...s, gaps: [], context: { ...s.context, automation: Array.from({ length: 16 }, (_, i) => ({ id: `auto-${i}-${'x'.repeat(40)}`, on: true })) } })) };
    expect(historyBytes(fitHistory(huge))).toBeLessThanOrEqual(FARM_LIMITS.maxFarmHistoryBytes);
  });
});

describe('F6 · store: legado, cifra e backup intactos', () => {
  it('conta antiga com token cifrado fictício: lê, normaliza objetivo/alvo/modo e grava cifrado com .bak', () => {
    const dir = tmp();
    const old = { ...makeOldAccount('fx-main'), nick: 'nick-x', token: codec.encrypt('tok-ficticio'), autopilot: { ...makeAutopilotConfig(), mode: 'turbo', objective: 'loot', shinyTargetId: -3 } };
    const dirty = { ...live('fx-alt1'), token: 'tok-vazado' };
    const alt = { ...makeOldAccount('fx-alt1'), farmHistory: dirty };
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify([old, alt]));
    const store = new Store(dir, codec);
    const [a, b] = store.loadAccounts();
    expect(a.token).toBe('tok-ficticio');
    expect(a.autopilot.mode).toBe('manual');
    expect(a.autopilot.objective).toBe('xp');
    expect('shinyTargetId' in a.autopilot).toBe(false);
    expect(a.farmHistory).toBeUndefined();
    expect(JSON.stringify(b.farmHistory)).not.toContain('tok-vazado');
    store.saveAccounts([a, b]);
    const disk = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
    expect(disk).not.toContain('tok-ficticio');
    expect(disk).toContain('enc:');
    expect(fs.existsSync(path.join(dir, 'accounts.json.bak'))).toBe(true);
  });

  it('histórico corrompido é descartado e a conta carrega', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify([{ ...makeOldAccount('fx-main'), farmHistory: { v: 9, segments: 'x' } }]));
    const [a] = new Store(dir, codec).loadAccounts();
    expect(a.id).toBe('fx-main');
    expect(a.farmHistory).toBeUndefined();
  });
});

describe('F6 · IPC estreito', () => {
  const has = (id: string) => (FX_ACCOUNT_IDS as readonly string[]).includes(id);
  it('resetMeasurement valida ID e visita antes de tocar no runtime', () => {
    expect(checkResetArgs('fx-main', 'v-1-a', has)).toEqual({ ok: true, id: 'fx-main', visitId: 'v-1-a' });
    expect(checkResetArgs('nope', 'v-1', has)).toEqual({ ok: false, error: 'unknown-account' });
    expect(checkResetArgs({ id: 'fx-main' }, 'v-1', has)).toEqual({ ok: false, error: 'unknown-account' });
    expect(checkResetArgs('../x', 'v-1', has)).toEqual({ ok: false, error: 'unknown-account' });
    expect(checkResetArgs('fx-main', '', has)).toEqual({ ok: false, error: 'visit-mismatch' });
    expect(checkResetArgs('fx-main', 'x'.repeat(200), has)).toEqual({ ok: false, error: 'visit-mismatch' });
    expect(checkResetArgs('fx-main', null, has)).toEqual({ ok: false, error: 'visit-mismatch' });
  });

  it('autopilot:set valida enum, objetivo e espécie; campo inválido mantém o valor guardado', () => {
    const cur = makeAutopilotConfig({ mode: 'meta-rush', objective: 'gold', shinyTargetId: FX_SPECIES.target });
    expect(mergeAutopilotPatch(cur, { mode: 'turbo' }).next.mode).toBe('meta-rush');
    expect(mergeAutopilotPatch(cur, { objective: 'loot' }).next.objective).toBe('gold');
    expect(mergeAutopilotPatch(cur, { objective: 'drops' }).next.objective).toBe('drops');
    expect(mergeAutopilotPatch(cur, { shinyTargetId: 1.5 }).next.shinyTargetId).toBe(FX_SPECIES.target);
    expect(mergeAutopilotPatch(cur, { shinyTargetId: null }).next.shinyTargetId).toBeNull();
    expect(mergeAutopilotPatch(cur, { mode: 'full' })).toMatchObject({ modeChanged: true });
    expect(mergeAutopilotPatch(cur, { lockMin: 'x', benchmarkSec: -1, token: 'x' }).next).toEqual(cur);
    expect(mergeAutopilotPatch(cur, null).next).toBe(cur);
    expect(normalizeStoredAutopilot({ ...cur, mode: 'x' as never, objective: 'y' as never }).mode).toBe('manual');
  });
});

describe('F6 · respostas de mercado correlacionadas', () => {
  it('conta + geração + seq + tipo + item + moeda; resposta de socket antigo ou tardia é recusada', () => {
    const q = new FarmMarketQueries('fx-main');
    expect(q.expect({ generation: 2, seq: 10, type: 'pokemon', itemId: 16, currency: 'orb' }, 0)).toBe(true);
    expect(q.expect({ generation: 2, seq: 11, type: 'item', itemId: 7001, currency: 'gold' }, 0)).toBe(true);
    expect(q.expect({ generation: 2, seq: 12, type: 'item', itemId: 7001, currency: 'diamonds' }, 0)).toBe(false);
    expect(q.take(99, 2, 1)).toEqual({ kind: 'unknown' });
    expect(q.take(10, 3, 1)).toEqual({ kind: 'refused' });     // socket replaced
    expect(q.take(11, 2, 60_000)).toEqual({ kind: 'refused' }); // past the wait
    expect(q.expect({ generation: 2, seq: 13, type: 'pokemon', itemId: 16, currency: 'orb' }, 0)).toBe(true);
    expect(q.take(13, 2, 1).kind).toBe('accepted');
    expect(q.take(13, 2, 2)).toEqual({ kind: 'unknown' });       // consumed once
    // Pokémon in Gems answered: support recorded for Pokémon only; item Gems is never assumed.
    expect(q.support.state('pokemon', 'orb')).toBe('yes');
    expect(q.currencies()).toEqual(['gold']);
    expect(q.rules(undefined).support.orbHistory).toBe(true);
  });
});
