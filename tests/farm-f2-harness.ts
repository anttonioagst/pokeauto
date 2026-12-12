// Harness offline de F2: socket simulado (estado mesclado, geração e sequência) → FarmTrail → FarmRecorder.
// Nada aqui toca rede, conta ou arquivo. Dados fictícios das fixtures de F1.
import type { BattleUseInput, FamilyCost, PriceBattleUse } from '../shared/farm';
import { createFarmRecorder, FarmTrail, type AccountFarmRecorder } from '../electron/farm/measurement';
import type { MeasurementEvent } from '../electron/farm/measurement';
import { emptyEstado, mergeEstado, type Dict, type EstadoState } from '../electron/pokeidle/protocol';
import { FX_ITEM, FX_SLUGS, FX_SPECIES, MIN, T0, makeClock } from './farm-f1-fixtures';

/** Referência local do custo por uso (F3 extrai a de produção; aqui só para o contrato compilar e medir). */
export const refPriceBattleUse: PriceBattleUse = (input: BattleUseInput) => {
  const fam = (list: BattleUseInput['balls']): FamilyCost => {
    let units = 0, cost = 0, unknown = false;
    for (const x of list) {
      units += x.qty;
      const p = input.prices[x.itemId];
      if (p === null || p === undefined) unknown = true; else cost += p * x.qty;
    }
    return { units: { value: units, by: 'event' }, cost: unknown ? null : cost, unknownCost: unknown };
  };
  const ball = fam(input.balls), heal = fam(input.potions), revive = fam(input.revives);
  const unknownCost = ball.unknownCost || heal.unknownCost || revive.unknownCost;
  return { ball, heal, revive, total: unknownCost ? null : (ball.cost ?? 0) + (heal.cost ?? 0) + (revive.cost ?? 0), unknownCost };
};

export const PRICES = { [FX_ITEM.ball]: 200, [FX_ITEM.potion]: 50, [FX_ITEM.revive]: 500 };

export const kill = (over: Dict = {}): Dict => ({ k: 'morte', quem: 'selvagem', xp: 100, xpTreinador: 150, xpPokemon: 120, ouro: 40, ouroLoot: 10, ...over });

/** Pokémon fictício com id individual (dois indivíduos podem ter a mesma espécie). */
export const pk = (id: number, slot: number | null, speciesId: number = FX_SPECIES.other): Dict => ({ id, speciesId, level: 60, slot });

export function baseEstado(over: Dict = {}): Dict {
  return {
    level: 80, xp: 1_000_000, huntSlug: FX_SLUGS.a, activeId: 1, servidorAgora: T0,
    pokemons: { 1: pk(1, 0), 3: pk(3, 1, FX_SPECIES.reserve) },
    pokedex: { 9101: { sv: 2, sc: 1, k: 10 } }, loja: { boosts: {} }, automation: { autoBall: true, autoPotion: true, autoRevive: true },
    ...over,
  };
}

export class Harness {
  readonly clock = makeClock();
  readonly trail = new FarmTrail();
  readonly rec: AccountFarmRecorder;
  readonly seen: MeasurementEvent[] = [];
  gen = 1;
  private seq = 0;
  estado: EstadoState = emptyEstado();

  constructor(readonly accountId = 'fx-main', opts: { prices?: Record<number, number | null>; idleGapMs?: number } = {}) {
    this.rec = createFarmRecorder({ clock: this.clock, accountId, priceBattleUse: refPriceBattleUse }, { shopPrices: () => opts.prices ?? PRICES, idleGapMs: opts.idleGapMs });
    this.trail.subscribe((evs) => { this.seen.push(...evs); this.rec.ingest(evs); });
  }

  private push(msg: Dict | null, withEstado: boolean, status?: 'disconnected') {
    return this.trail.push({ generation: this.gen, seq: ++this.seq, receivedAt: this.clock.now(), msg, ...(withEstado ? { estado: this.estado as unknown as Dict } : {}), ...(status ? { status } : {}) });
  }

  welcome(estado: Dict = baseEstado()) {
    this.estado = mergeEstado(emptyEstado(), { ...estado, cheio: true });
    return this.push({ t: 'welcome', estado }, true);
  }

  delta(d: Dict) {
    this.estado = mergeEstado(this.estado, d);
    return this.push({ t: 'estado', estado: d }, true);
  }

  battle(...ev: Dict[]) { return this.push({ t: 'batalha', ev }, false); }
  campo(slug: string) { return this.push({ t: 'campo.init', huntSlug: slug }, false); }
  disconnect() { return this.push(null, false, 'disconnected'); }
  reconnect() { this.gen += 1; this.seq = 0; }

  /** Avança `ms` e roda o tick do recorder. */
  tick(ms: number) { this.clock.advance(ms); this.rec.checkpoint(); }

  /** Caça `minutes` minutos com um abate a cada `everyMs`. */
  hunt(minutes: number, everyMs = 10_000, over: Dict = {}) {
    const end = this.clock.now() + minutes * MIN;
    while (this.clock.now() + everyMs <= end) { this.tick(everyMs); this.battle(kill(over)); }
  }

  get current() { return this.rec.snapshot().current; }
  get history() { return this.rec.snapshot().history; }
}
