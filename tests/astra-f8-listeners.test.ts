import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { InsightsHub, type InsightSource } from '../electron/insights';

const client = () => Object.assign(new EventEmitter(), { estado: {}, catalogs: {} });
const events = ['batalha', 'message', 'estado'];
const battle = { ev: [{ k: 'morte', ouro: 7 }] };

it('detaches only the hub listeners over 50 reconnects and retains daily totals', () => {
  const source: InsightSource = { record: { id: 'a' }, client: null };
  const hub = new InsightsHub(() => [source]);
  const rss = process.memoryUsage.rss();
  const cpu = process.cpuUsage();
  let peak = rss;
  for (let i = 0; i < 50; i++) {
    const c = client();
    c.on('message', () => {});
    source.client = c;
    hub.attach();
    hub.attach();
    expect(events.map(k => c.listenerCount(k))).toEqual([1, 2, 1]);
    c.emit('batalha', battle);
    source.client = null;
    hub.attach();
    expect(events.map(k => c.listenerCount(k))).toEqual([0, 1, 0]);
    c.emit('batalha', battle);
    expect(hub.view().accounts.a.today.gold).toBe((i + 1) * 7);
    peak = Math.max(peak, process.memoryUsage.rss());
  }
  console.info({ rss, peak, end: process.memoryUsage.rss(), cpuUs: process.cpuUsage(cpu) });
});

it('releases replaced clients and removes daily totals only on account removal', () => {
  const a = client(), b = client();
  const sources = [{ record: { id: 'a' }, client: a }];
  const hub = new InsightsHub(() => sources);
  hub.attach();
  a.emit('batalha', battle);
  sources[0].client = b;
  hub.attach();
  expect(a.eventNames()).toEqual([]);
  expect(hub.view().accounts.a.today.gold).toBe(7);
  sources.pop();
  hub.attach();
  expect(b.eventNames()).toEqual([]);
  sources.push({ record: { id: 'a' }, client: client() });
  expect(hub.view().accounts.a.today.gold).toBe(0);
});

it('store: ticks reach only whole-snapshot readers; deltas keep untouched slices; desync resyncs', async () => {
  const { createSnapshotStore, rootGetter, selectorGetter } = await import('../src/lib/store');
  const { applyDelta } = await import('../electron/state-push');
  type Snap = import('../shared/types').Snapshot;
  const base = { accounts: [{ id: 'a', wallet: 1 }, { id: 'b', wallet: 2 }], lives: {} } as unknown as Snap;
  let full!: (s: Snap) => void, patch!: (d: import('../electron/state-push').StateDelta) => void, tick!: () => void;
  const getState = vi.fn(async () => base);
  const store = createSnapshotStore(() => ({
    getState, onState: () => () => {},
    onTick: (cb) => { tick = cb; return () => {}; },
    subscribeState: (f, p) => { full = f; patch = p; f(base); return () => {}; },
  }));
  const notify = vi.fn();
  const off = store.subscribe(notify);
  const root = rootGetter(store);
  const b = selectorGetter(store, s => (s.accounts as unknown as { id: string }[]).find(x => x.id === 'b'));
  const r0 = root(), b0 = b();
  notify.mockClear();
  tick();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(b()).toBe(b0); // selector untouched by a tick
  expect(root()).not.toBe(r0); // clocks still advance for root readers
  patch({ accounts: { 0: { wallet: [5] } } });
  expect(b()).toBe(b0); // account b kept its reference
  expect((store.current()!.accounts[0] as unknown as { wallet: number }).wallet).toBe(5);
  expect(applyDelta(base, { accounts: { 1: { wallet: [9] } } }).accounts[0]).toBe(base.accounts[0]);
  patch({ nope: [1] }); // out of step: falls back to a full read
  await Promise.resolve(); await Promise.resolve();
  expect(getState).toHaveBeenCalled();
  expect(store.current()).toBe(base);
  full({ ...base });
  off();
  expect(store.current()).toBeNull();
});
