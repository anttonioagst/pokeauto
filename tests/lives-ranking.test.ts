import { describe, expect, it, vi } from 'vitest';
import { LiveFarmer, type LivesHost } from '../electron/lives/farmer';
import { DEFAULT_CONFIG } from '../electron/store';
import { bonusHours, channelScores, passiveCap, rankChannels, splitGain } from '../shared/livesRanking';
import type { DailyChannelStat, LiveChannel, LivePlatformConfig } from '../shared/types';

const T0 = new Date(2026, 11, 11, 12, 0, 0).getTime();
const day = '2026-12-11';
const stat = (slug: string, min: number, points: number, extra: Partial<DailyChannelStat> = {}): DailyChannelStat =>
  ({ date: day, platform: 'twitch', slug, watchedMs: min * 60_000, points, chests: 0, ...extra });

describe('splitGain', () => {
  it('baú primeiro, depois passivo até o teto, resto é bônus', () => {
    expect(splitGain(60, 60_000, 1, true)).toEqual({ passive: 10, chest: 50, bonus: 0 });
    expect(splitGain(10, 60_000, 0, true)).toEqual({ passive: 10, chest: 0, bonus: 0 });
    expect(splitGain(310, 60_000, 0, true)).toEqual({ passive: 20, chest: 0, bonus: 290 }); // sequência de lives
  });
  it('sem player tocando no intervalo, tudo é bônus', () => {
    expect(splitGain(250, 60_000, 0, false)).toEqual({ passive: 0, chest: 0, bonus: 250 });
  });
  it('o teto do passivo cresce com o intervalo', () => {
    expect(passiveCap(60_000)).toBe(20);
    expect(passiveCap(10 * 60_000)).toBe(60);
  });
});

describe('rankChannels', () => {
  it('ordena por pontos/h, marca amostra curta e estima sub', () => {
    const r = rankChannels([
      stat('a', 30, 100, { chests: 1 }), // registro antigo: 50 baú + 50 passivo
      stat('b', 120, 240, { passive: 240, chestPoints: 0, bonus: 0 }),
      { ...stat('k', 60, 120), platform: 'kick' },
    ], 'twitch', 7, T0);
    expect(r.map((x) => x.slug)).toEqual(['a', 'b']);
    expect(r[0]).toMatchObject({ perHour: 200, passivePerHour: 100, chestPerHour: 100, short: true });
    expect(r[1]).toMatchObject({ perHour: 120, short: false, hoursPerDay: 2, pointsPerDay: 240 });
    const t3 = r[1].withSub.find((s) => s.tier === 'T3')!;
    expect(t3.perHour).toBeCloseTo(240);
    expect(t3.gainPerHour).toBeCloseTo(120);
    const t1 = r[1].withSub.find((s) => s.tier === 'T1')!;
    expect(t1.perHour).toBeCloseTo(144);
  });
  it('bônus não multiplica com sub; Kick dobra', () => {
    const [k] = rankChannels([{ ...stat('axt', 60, 220, { passive: 120, bonus: 100 }), platform: 'kick' }], 'kick', 7, T0);
    expect(k.withSub).toHaveLength(1);
    expect(k.withSub[0].perHour).toBeCloseTo(340);
  });
  it('dia misto (antes e depois da separação) não perde pontos', () => {
    const [x] = rankChannels([stat('a', 60, 130, { chests: 1, passive: 20, chestPoints: 0, bonus: 0 })], 'twitch', 7, T0);
    expect(x.passive + x.chest + x.bonus).toBe(130);
    expect(x.chest).toBe(50);
  });
  it('horas de bônus por pontos', () => {
    expect(bonusHours(600, 300)).toBe(2);
    expect(bonusHours(100, 0)).toBe(0);
  });
  it('canal sem 1 h de amostra recebe a mediana', () => {
    const { scores, fallback } = channelScores([stat('a', 90, 300), stat('b', 90, 150), stat('c', 90, 30), stat('d', 10, 100)], 'twitch', 14, T0);
    expect(scores.has('d')).toBe(false);
    expect(fallback).toBe(100);
  });
});

describe('farmer: medição e escolha por quem paga mais', () => {
  const ch = (slug: string, source: LiveChannel['source'] = 'official'): LiveChannel => ({ platform: 'twitch', slug, name: slug, source });
  const cfg = (patch: Partial<LivePlatformConfig> = {}): LivePlatformConfig => ({ ...DEFAULT_CONFIG.lives.platforms.twitch, enabled: true, followOfficial: true, ...patch });

  function setup() {
    let t = T0;
    const open = vi.fn(); const close = vi.fn();
    const host: LivesHost = { openPlayer: open, closePlayer: close };
    const f = new LiveFarmer(host, { now: () => t });
    return { f, open, close, advance: (sec: number) => { for (let i = 0; i < sec; i++) { t += 1000; f.tick(); } } };
  }

  it('com mais lives do que vagas, toca primeiro o oficial que mais paga', () => {
    const { f, open } = setup();
    f.official.twitch = [ch('low'), ch('mid'), ch('top')];
    f.setChannelHistory([stat('low', 120, 100), stat('mid', 120, 400), stat('top', 120, 700)]);
    f.applyPoll('twitch', { channels: ['low', 'mid', 'top'].map((slug) => ({ slug, live: true })) });
    f.reconcile('twitch', cfg({ maxConcurrent: 2 }), true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['top', 'mid']);
  });

  it('canal próprio continua na frente', () => {
    const { f, open } = setup();
    f.official.twitch = [ch('top')];
    f.setCustomChannels([ch('meu', 'custom')]);
    f.setChannelHistory([stat('top', 120, 700)]);
    f.applyPoll('twitch', { channels: [{ slug: 'meu', live: true }, { slug: 'top', live: true }] });
    f.reconcile('twitch', cfg({ maxConcurrent: 1 }), true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['meu']);
  });

  it('grava a alta de saldo separada em passivo, baú e bônus', () => {
    const { f, advance } = setup();
    f.official.twitch = [ch('a1')];
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1000 }] });
    f.reconcile('twitch', cfg(), true);
    advance(60);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1010 }] });
    f.recordChest('twitch', 'a1');
    advance(60);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1070 }] });
    advance(60);
    f.applyPoll('twitch', { channels: [{ slug: 'a1', live: true, balance: 1370 }] }); // sequência
    const h = f.getChannelHistory().find((x) => x.slug === 'a1')!;
    expect(h).toMatchObject({ points: 370, passive: 40, chestPoints: 50, bonus: 280 });
  });
});
