// Normalizador ordenado (F2): mensagens do socket → eventos de medição, na ordem do socket.
//
// Lê campos confirmados do estado e dos eventos do cliente oficial. Regras:
//  - cada abate leva o slug vigente NAQUELE ponto do lote (kill A / hunt B / kill B não vai tudo para B);
//  - lote de geração antiga é descartado; geração nova suspende a leitura (buraco de conexão) até reconfirmar;
//  - campo ausente vira null, zero observado vira 0;
//  - `capturado` shiny e `shiny.captura` do mesmo fato viram uma captura só;
//  - contadores do estado saem como total (o recorder usa o delta e nunca soma com o evento do mesmo fato).
import type { BoostEffect, FarmArea, FarmContext, FarmEventBase, FarmRawBatch, TeamMember } from '../../../shared/farm';
import { knownOutlandTier } from '../../autopilot/routes-meta';
import { dropsFromEvent } from '../../pokeidle/central';
import { accountPlace, deathSide, isWipeDeath, type Dict, type WsWireEntry } from '../../pokeidle/protocol';
import { SHINY_PAIR_MS, type MeasurementEvent, type UseFamily } from './events';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const NO_ITEMS = new Map<number, Dict>();

const BOOST_KIND: Record<string, BoostEffect['kind']> = { xp: 'xp', pokexp: 'xp', loot: 'loot', captura: 'capture', shiny: 'shiny' };
const CURRENCY = new Set(['gold', 'orb', 'diamonds']);
const MAX_TEAM = 7;

type Partial2 = Partial<Omit<FarmContext, 'accountId'>>;

/** Uma entrada de lote: a do ws-client (com geração, estado mesclado ou queda) ou a mensagem crua. */
function entryOf(raw: unknown): { msg: Dict | null; estado: Dict | null; status: WsWireEntry['status'] | null } | null {
  if (!isObj(raw)) return null;
  if ('msg' in raw || 'status' in raw) {
    const msg = isObj(raw.msg) ? raw.msg : null;
    const estado = isObj(raw.estado) ? raw.estado : null;
    const status = raw.status === 'disconnected' ? 'disconnected' : null;
    return msg || status ? { msg, estado, status } : null;
  }
  return typeof raw.t === 'string' ? { msg: raw, estado: null, status: null } : null;
}

const areaOf = (place: ReturnType<typeof accountPlace>): FarmArea | null => place;
const hunting = (a: FarmArea | null): boolean => a === 'hunt' || a === 'outland';
const elsewhere = (a: FarmArea | null): boolean => a === 'safari' || a === 'tower' || a === 'boss';

/** Lote do ws-client a partir de uma entrada da trilha. Identidade local: geração + sequência. */
export function batchFromWire(entry: Readonly<WsWireEntry>): FarmRawBatch {
  return { batchId: `${entry.generation}:${entry.seq}`, receivedAt: entry.receivedAt, generation: entry.generation, messages: [entry] };
}

export class FarmNormalizer {
  constructor(private readonly isOutlandHunt?: (slug: string) => boolean) {}

  private generation: number | null = null;
  private slug: string | null = null;
  private area: FarmArea | null = null;
  private ctxSig = '';
  private skewMs = 0;
  private counters: { sv: number | null; sc: number | null; xp: number | null } = { sv: null, sc: null, xp: null };
  private shinySignal: { at: number; kind: 'capturado' | 'shiny.captura' } | null = null;

  /** Normaliza um lote inteiro, na ordem. Lote de socket antigo devolve []. */
  normalize(batch: FarmRawBatch): MeasurementEvent[] {
    const out: MeasurementEvent[] = [];
    if (this.generation !== null && batch.generation < this.generation) return out;
    let order = 0;
    const base = (): FarmEventBase => ({
      receivedAt: batch.receivedAt, order: order++, generation: batch.generation,
      ...(batch.batchId !== undefined && batch.batchId !== null ? { batchId: batch.batchId } : {}),
    });
    if (this.generation !== null && batch.generation > this.generation && this.slug !== null) {
      out.push({ ...base(), kind: 'interrupt', why: 'disconnect' });
    }
    if (this.generation === null || batch.generation > this.generation) this.newGeneration(batch.generation);
    for (const raw of batch.messages) {
      const entry = entryOf(raw);
      if (!entry) continue;
      if (entry.status === 'disconnected') {
        if (this.slug !== null || this.area !== null) out.push({ ...base(), kind: 'interrupt', why: 'disconnect' });
        this.newGeneration(batch.generation);
        continue;
      }
      const msg = entry.msg!;
      const t = typeof msg.t === 'string' ? msg.t : '';
      if (t === 'welcome' || t === 'estado') {
        const delta = t === 'welcome' ? (isObj(msg.estado) ? msg.estado : {}) : isObj(msg.estado) ? msg.estado : msg;
        const state = entry.estado ?? delta;
        this.onState(state, delta, t === 'welcome', batch.receivedAt, base, out);
      } else if (t === 'campo.init') {
        const slug = str(msg.huntSlug) ?? str(msg.hunt);
        if (slug) this.arrive(slug, 'echo', base, out);
      } else if (t === 'batalha') {
        this.onBattle(msg, batch.receivedAt, base, out);
      }
    }
    return out;
  }

  private newGeneration(gen: number): void {
    this.generation = gen;
    this.slug = null;
    this.area = null;
    this.ctxSig = '';
    this.counters = { sv: null, sc: null, xp: null };
    this.shinySignal = null;
  }

  private arrive(slug: string, origin: 'echo' | 'state' | 'welcome', base: () => FarmEventBase, out: MeasurementEvent[]): void {
    this.slug = slug;
    if (this.isOutlandHunt?.(slug) || /^outland/i.test(slug)) this.area = 'outland';
    else this.area = 'hunt';
    out.push({ ...base(), kind: 'arrival-confirmed', slug, origin });
  }

  private onState(e: Dict, delta: Dict, welcome: boolean, receivedAt: number, base: () => FarmEventBase, out: MeasurementEvent[]): void {
    const srv = fin(e.servidorAgora);
    if (srv !== null && srv > 0) this.skewMs = receivedAt - srv;
    const ctx = readContext(e, receivedAt - this.skewMs, this.skewMs, this.isOutlandHunt);
    const sig = JSON.stringify(ctx);
    if (sig !== this.ctxSig) {
      this.ctxSig = sig;
      out.push({ ...base(), kind: 'state', context: ctx });
    }
    const prevArea = this.area;
    const area = 'area' in ctx ? ctx.area ?? null : prevArea;
    const slug = 'slug' in ctx ? ctx.slug ?? null : this.slug;
    if (area === 'center' && prevArea !== 'center') out.push({ ...base(), kind: 'interrupt', why: 'center' });
    else if (elsewhere(area) && !elsewhere(prevArea)) out.push({ ...base(), kind: 'interrupt', why: 'other-area' });
    this.area = area;
    // Chegada pelo estado: slug novo, volta do Centro/outra área, ou welcome (reancora depois de reconectar).
    if (hunting(area) && slug && (welcome || slug !== this.slug || !hunting(prevArea))) this.arrive(slug, welcome ? 'welcome' : 'state', base, out);
    this.onCounters(e, delta, welcome, base, out);
  }

  private onCounters(e: Dict, delta: Dict, welcome: boolean, base: () => FarmEventBase, out: MeasurementEvent[]): void {
    const dexTouched = welcome || delta.cheio === true || 'pokedex' in delta || 'dexMud' in delta || 'dexFora' in delta || this.counters.sv === null;
    // Só com a Pokédex inteira do jogo (mesma regra de readTrainerProfile): dexMud sozinho seria parcial.
    if (dexTouched && isObj(e.pokedex)) {
      const dex = { ...e.pokedex, ...(isObj(e.dex) ? e.dex : {}) };
      let sv = 0, sc = 0;
      for (const v of Object.values(dex)) {
        if (!isObj(v)) continue;
        sv += Math.max(0, fin(v.sv) ?? 0);
        sc += Math.max(0, fin(v.sc) ?? 0);
      }
      if (sv !== this.counters.sv) { this.counters.sv = sv; out.push({ ...base(), kind: 'counter', counter: 'shiny-seen', total: sv }); }
      if (sc !== this.counters.sc) { this.counters.sc = sc; out.push({ ...base(), kind: 'counter', counter: 'shiny-caught', total: sc }); }
    }
    const xp = fin(e.xp);
    if (xp !== null && xp !== this.counters.xp) { this.counters.xp = xp; out.push({ ...base(), kind: 'counter', counter: 'trainer-xp', total: xp }); }
  }

  private onBattle(msg: Dict, receivedAt: number, base: () => FarmEventBase, out: MeasurementEvent[]): void {
    const evs = Array.isArray(msg.ev) ? (msg.ev as unknown[]) : [];
    for (const raw of evs) {
      if (!isObj(raw)) continue;
      const k = typeof raw.k === 'string' ? raw.k : typeof raw.t === 'string' ? raw.t : typeof raw.tipo === 'string' ? raw.tipo : '';
      switch (k) {
        case 'hunt': {
          const slug = str(raw.slug);
          if (slug) this.arrive(slug, 'echo', base, out);
          break;
        }
        case 'morte': {
          const side = deathSide(raw);
          if (side === 'safari') break;
          if (side === 'own') {
            out.push({ ...base(), kind: 'combat', outcome: 'death', slug: this.slug });
            if (isWipeDeath(raw)) out.push({ ...base(), kind: 'combat', outcome: 'wipe', slug: this.slug });
            break;
          }
          out.push({ ...base(), kind: 'combat', outcome: 'kill', slug: this.slug, xp: battleXp(raw), gold: battleGold(raw), drops: drops(raw) });
          break;
        }
        case 'wipe':
          out.push({ ...base(), kind: 'combat', outcome: 'wipe', slug: this.slug });
          break;
        case 'bossMorto':
          out.push({ ...base(), kind: 'combat', outcome: 'boss-kill', slug: this.slug, xp: battleXp(raw), gold: fin(raw.ouro), drops: drops(raw) });
          break;
        case 'capturado': {
          const pk = isObj(raw.pokemon) ? raw.pokemon : null;
          const shiny = pk?.shiny === true;
          if (shiny && this.pairShiny('capturado', receivedAt)) break;
          out.push({ ...base(), kind: 'combat', outcome: 'capture', slug: this.slug, shiny, speciesId: pk ? fin(pk.speciesId) : null });
          break;
        }
        case 'shiny.captura':
          if (this.pairShiny('shiny.captura', receivedAt)) break;
          out.push({ ...base(), kind: 'combat', outcome: 'capture', slug: this.slug, shiny: true, speciesId: null });
          break;
        case 'bola':
        case 'cura':
        case 'revive': {
          const family: UseFamily = k === 'bola' ? 'ball' : k === 'cura' ? 'heal' : 'revive';
          out.push({ ...base(), kind: 'use', family, itemId: fin(k === 'bola' ? raw.ballId : raw.itemId), qty: 1 });
          break;
        }
        case 'marketVendido': {
          const moeda = raw.moeda === undefined ? 'gold' : str(raw.moeda);
          const value = fin(raw.valor);
          out.push({ ...base(), kind: 'move', moveKind: 'sale', money: moeda && CURRENCY.has(moeda) ? { [moeda]: value } : {} });
          break;
        }
        case 'venda':
          out.push({ ...base(), kind: 'move', moveKind: 'sale', money: { gold: fin(raw.valor ?? raw.ouro ?? raw.preco) } });
          break;
        default:
          break;
      }
    }
  }

  /** Segundo sinal da mesma captura shiny dentro da janela: descarta e consome o par. */
  private pairShiny(kind: 'capturado' | 'shiny.captura', at: number): boolean {
    const prev = this.shinySignal;
    if (prev && prev.kind !== kind && at - prev.at <= SHINY_PAIR_MS) { this.shinySignal = null; return true; }
    this.shinySignal = { at, kind };
    return false;
  }
}

/** XP do treinador pela regra do MetricsTracker; XP do ativo só com `xpPokemon` (ausente = null, não 0). */
function battleXp(ev: Dict): { trainer: number | null; active: number | null } {
  return { trainer: fin(ev.xpTreinador ?? ev.xp ?? ev.exp), active: fin(ev.xpPokemon) };
}

/** Ouro + loot do abate. Os dois ausentes = desconhecido; um zero observado fica 0. */
function battleGold(ev: Dict): number | null {
  const a = fin(ev.ouro), b = fin(ev.ouroLoot);
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

function drops(ev: Dict): { itemId: number; qty: number; by: 'event' }[] {
  return dropsFromEvent(ev, NO_ITEMS).map((d) => ({ itemId: d.itemId, qty: d.qty, by: 'event' as const }));
}

/**
 * Contexto que separa leituras: indivíduo em campo, equipe, boosts ativos, evento, sazonal e automação.
 * Só entra a chave cujo campo veio no estado. Horário de expiração vai em relógio local (servidor + skew).
 */
export function readContext(e: Dict, serverNow: number, skewMs: number, isOutlandHunt?: (slug: string) => boolean): Partial2 {
  const ctx: Partial2 = {};
  if ('huntSlug' in e) ctx.slug = str(e.huntSlug);
  if ('noCentro' in e || 'safari' in e || 'torre' in e || 'boss' in e || 'huntSlug' in e) ctx.area = areaOf(accountPlace(e, null));
  if (ctx.area === 'hunt' && ctx.slug && isOutlandHunt?.(ctx.slug)) ctx.area = 'outland';
  if (ctx.area === 'hunt') ctx.tier = null;
  if (ctx.area === 'outland' && typeof e.outlandTier === 'number' && knownOutlandTier(e.outlandTier)) {
    ctx.tier = { current: e.outlandTier, allowedMax: null, nextLevel: null, multiplier: null, source: 'state', baseKnown: false };
  }
  if ('level' in e) ctx.trainerLevel = fin(e.level);
  if ('pokemons' in e || 'activeId' in e) {
    const list = (isObj(e.pokemons) ? Object.values(e.pokemons) : Array.isArray(e.pokemons) ? e.pokemons : []).filter(isObj);
    const activeId = fin(e.activeId);
    const member = (p: Dict, role: TeamMember['role']): TeamMember => ({
      pokemonId: fin(p.id), speciesId: fin(p.speciesId), level: fin(p.level) ?? fin(p.nivel), eligible: null, role,
    });
    const act = activeId === null ? null : list.find((p) => fin(p.id) === activeId) ?? null;
    ctx.active = act ? member(act, 'active') : null;
    ctx.team = list.filter((p) => p.slot !== null && p.slot !== undefined)
      .sort((a, b) => (fin(a.slot) ?? 99) - (fin(b.slot) ?? 99))
      .map((p) => member(p, activeId !== null && fin(p.id) === activeId ? 'active' : 'reserve'))
      .slice(0, MAX_TEAM);
  }
  if ('loja' in e || 'evento' in e || 'twitch' in e || 'kick' in e) ctx.boosts = readBoosts(e, serverNow, skewMs);
  if ('diaSazonal' in e) ctx.seasonal = { effectId: isObj(e.diaSazonal) ? str(e.diaSazonal.tipo) : null, dayKey: null };
  if ('automation' in e) {
    const a = isObj(e.automation) ? e.automation : {};
    const flag = (...keys: string[]): boolean | null => {
      const seen = keys.filter((k) => typeof a[k] === 'boolean');
      return seen.length ? seen.some((k) => a[k] === true) : null;
    };
    ctx.automation = [
      { id: 'auto-ball', on: flag('autoBall', 'autoBallAteCapturar', 'autoBallSemParar') },
      { id: 'auto-potion', on: flag('autoPotion') },
      { id: 'auto-revive', on: flag('autoRevive') },
    ];
  }
  return ctx;
}

/** Boosts ativos agora (bag.ts): pausados não contam, multiplicador nunca presumido. */
function readBoosts(e: Dict, serverNow: number, skewMs: number): BoostEffect[] {
  const out: BoostEffect[] = [];
  const local = (until: number) => until + skewMs;
  const loja = isObj(e.loja) ? e.loja : {};
  const shop = isObj(loja.boosts) ? loja.boosts : {};
  for (const [key, v] of Object.entries(shop)) {
    const until = fin(v) ?? 0;
    if (until > serverNow) out.push({ id: `boost:${key}`, kind: BOOST_KIND[key] ?? 'other', multiplier: null, expiresAt: local(until), source: 'state' });
  }
  const vipUntil = fin(loja.vipAte) ?? 0;
  if (loja.vip === true && (vipUntil <= 0 || vipUntil > serverNow)) {
    out.push({ id: 'vip', kind: 'xp', multiplier: null, expiresAt: vipUntil > 0 ? local(vipUntil) : null, source: 'state' });
  }
  for (const platform of ['twitch', 'kick'] as const) {
    const b = isObj(e[platform]) ? (e[platform] as Dict).bonus : null;
    if (!isObj(b)) continue;
    for (const [type, v] of Object.entries(b)) {
      const until = fin(v) ?? 0;
      if (until > serverNow) out.push({ id: `${platform}:${type}`, kind: 'other', multiplier: null, expiresAt: local(until), source: 'state' });
    }
  }
  const ev = isObj(e.evento) ? e.evento : null;
  const evUntil = fin(ev?.terminaEm) ?? 0;
  if (ev && evUntil > serverNow) out.push({ id: 'evento', kind: 'event', multiplier: null, expiresAt: local(evUntil), source: 'state' });
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
