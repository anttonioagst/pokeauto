// Deriva, do estado do jogo e dos eventos de batalha que o app já recebe, o que a interface mostra por conta:
// bônus ativos, inventário com preço e o que rendeu no dia. Não envia nada ao jogo.
import type { EventEmitter } from 'node:events';
import type {
  AccountInsights, BoostInfo, BoostKey, BoostSource, DayTally, DropTally, InsightsView, ItemStack,
} from '../shared/insights';
import { GAME_ASSET_BASE } from '../shared/insights';

type Dict = Record<string, unknown>;
const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const num = (v: unknown): number => fin(v) ?? 0;
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : v == null ? d : String(v));

/** Categorias que são insumo de caça: não entram no "vale vender". */
const SUPPLY = new Set(['heal', 'revive', 'ball', 'pokeball', 'bola']);

export interface CatalogEntry { name: string; npcPrice: number; category: string; icon: string | null }

/** Ícones que o cliente do jogo fixa por id (ICONES_ITEM_FIXOS), acima do que o catálogo diz. */
const FIXED_ICONS: Record<string, string> = {
  '30': 'site/assets/items/dark_gem.png',
  '63': 'site/assets/items/goggles.png',
  '47': 'site/assets/items/farfetchd_stick.png',
  '5041': 'site/assets/items/farfetchd_stick.png',
  '70070': '/img/itens/golden-potion.png',
  '70000': '/img/itens/boss-token.png',
};

export function parseCatalog(itensNossos: unknown): Map<string, CatalogEntry> {
  const out = new Map<string, CatalogEntry>();
  for (const raw of Array.isArray(itensNossos) ? itensNossos : []) {
    if (!isObj(raw)) continue;
    const id = fin(raw.id);
    if (id === null) continue;
    out.set(String(id), {
      name: str(raw.name) || str(raw.nome) || `Item ${id}`,
      npcPrice: Math.max(0, num(raw.npcPrice)),
      category: str(raw.category),
      icon: FIXED_ICONS[String(id)] ?? (str(raw.icon) || null),
    });
  }
  return out;
}

export const dayKey = (ts: number): string => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const emptyTally = (now: number): DayTally => ({ day: dayKey(now), gold: 0, kills: 0, captures: 0, shinies: [], drops: [], sales: [], since: now, observedMs: 0, sessionMs: 0, coverage: 0 });

const SALES_KEPT = 30;

/** Soma o que a batalha rendeu no dia: ouro, abates, capturas, drops por item e vendas. */
export class DayTracker {
  tally: DayTally;
  private lastObservation: number | null = null;
  private dropMap = new Map<string, DropTally>();
  constructor(now = Date.now(), private catalog: () => Map<string, CatalogEntry> = () => new Map()) { this.tally = emptyTally(now); }

  private roll(now: number): void {
    if (dayKey(now) === this.tally.day) return;
    this.tally = emptyTally(now);
    this.dropMap.clear();
    this.lastObservation = null;
  }

  observe(now = Date.now()): void {
    this.roll(now);
    if (this.lastObservation !== null) {
      const gap = now - this.lastObservation;
      if (gap < 0) return;
      if (gap <= 90_000) this.tally.observedMs += gap;
    }
    this.lastObservation = now;
  }

  disconnect(): void { this.lastObservation = null; }

  private addDrops(drops: unknown): void {
    if (!Array.isArray(drops)) return;
    const cat = this.catalog();
    for (const d of drops) {
      if (!isObj(d)) continue;
      const qty = Math.max(0, Math.floor(num(d.qtd ?? d.qty ?? d.quantidade ?? 1)));
      if (!qty) continue;
      const id = fin(d.itemId ?? d.id);
      let key = id !== null ? String(id) : '';
      const nome = str(d.nome ?? d.name);
      // Drop só com nome: acha o id pelo catálogo; sem achar, agrupa pelo nome.
      if (!key && nome) { for (const [cid, c] of cat) if (c.name.toLowerCase() === nome.toLowerCase()) { key = cid; break; } }
      const groupKey = key || `n:${nome}`;
      if (!key && !nome) continue;
      const entry = key ? cat.get(key) : undefined;
      const cur = this.dropMap.get(groupKey);
      if (cur) { cur.qty += qty; continue; }
      this.dropMap.set(groupKey, { id: groupKey, name: entry?.name ?? (nome || `Item ${key}`), qty, npcPrice: entry?.npcPrice ?? 0, icon: entry?.icon ?? null });
    }
    this.tally.drops = [...this.dropMap.values()].sort((a, b) => b.npcPrice * b.qty - a.npcPrice * a.qty || b.qty - a.qty);
  }

  ingest(msg: Dict, now = Date.now()): void {
    this.observe(now);
    const evs = Array.isArray(msg.ev) ? (msg.ev as unknown[]) : [];
    for (const raw of evs) {
      if (!isObj(raw)) continue;
      const type = str(raw.k ?? raw.t ?? raw.tipo);
      switch (type) {
        case 'morte': {
          const own = raw.quem !== undefined ? raw.quem !== 'selvagem' : (raw.lado === 'time' || raw.lado === 'jogador' || raw.lado === 'player' || raw.aliado === true || raw.proprio === true);
          if (own || raw.safari === true) break;
          this.tally.kills++;
          this.tally.gold += Math.max(0, num(raw.ouro) + num(raw.ouroLoot));
          this.addDrops(raw.drops);
          break;
        }
        case 'bossMorto':
          this.tally.gold += Math.max(0, num(raw.ouro));
          this.addDrops(raw.drops);
          break;
        case 'capturado': {
          this.tally.captures++;
          if (isObj(raw.pokemon) && raw.pokemon.shiny === true) this.tally.shinies.push(str(raw.pokemon.nome ?? raw.pokemon.especie, 'Shiny'));
          break;
        }
        case 'shiny.captura':
          this.tally.shinies.push(str(raw.nome ?? raw.especie ?? raw.slug, 'Shiny'));
          break;
        case 'marketVendido':
          this.tally.sales.unshift({ description: str(raw.descricao, 'Venda no mercado'), value: num(raw.valor), currency: str(raw.moeda, 'gold'), ts: now });
          break;
        case 'venda':
          this.tally.sales.unshift({ description: str(raw.nome ?? raw.item, 'Venda'), value: num(raw.valor ?? raw.ouro ?? raw.preco), currency: 'gold', ts: now });
          break;
        default: break;
      }
    }
    if (this.tally.sales.length > SALES_KEPT) this.tally.sales.length = SALES_KEPT;
  }

  view(now = Date.now()): DayTally {
    this.roll(now);
    const sessionMs = Math.max(0, now - this.tally.since);
    return { ...this.tally, sessionMs, coverage: sessionMs ? this.tally.observedMs / sessionMs : 0 };
  }
}

const BOOST_KEYS: BoostKey[] = ['xp', 'pokexp', 'loot', 'captura', 'shiny'];

/**
 * Bônus ainda vigentes. O jogo guarda o fim em relógio do servidor; `skew` (local − servidor) leva ao relógio local.
 * Loja: `loja.boosts[chave]`. Twitch/Kick: `twitch.bonus` e `kick.bonus` (xp, captura, shiny).
 */
export function readBoosts(estado: Dict, skew: number, now = Date.now()): BoostInfo[] {
  const out: BoostInfo[] = [];
  const add = (source: BoostSource, bag: unknown, keys: readonly BoostKey[]) => {
    if (!isObj(bag)) return;
    for (const key of keys) {
      const at = num(bag[key]);
      const until = at + skew;
      if (at > 0 && until > now) out.push({ key, source, until });
    }
  };
  add('loja', isObj(estado.loja) ? estado.loja.boosts : null, BOOST_KEYS);
  add('twitch', isObj(estado.twitch) ? estado.twitch.bonus : null, ['xp', 'captura', 'shiny']);
  add('kick', isObj(estado.kick) ? estado.kick.bonus : null, ['xp', 'captura', 'shiny']);
  return out.sort((a, b) => a.until - b.until);
}

export function readInventory(estado: Dict, catalog: Map<string, CatalogEntry>): { top: ItemStack[]; value: number } {
  const items = isObj(estado.items) ? estado.items : {};
  const locked = isObj(estado.automation) && isObj(estado.automation.itensPresos) ? estado.automation.itensPresos : {};
  const all: ItemStack[] = [];
  let value = 0;
  for (const [id, q] of Object.entries(items)) {
    const total = Math.floor(num(q));
    const free = total - Math.min(total, Math.max(0, Math.floor(num(locked[id]))));
    const c = catalog.get(id);
    if (!c || free < 1 || SUPPLY.has(c.category) || c.npcPrice <= 0) continue;
    all.push({ id, name: c.name, qty: free, npcPrice: c.npcPrice, category: c.category, icon: c.icon });
    value += free * c.npcPrice;
  }
  all.sort((a, b) => b.npcPrice * b.qty - a.npcPrice * a.qty);
  return { top: all.slice(0, 8), value };
}

export function readOwned(estado: Dict): { total: number; shiny: number } | null {
  const pk = isObj(estado.pokemons) ? Object.values(estado.pokemons) : [];
  if (!pk.length) return null;
  return { total: pk.length, shiny: pk.filter((p) => isObj(p) && p.shiny === true).length };
}

export function readXpMult(estado: Dict): { trainer: number; pokemon: number } | null {
  if (!isObj(estado.bonusXp)) return null;
  const tr = num(estado.bonusXp.tr);
  const pk = num(estado.bonusXp.pk);
  return tr > 0 || pk > 0 ? { trainer: tr || 1, pokemon: pk || 1 } : null;
}

/** Twitch/Kick vinculadas nesta conta (`vinculado ?? !!login`, como o cliente oficial). */
export function readLivesLinked(estado: Dict): ('twitch' | 'kick')[] {
  return (['twitch', 'kick'] as const).filter((p) => {
    const b = estado[p];
    if (!isObj(b)) return false;
    return typeof b.vinculado === 'boolean' ? b.vinculado : typeof b.login === 'string' && b.login.length > 0;
  });
}

export function buildAccountInsights(id: string, estado: Dict | null, catalog: Map<string, CatalogEntry>, skew: number, today: DayTally, now = Date.now()): AccountInsights {
  if (!estado) return { id, hasState: false, gold: null, boosts: [], xpMult: null, owned: null, topItems: [], inventoryValue: 0, today };
  const inv = readInventory(estado, catalog);
  const gold = fin(estado.gold ?? estado.ouro);
  return {
    id, hasState: true, gold, boosts: readBoosts(estado, skew, now), livesLinked: readLivesLinked(estado), xpMult: readXpMult(estado),
    owned: readOwned(estado), topItems: inv.top, inventoryValue: inv.value, today,
  };
}

/** Parte de `AccountRuntime` que o hub usa (mantém este arquivo livre de Electron). */
export interface InsightSource {
  record: { id: string };
  client: (EventEmitter & { estado: unknown; catalogs: { itensNossos?: unknown } }) | null;
}

interface Slot { client: InsightSource['client']; dispose: () => void; skew: number; catalog: Map<string, CatalogEntry>; catalogSrc: unknown }

/** Acompanha os clientes das contas (os eventos de batalha e o relógio do servidor) sem mexer no runtime. */
export class InsightsHub {
  private slots = new Map<string, Slot>();
  private trackers = new Map<string, DayTracker>();
  constructor(private sources: () => Iterable<InsightSource>) {}

  private tracker(id: string): DayTracker {
    let t = this.trackers.get(id);
    if (!t) {
      t = new DayTracker(Date.now(), () => this.slots.get(id)?.catalog ?? new Map());
      this.trackers.set(id, t);
    }
    return t;
  }

  /** Liga os ouvintes em clientes novos (a cada reconexão o runtime cria um cliente novo). */
  attach(): void {
    const live = new Set<string>();
    for (const src of this.sources()) {
      const id = src.record.id;
      live.add(id);
      const c = src.client;
      const slot = this.slots.get(id);
      if (slot && slot.client === c) continue;
      // Release the previous client's listeners (they kept it alive), but keep the server clock and
      // catalog until the new client reports its own: a reconnect should not blank boosts or prices.
      this.detach(id);
      if (!c) continue;
      const tr = this.tracker(id);
      const battle = (msg: Dict) => tr.ingest(msg);
      const message = (msg: Dict) => {
        if (msg.t === 'vivo' || msg.t === 'welcome') tr.observe();
      };
      const state = (e: Dict) => {
        tr.observe();
        const srv = num(e.servidorAgora);
        if (srv > 0) next.skew = Date.now() - srv;
      };
      const next: Slot = {
        client: c, skew: slot?.skew ?? 0, catalog: slot?.catalog ?? new Map(), catalogSrc: slot?.catalogSrc ?? null,
        dispose: () => {
          c.off('batalha', battle);
          c.off('message', message);
          c.off('estado', state);
          tr.disconnect();
        },
      };
      this.slots.set(id, next);
      c.on('batalha', battle);
      c.on('message', message);
      c.on('estado', state);
    }
    for (const id of this.trackers.keys()) {
      if (live.has(id)) continue;
      this.detach(id);
      this.trackers.delete(id);
    }
  }

  private detach(id: string): void {
    this.slots.get(id)?.dispose();
    this.slots.delete(id);
  }

  view(now = Date.now()): InsightsView {
    this.attach();
    const accounts: Record<string, AccountInsights> = {};
    for (const src of this.sources()) {
      const id = src.record.id;
      const slot = this.slots.get(id);
      const c = src.client;
      if (slot && c) {
        const itens = c.catalogs?.itensNossos;
        if (slot.catalogSrc !== itens) { slot.catalog = parseCatalog(itens); slot.catalogSrc = itens; }
      }
      const estado = c && c.estado && Object.keys(c.estado as Dict).length > 2 ? (c.estado as Dict) : null;
      accounts[id] = buildAccountInsights(id, estado, slot?.catalog ?? new Map(), slot?.skew ?? 0, this.tracker(id).view(now), now);
    }
    return { accounts, assetBase: GAME_ASSET_BASE };
  }
}
