// Tipos do protocolo PokeIdle, mesclador de `estado` (delta) e métricas em janela deslizante.
// Sem dependência de Electron: testável em Node puro.

import { captureGrade, meetsGrade } from '../automation/grade';
import type { SpeciesInfo } from '../autopilot/species';
import type { AccountView, PvpSummary } from '../../shared/types';

export type Dict = Record<string, unknown>;

export interface EstadoState {
  pokemons: Record<string, Dict>;
  dex: Record<string, unknown>;
  [k: string]: unknown;
}

export interface Catalogs {
  hunts?: unknown;
  tabelaTipos?: unknown;
  outlandTiers?: unknown;
  catalogoBolas?: unknown;
  /** welcome.captura: base/piso/teto/raridadeDiv/porDegrau da chance de captura. */
  captura?: unknown;
  lojaProdutos?: unknown;
  itensNossos?: unknown;
  casas?: unknown;
  bicicletas?: unknown;
  shinyStone?: unknown;
  ovoShiny?: unknown;
  mercado?: unknown;
  /** welcome.pedrasEvolucao: tipo → { itemId, nome } da pedra que evolui pokémon daquele tipo. */
  pedrasEvolucao?: unknown;
  /** welcome.multHpSelvagem / multDanoSelvagem: HP e dano dos selvagens (×5 e ×1,8 na v1.540). */
  multHpSelvagem?: unknown;
  multDanoSelvagem?: unknown;
  /** welcome.bossesCatalogo / bossesJogaveis: bosses, nível mínimo, entrada e recompensas (só leitura). */
  bossesCatalogo?: unknown;
  bossesJogaveis?: unknown;
  /** welcome.tiposBoost: boosts que existem (preço sai de lojaProdutos, em diamante). */
  tiposBoost?: unknown;
  /** welcome.chanceShiny / chanceBossToken: chances base do jogo. */
  chanceShiny?: unknown;
  chanceBossToken?: unknown;
}

export const emptyEstado = (): EstadoState => ({ pokemons: {}, dex: {} });

const DELTA_META = new Set(['t', 'cheio', 'pokemons', 'pkMud', 'pkParcial', 'pkFora', 'dexMud', 'dexFora']);

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

function idOf(x: unknown, fallbackKey?: string): string | null {
  if (isObj(x)) {
    const id = x.id ?? x.uid ?? x.key ?? x.especie;
    if (id !== undefined && id !== null) return String(id);
  }
  return fallbackKey ?? null;
}

/** Aceita array de itens (com id) ou objeto indexado por id. */
function entries(v: unknown): [string, Dict][] {
  const out: [string, Dict][] = [];
  if (Array.isArray(v)) {
    for (const it of v) {
      const id = idOf(it);
      if (id !== null && isObj(it)) out.push([id, it]);
    }
  } else if (isObj(v)) {
    for (const [k, it] of Object.entries(v)) {
      if (isObj(it)) out.push([idOf(it, k) ?? k, it]);
    }
  }
  return out;
}

function ids(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => (isObj(x) ? idOf(x) ?? '' : String(x))).filter(Boolean);
  if (isObj(v)) return Object.keys(v);
  return [];
}

/**
 * Mescla um delta de `estado` no estado atual (imutável, retorna novo objeto).
 * - `cheio: true`  → descarta pokémons/dex anteriores e usa só o que vier no delta.
 * - `pokemons`     → upsert (ou lista completa quando `cheio`).
 * - `pkMud`        → pokémons alterados (objeto completo, substitui).
 * - `pkParcial`    → campos parciais (shallow merge sobre o existente).
 * - `pkFora`       → ids removidos.
 * - `dexMud/dexFora` → idem para a dex.
 * - demais campos  → escalares/objetos substituem o valor anterior.
 */
export function mergeEstado(prev: EstadoState, delta: Dict): EstadoState {
  const next: EstadoState = { ...prev, pokemons: { ...prev.pokemons }, dex: { ...prev.dex } };
  if (delta.cheio === true) {
    next.pokemons = {};
    next.dex = {};
  }
  for (const [id, pk] of entries(delta.pokemons)) next.pokemons[id] = pk;
  for (const [id, pk] of entries(delta.pkMud)) next.pokemons[id] = pk;
  for (const [id, part] of entries(delta.pkParcial)) {
    next.pokemons[id] = { ...(next.pokemons[id] ?? {}), ...part };
  }
  for (const id of ids(delta.pkFora)) delete next.pokemons[id];
  for (const [id, d] of entries(delta.dexMud)) next.dex[id] = d;
  for (const id of ids(delta.dexFora)) delete next.dex[id];
  for (const [k, v] of Object.entries(delta)) {
    if (!DELTA_META.has(k)) next[k] = v;
  }
  return next;
}

// ---------- métricas ----------

interface Sample { ts: number; amount: number }

/** Janela deslizante de amostras (ts, quantidade) para taxas por hora. */
export class RateWindow {
  private samples: Sample[] = [];
  private origin: number | null = null;
  constructor(private windowMs = 10 * 60_000, private keepMs = 60 * 60_000) {}

  reset(now?: number): void {
    this.samples = [];
    this.origin = now ?? null;
  }

  add(ts: number, amount = 1): void {
    if (this.origin === null) this.origin = ts;
    this.samples.push({ ts, amount });
    const min = ts - this.keepMs;
    while (this.samples.length && this.samples[0].ts < min) this.samples.shift();
  }

  /** Soma das amostras em [since, now]. */
  sumSince(since: number, now: number): number {
    let s = 0;
    for (const x of this.samples) if (x.ts >= since && x.ts <= now) s += x.amount;
    return s;
  }

  /** Taxa por hora usando a janela deslizante (ou o tempo decorrido, se menor). */
  perHour(now: number): number {
    if (this.origin === null) return 0;
    const span = Math.min(this.windowMs, now - this.origin);
    if (span <= 0) return 0;
    return (this.sumSince(now - this.windowMs, now) / span) * 3_600_000;
  }

  /** Taxa por hora medida exatamente entre `since` e `now` (benchmark). */
  perHourSince(since: number, now: number): number {
    const span = now - since;
    if (span <= 0) return 0;
    return (this.sumSince(since, now) / span) * 3_600_000;
  }
}

export function accountPlace(state: Dict, slug: string | null): AccountView['place'] {
  if (state.noCentro === true) return 'center';
  if (isObj(state.safari) && state.safari.dentro === true) return 'safari';
  if (isObj(state.torre)) return 'tower';
  if (isObj(state.boss) && state.boss.nome) return 'boss';
  const hunt = slug ?? str(state.huntSlug);
  if (/^outland/i.test(hunt)) return 'outland';
  return hunt ? 'hunt' : null;
}

/** O servidor pode enviar rank e fila em pacotes separados. */
export function updatePvp(prev: PvpSummary | null, msg: Dict): PvpSummary {
  const rank = isObj(msg.rank) ? msg.rank : {};
  const match = isObj(msg.partida) ? msg.partida : {};
  const number = (v: unknown, fallback?: number | null) => typeof v === 'number' && Number.isFinite(v) ? v : fallback ?? null;
  return {
    points: number(match.pontos ?? rank.pontos, prev?.points),
    wins: number(match.vitorias ?? rank.vitorias, prev?.wins),
    losses: number(match.derrotas ?? rank.derrotas, prev?.losses),
    streak: number(match.sequencia ?? rank.sequencia, prev?.streak),
    position: msg.posicao === null ? null : number(match.posicao ?? msg.posicao, prev?.position),
    queued: msg.partida ? false : isObj(msg.fila) && typeof msg.fila.na === 'boolean' ? msg.fila.na : prev?.queued ?? null,
  };
}

export type DerivedEvent =
  | { kind: 'high_grade'; grade: number; detail: string }
  | { kind: 'no_items' | 'outbid' | 'evolution'; detail: string }
  | { kind: 'shiny'; detail: string }
  | { kind: 'drop_raro'; detail: string }
  | { kind: 'wipe'; detail: string }
  | { kind: 'sale'; detail: string; value: number };

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : v == null ? d : String(v));
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const RARE_ITEM_IDS = new Set([70000, 70011, 70012, 70013, 70014, 70018]);
const RARE_ITEM_NAMES = ['boss token', 'key frag', 'shiny stone frag', 'bike frag', 'mega frag', 'sacrifice bone'];

/** Todos os drops raros em `drops[]` (por itemId conhecido ou nome). */
function findRareDrops(drops: unknown): string[] {
  if (!Array.isArray(drops)) return [];
  const found: string[] = [];
  for (const d of drops) {
    if (!isObj(d)) continue;
    const id = Number(d.itemId ?? d.id);
    const nome = str(d.nome ?? d.name);
    if (RARE_ITEM_IDS.has(id) || (nome && RARE_ITEM_NAMES.some((n) => nome.toLowerCase().includes(n)))) {
      found.push(nome || `Item ${id}`);
    }
  }
  return found;
}

/** Evento de morte do *nosso* time (vs. morte de inimigo = abate). */
export function isOwnSide(ev: Dict): boolean {
  return ev.lado === 'time' || ev.lado === 'jogador' || ev.lado === 'player' || ev.aliado === true || ev.proprio === true;
}

/**
 * Lado de um evento `morte`, pela mesma regra do MetricsTracker: `quem` manda quando vem; sem ele, os marcadores de
 * lado. Safari não é combate. Reaproveitado pela medição por visita (electron/farm/measurement).
 */
export function deathSide(ev: Dict): 'safari' | 'own' | 'wild' {
  if (ev.safari === true) return 'safari';
  const own = ev.quem !== undefined ? ev.quem !== 'selvagem' : isOwnSide(ev);
  return own ? 'own' : 'wild';
}

/** Morte própria que derrubou o time inteiro (marcadores já lidos pelo MetricsTracker). */
export const isWipeDeath = (ev: Dict): boolean => ev.wipe === true || ev.todos === true;

/**
 * Uma mensagem do socket atual na ordem em que chegou, para a medição por visita (somente leitura).
 * `generation` muda a cada socket aberto: pacote de geração antiga é descartado por quem consome.
 * `estado` é o estado já mesclado (welcome/estado); `status` marca a queda do socket, sem mensagem.
 */
export interface WsWireEntry {
  generation: number;
  /** Ordem de chegada dentro da geração (1, 2, 3...). Serve de identidade local do lote. */
  seq: number;
  receivedAt: number;
  msg: Dict | null;
  estado?: Dict | null;
  status?: 'disconnected';
}

export class MetricsTracker {
  startedAt: number;
  xpTotal = 0;
  goldTotal = 0;
  lastCaptureGrade: number | null = null;
  kills = 0;
  captures = 0;
  levelups = 0;
  wipes = 0;
  shinies = 0;
  rareDrops = 0;
  sales = 0;
  salesValue = 0;
  lastEventAt: number | null = null;
  /** Último XP recebido (abate ou boss): a recuperação de batalha parada conta a partir daqui. */
  lastXpAt: number | null = null;
  readonly xp = new RateWindow();
  readonly killWin = new RateWindow();

  constructor(now = Date.now()) {
    this.startedAt = now;
    this.xp.reset(now);
    this.killWin.reset(now);
  }

  /** Processa `batalha.ev[]`. Retorna eventos derivados (para alertas). */
  ingestBattle(msg: Dict, now = Date.now(), minGrade?: number, findSpecies?: (pk: Dict) => SpeciesInfo | null): DerivedEvent[] {
    const evs = Array.isArray(msg.ev) ? (msg.ev as unknown[]) : [];
    const out: DerivedEvent[] = [];
    for (const raw of evs) {
      if (!isObj(raw)) continue;
      const type = str(raw.k ?? raw.t ?? raw.tipo);
      this.lastEventAt = now;
      switch (type) {
        case 'morte': {
          const side = deathSide(raw);
          if (side === 'safari') break;
          if (side === 'own') {
            if (isWipeDeath(raw)) {
              this.wipes++;
              out.push({ kind: 'wipe', detail: 'Time inteiro caiu' });
            }
          } else {
            this.goldTotal += num(raw.ouro) + num(raw.ouroLoot);
            this.kills++;
            this.killWin.add(now, 1);
            const xp = num(raw.xpTreinador ?? raw.xp ?? raw.exp);
            if (xp > 0) this.addXp(now, xp);
            this.rareFromDrops(raw.drops, out);
          }
          break;
        }
        case 'bossMorto': {
          const xp = num(raw.xpTreinador ?? raw.xp ?? raw.exp);
          if (xp > 0) this.addXp(now, xp);
          this.rareFromDrops(raw.drops, out);
          break;
        }
        case 'marketVendido': {
          const value = num(raw.valor);
          this.sales++;
          this.salesValue += value;
          out.push({ kind: 'sale', detail: str(raw.descricao, 'Venda no mercado'), value });
          break;
        }
        case 'wipe':
          this.wipes++;
          out.push({ kind: 'wipe', detail: str(raw.msg, 'Time inteiro caiu') });
          break;
        case 'capturado':
          this.captures++;
          this.lastCaptureGrade = isObj(raw.pokemon) ? captureGrade(raw.pokemon, findSpecies?.(raw.pokemon)) : null;
          if (isObj(raw.pokemon) && meetsGrade(this.lastCaptureGrade, minGrade)) {
            const name = str(raw.pokemon.nome ?? raw.pokemon.especie, 'Captura');
            // Sem nota do servidor, a fórmula oficial (nota.ts) dá o mesmo número que a Calculadora do jogo.
            out.push({ kind: 'high_grade', grade: this.lastCaptureGrade, detail: `${name} · nota ${this.lastCaptureGrade}/10` });
          }
          if (isObj(raw.pokemon) && raw.pokemon.shiny === true) {
            this.shinies++;
            out.push({ kind: 'shiny', detail: str(raw.pokemon.nome ?? raw.pokemon.especie, 'Shiny!') });
          }
          break;
        case 'autoHuntSemItens':
          out.push({ kind: 'no_items', detail: 'Auto-hunt parou por falta de itens' });
          break;
        case 'leilaoSuperado':
          out.push({ kind: 'outbid', detail: `Lance superado: ${str(raw.descricao, 'leilão')}` });
          break;
        case 'evolucao':
          out.push({ kind: 'evolution', detail: `${str(raw.de, 'Pokémon')} evoluiu para ${str(raw.nome, '?')}` });
          break;
        case 'levelup': {
          if (raw.quem === undefined || raw.quem === 'treinador') this.levelups++;
          break;
        }
        case 'venda': {
          const value = num(raw.valor ?? raw.ouro ?? raw.preco);
          this.sales++;
          this.salesValue += value;
          out.push({ kind: 'sale', detail: str(raw.nome ?? raw.item, 'Venda'), value });
          break;
        }
        case 'shiny.captura':
          this.shinies++;
          out.push({ kind: 'shiny', detail: str(raw.nome ?? raw.especie ?? raw.slug, 'Shiny!') });
          break;
        case 'drop.raro':
          this.rareDrops++;
          out.push({ kind: 'drop_raro', detail: str(raw.nome ?? raw.item, 'Drop raro') });
          break;
        default:
          break;
      }
    }
    return out;
  }

  private rareFromDrops(drops: unknown, out: DerivedEvent[]): void {
    for (const detail of findRareDrops(drops)) {
      this.rareDrops++;
      out.push({ kind: 'drop_raro', detail });
    }
  }

  addXp(now: number, amount: number): void {
    this.lastXpAt = now;
    this.xpTotal += amount;
    this.xp.add(now, amount);
  }

  xpPerHour(now: number): number { return this.xp.perHour(now); }
  killsPerHour(now: number): number { return this.killWin.perHour(now); }

  snapshot(now = Date.now()) {
    return {
      startedAt: this.startedAt,
      xpTotal: this.xpTotal,
      goldTotal: this.goldTotal,
      lastCaptureGrade: this.lastCaptureGrade,
      xpPerHour: Math.round(this.xpPerHour(now)),
      kills: this.kills,
      killsPerHour: Math.round(this.killsPerHour(now)),
      captures: this.captures,
      levelups: this.levelups,
      wipes: this.wipes,
      shinies: this.shinies,
      rareDrops: this.rareDrops,
      sales: this.sales,
      salesValue: this.salesValue,
      lastEventAt: this.lastEventAt,
    };
  }
}

/** DM recebida em `amigos`? Ignora tipo 3 e mensagens próprias. */
export function extractIncomingDms(msg: Dict, selfNick?: string): { from: string; text: string }[] {
  const dms: Dict[] = [];
  if (isObj(msg.dm)) dms.push(msg.dm);
  const list = Array.isArray(msg.amigos) ? (msg.amigos as unknown[]) : Array.isArray(msg.lista) ? (msg.lista as unknown[]) : [];
  for (const a of list) if (isObj(a) && isObj(a.dm)) dms.push(a.dm);
  const out: { from: string; text: string }[] = [];
  for (const dm of dms) {
    if (dm.tipo === 3) continue;
    const from = str(dm.de);
    const text = str(dm.texto);
    if (!text || (selfNick && from.toLowerCase() === selfNick.toLowerCase())) continue;
    out.push({ from, text });
  }
  return out;
}
