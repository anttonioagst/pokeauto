import { expect, it } from 'vitest';
import { applyDelta, STATE_DELTA, STATE_UPDATE, StatePusher, type StateDelta } from '../electron/state-push';

function receiver() {
  return {
    state: undefined as unknown,
    send(channel: string, data?: unknown) {
      if (channel === STATE_UPDATE) this.state = structuredClone(data);
      if (channel === STATE_DELTA) this.state = applyDelta(this.state, structuredClone(data as StateDelta));
    },
  };
}

it('keeps independent baselines across gaps, reloads and in-place mutations', () => {
  const p = new StatePusher();
  const a = receiver(), b = receiver();
  const snap = { lives: {}, accounts: [{ label: 'João', wallet: 0, status: 'online', bag: 'x'.repeat(500) }], alerts: [] as string[] };
  p.push(snap, [a]);
  p.push(snap, [a, b]);
  expect(b.state).toStrictEqual(snap);
  snap.accounts[0].wallet = 17;
  snap.accounts[0].status = 'idle';
  snap.alerts.push('Atenção');
  expect(p.push(snap, [a])).toBe('delta');
  expect(a.state).toStrictEqual(snap);
  p.push(snap, [a, b]);
  expect(b.state).toStrictEqual(snap);
  snap.accounts.pop();
  p.push(snap, [a, b]);
  expect(b.state).toStrictEqual(snap);
  p.invalidate();
  expect(p.push(snap, [a])).toBe('full');
});

it('replays ten minutes of three accounts and four channels to two windows', () => {
  const p = new StatePusher();
  const main = receiver(), floating = receiver();
  const snap = {
    accounts: Array.from({ length: 3 }, (_, id) => ({
      id, metrics: { xp: 0 }, wallet: { gold: 0 },
      hunts: Array.from({ length: 120 }, (_, i) => ({ slug: 'rota-' + i, minLevel: i, name: 'Região ' + i })),
      decisions: Array.from({ length: 60 }, (_, i) => ({ ts: i, text: 'Decisão ' + i })),
    })),
    lives: { sessions: Array.from({ length: 4 }, (_, id) => ({ id, watchedMs: 0 })) },
  };
  let baseline = 0, jsonMs = 0;
  for (let t = 0; t < 600; t++) {
    snap.accounts[t % 3].metrics.xp += 25;
    snap.accounts[t % 3].wallet.gold += 15;
    for (const session of snap.lives.sessions) session.watchedMs += 1000;
    const sinks = t < 100 ? [main] : [main, floating];
    const start = performance.now();
    const json = JSON.stringify(snap);
    jsonMs += performance.now() - start;
    baseline += Buffer.byteLength(json) * sinks.length;
    p.push(snap, sinks);
    for (const sink of sinks) {
      if (JSON.stringify(sink.state) !== json) throw new Error('Mismatch at ' + t);
    }
  }
  const stats = p.takeStats();
  console.info({ baseline, jsonMs, ...stats });
  expect(stats.bytesSent + stats.bytesSaved).toBe(baseline);
  expect(stats.bytesSent).toBeLessThan(baseline * 0.3);
});

it('reconstructs the preload snapshot before and after React subscribes', async () => {
  const { EventEmitter } = await import('node:events');
  const { vi } = await import('vitest');
  const ipcRenderer = new EventEmitter();
  const exposeInMainWorld = vi.fn();
  vi.doMock('electron', () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }));
  await import('../electron/preload');
  const api = exposeInMainWorld.mock.calls[0][1];
  const sink = { send: (channel: string, data?: unknown) => { ipcRenderer.emit(channel, {}, structuredClone(data)); } };
  const p = new StatePusher();
  const snap = { lives: {}, accounts: [{ wallet: 1, bag: 'a'.repeat(300) }] };
  p.push(snap, [sink]);
  snap.accounts[0].wallet++;
  p.push(snap, [sink]);
  const full = vi.fn(), patch = vi.fn(), publicState = vi.fn();
  const off = api.subscribeState(full, patch);
  const unsubscribe = api.onState(publicState);
  expect(full).toHaveBeenCalledWith(snap);
  snap.accounts[0].wallet++;
  p.push(snap, [sink]);
  expect(publicState).toHaveBeenCalledWith(snap);
  expect(applyDelta(full.mock.calls[0][0], patch.mock.calls[0][0])).toStrictEqual(snap);
  off();
  unsubscribe();
  snap.accounts[0].wallet++;
  p.push(snap, [sink]);
  expect(publicState).toHaveBeenCalledTimes(1);
  expect(patch).toHaveBeenCalledTimes(1);
  vi.doUnmock('electron');
});
