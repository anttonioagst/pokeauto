// Offline harness of F6: fake socket with a read-only tap (generation restarts at 1 per client, like ws-client),
// AccountFarm per account, injected clock. No network, no account, no file outside a temp dir.
import type { FarmHistoryV1 } from '../shared/farm';
import { AccountFarm, type AccountFarmDeps } from '../electron/farm/integration';
import { emptyEstado, mergeEstado, type Dict, type EstadoState, type WsWireEntry } from '../electron/pokeidle/protocol';
import { FX_ITEM, MIN, makeClock } from './farm-f1-fixtures';
import { baseEstado, kill } from './farm-f2-harness';

export { baseEstado, kill };

/** Fake socket: same tap contract as PokeIdleClient.tapWire (generation + seq, frozen entries). */
export class FakeWire {
  readonly taps = new Set<(e: Readonly<WsWireEntry>) => void>();
  readonly sent: Dict[] = [];
  gen = 1;
  private seq = 0;
  estado: EstadoState = emptyEstado();
  constructor(private readonly now: () => number) {}

  tapWire(cb: (e: Readonly<WsWireEntry>) => void): () => void { this.taps.add(cb); return () => { this.taps.delete(cb); }; }
  /** Commands are never expected from the farm; anything here is a failure. */
  send(m: Dict): boolean { this.sent.push(m); return true; }

  push(msg: Dict | null, withEstado = false, status?: 'disconnected'): void {
    const entry: WsWireEntry = Object.freeze({
      generation: this.gen, seq: ++this.seq, receivedAt: this.now(), msg,
      ...(withEstado ? { estado: this.estado as unknown as Dict } : {}), ...(status ? { status } : {}),
    });
    for (const cb of [...this.taps]) cb(entry);
  }

  welcome(estado: Dict = baseEstado()): void { this.estado = mergeEstado(emptyEstado(), { ...estado, cheio: true }); this.push({ t: 'welcome', estado }, true); }
  delta(d: Dict): void { this.estado = mergeEstado(this.estado, d); this.push({ t: 'estado', estado: d }, true); }
  battle(...ev: Dict[]): void { this.push({ t: 'batalha', ev }); }
  campo(slug: string): void { this.push({ t: 'campo.init', huntSlug: slug }); }
  drop(): void { this.push(null, false, 'disconnected'); }
  /** Socket reopened inside the same client. */
  reopen(): void { this.gen += 1; this.seq = 0; }
}

export const SHOP = { ball: { [FX_ITEM.ball]: 200 }, item: { [FX_ITEM.potion]: 50, [FX_ITEM.revive]: 500 } };

export class FarmRig {
  readonly clock = makeClock();
  readonly saved: FarmHistoryV1[] = [];
  readonly logs: { type: string; data: Record<string, unknown> }[] = [];
  readonly tiers: (number | null)[] = [];
  stored: unknown;
  failSave = false;
  farm: AccountFarm;
  wire: FakeWire;

  constructor(readonly accountId: string, stored?: unknown, over: Partial<AccountFarmDeps> = {}) {
    this.stored = stored;
    this.farm = this.make(over);
    this.wire = new FakeWire(() => this.clock.now());
  }

  make(over: Partial<AccountFarmDeps> = {}): AccountFarm {
    return new AccountFarm({
      accountId: this.accountId,
      clock: this.clock,
      shopPrices: () => SHOP,
      load: () => this.stored,
      save: (h) => {
        if (this.failSave) throw new Error('EACCES');
        this.saved.push(h);
        this.stored = JSON.parse(JSON.stringify(h));
      },
      onTier: (t) => { this.tiers.push(t); },
      log: (type, data) => { this.logs.push({ type, data }); },
      ...over,
    });
  }

  /** New client (startClient): a fresh socket whose generation starts at 1 again. */
  connect(): FakeWire {
    this.wire = new FakeWire(() => this.clock.now());
    this.farm.attach(this.wire);
    return this.wire;
  }

  /** stopClient: the socket drop goes through the tap, then the tap goes away. */
  stop(): void { this.wire.drop(); this.farm.detach(); }

  tick(ms: number): void { this.clock.advance(ms); this.farm.tick(); }

  hunt(minutes: number, everyMs = 10_000, over: Dict = {}): void {
    const end = this.clock.now() + minutes * MIN;
    while (this.clock.now() + everyMs <= end) { this.tick(everyMs); this.wire.battle(kill(over)); }
  }
}
