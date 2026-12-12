// Central do PokeIdle: o que o jogo mostra ao jogador, lido do protocolo e organizado para o app.
// - Carteira: estado.gold (Coins), estado.orbs (Gemas, o RMT), estado.diamonds e os itens-moeda de estado.items.
// - Ficha do treinador: nick, level, xp/xpNivel/xpProximo, loja (retrato, VIP), guild, pokedex {k, c, sv, sc}.
// - Capturas: batalha.ev {k:'capturado', pokemon:{id, nome, level, shiny, speciesId, quality, potencia, ivs?, nota?}};
//   o pokémon completo chega também em estado.pokemons (pkMud), de onde vêm IVs e nota que faltarem no evento.
// - Drops: batalha.ev {k:'morte', quem:'selvagem'} e {k:'bossMorto'}, com drops [{itemId, nome, qtd}].
// - Valor: pokémon pelas vendas do jogo (market.historicoGlobal tipo pokemon, evaluator.ts); item pela mediana real
//   (LiquidityRadar) ou pela média vendida (market.medias). Regras do Mercado e da venda ao NPC: wiki do jogo.
// Puro: sem Electron, testável em Node.
import type {
  CaptureRecord, CaptureView, DropRecord, DropView, GradeLabel, Level3, MarketWorth, TrainerLook, TrainerProfileCard, WalletView,
} from '../../shared/types';
import { captureGrade, serverGradeOf } from '../automation/grade';
import { atendeNotaMercado, FAIXAS_NOTA, faixaDaNota, MERCADO_POKEMON_MIN, pokemonNotaInfo } from '../automation/nota';
import { ivPct } from '../automation/team-review';
import { OUTLAND_POKE_MIN } from '../automation/pokedex';
import { type SpeciesInfo, speciesCatalog } from '../autopilot/species';
import type { PriceEvidence, VerifiedMarketRules } from '../../shared/farm';
import { type Currency, type GradeInfo, type SaleDetail, MIN_REFS, MIN_REFS_EXCEPTIONAL, estimateValue, reduceSaleDetailed } from '../market/evaluator';
import { pokemonPriceEvidence } from '../market/farm-price';
import { type MarketAverages, netProceeds } from '../market/planner';
import type { Dict, EstadoState } from './protocol';
import { readTrainerLook, readXp } from './trainer';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const DAY = 86_400_000;

export const RECENT_LIMIT = 50;
/** O mesmo item dropado dentro desta janela soma na mesma linha. */
export const DROP_MERGE_MS = 10 * 60_000;

// ---------------------------------------------------------------- nota

/** 6 degraus para o app, sobre a nota oficial (nota.ts). Mercado aceita a partir de 3,5 (= "bom"). */
const LABELS: [number, GradeLabel][] = [[2, 'ruim'], [3.5, 'comum'], [4.5, 'bom'], [5.5, 'ótimo'], [7, 'excelente']];

export function gradeLabel(grade: number | null, legendary = false): GradeLabel {
  if (grade === null || !Number.isFinite(grade)) return legendary ? 'magnífico' : 'comum';
  for (const [upTo, label] of LABELS) if (grade < upTo) return label;
  return 'magnífico';
}

/** Nomes das 10 faixas da Calculadora, na ordem de FAIXAS_NOTA (nota no limite fica na faixa de baixo). */
export const GAME_BANDS = ['Extremamente Fraco', 'Fraco', 'Mediano', 'Razoável', 'Bom', 'Forte', 'Poderoso', 'Mítico', 'Lendário', 'Divino'];

export function gradeBand(grade: number | null, legendary = false): string | undefined {
  if (legendary) return 'Inestimável';
  if (grade === null || !Number.isFinite(grade)) return undefined;
  return GAME_BANDS[FAIXAS_NOTA.findIndex((f) => f.id === faixaDaNota(grade))];
}

export const isLegendary = (sp: SpeciesInfo | null | undefined): boolean => !!sp?.rarity && /LEGEND|MYTH/.test(sp.rarity);

// ---------------------------------------------------------------- carteira

/** Gemas → US$ pelo preço de saque do RMT. */
export const GEM_WITHDRAW_USD = 0.009;

/** Itens que o jogo trata como moeda/recurso raro (prancheta de drops raros da Sessão). */
const WALLET_ITEMS: { id?: number; name: string; label: string }[] = [
  { id: 70000, name: 'Bronze Boss Token', label: 'Boss Token' },
  { id: 70011, name: 'Key Fragment', label: 'Fragmento de Chave' },
  { id: 70012, name: 'Shiny Stone Fragment', label: 'Fragmento de Shiny Stone' },
  { id: 70013, name: 'Bicycle Fragment', label: 'Fragmento de Bicicleta' },
  { id: 70014, name: 'Mega Stone Fragment', label: 'Fragmento de Mega' },
  { id: 70015, name: 'Mega Shiny Stone Fragment', label: 'Fragmento de Mega Shiny' },
  { id: 59194, name: 'TM Disk Piece', label: 'Peça de TM' },
  { id: 40530, name: 'AoE TM Disk Piece', label: 'Peça de TM AoE' },
  { name: 'Shiny Egg Fragment', label: 'Fragmento de Ovo Shiny' },
  { name: 'Mystic Ticket', label: 'Mystic Ticket' },
  { name: 'Safari Ticket', label: 'Safari Ticket' },
];
/** Ids dos drops raros (os da carteira com id). */
export const RARE_DROP_IDS = new Set(WALLET_ITEMS.filter((w) => w.id !== undefined).map((w) => w.id!));
const RARE_DROP_NAMES = new Set(WALLET_ITEMS.map((w) => w.name.toLowerCase()));

const indexMemo = new WeakMap<object, Map<number, Dict>>();
/** Catálogo cru de itens (welcome.itensNossos já completado com o items.json) indexado por id (memoizado por lista). */
export function itemIndex(itensNossos: unknown): Map<number, Dict> {
  const list = Array.isArray(itensNossos) ? itensNossos : null;
  const hit = list && indexMemo.get(list);
  if (hit) return hit;
  const out = new Map<number, Dict>();
  for (const i of list ?? []) if (isObj(i) && fin(i.id) !== null) out.set(Number(i.id), i);
  if (list) indexMemo.set(list, out);
  return out;
}

export function readWallet(estado: Dict, items: Map<number, Dict>, now: number): WalletView | null {
  const gold = fin(estado.gold);
  if (gold === null) return null;
  const gems = fin(estado.orbs);
  const diamonds = fin(estado.diamonds);
  const inv = isObj(estado.items) ? estado.items : {};
  const byName = new Map<string, Dict>();
  for (const i of items.values()) if (typeof i.name === 'string') byName.set(i.name.toLowerCase(), i);
  const extra: NonNullable<WalletView['extra']> = [];
  for (const w of WALLET_ITEMS) {
    const item = (w.id !== undefined ? items.get(w.id) : undefined) ?? byName.get(w.name.toLowerCase());
    const id = w.id ?? fin(item?.id);
    if (id === null || id === undefined) continue;
    const amount = Math.floor(fin(inv[id]) ?? 0);
    if (amount <= 0) continue;
    const icon = str(item?.icon);
    extra.push({ key: `item:${id}`, label: w.label, amount, ...(icon ? { icon } : {}) });
  }
  const pvp = isObj(estado.pvp) ? fin(estado.pvp.pontos) : null;
  if (pvp !== null && pvp > 0) extra.push({ key: 'pvp', label: 'Pontos PvP (ranqueado)', amount: pvp });
  return {
    gold,
    ...(gems !== null ? { gems, gemsUsd: Math.round(gems * GEM_WITHDRAW_USD * 100) / 100 } : {}),
    ...(diamonds !== null ? { diamonds } : {}),
    ...(extra.length ? { extra } : {}),
    at: now,
    live: true,
  };
}

// ---------------------------------------------------------------- ficha do treinador

/** Regiões do Mapa e o nível de treinador que cada uma pede (a Outland, Nv 150, fica de fora: é uma área à parte). */
export const REGIONS: [string, number][] = [
  ['Kanto', 1], ['Johto', 200], ['Hoenn', 500], ['Sinnoh', 1_000], ['Unova', 5_000],
  ['Kalos', 10_000], ['Alola', 25_000], ['Galar', 40_000], ['Paldea', 75_000],
];
export function regionFor(level: number): string {
  let out = REGIONS[0][0];
  for (const [name, min] of REGIONS) if (level >= min) out = name;
  return out;
}

export interface TrainerProfileContext {
  nick?: string | null;
  level: number;
  /** Espécies do catálogo sem a Outland (0 = catálogo ainda não carregou). */
  speciesTotal: number;
  /** Relógio do servidor → local (VIP). */
  toLocal: (serverMs: number) => number;
  serverNow: number;
  pvp?: { points: number | null; position: number | null } | null;
  now: number;
}

export function readTrainerProfile(estado: EstadoState, ctx: TrainerProfileContext): TrainerProfileCard | null {
  const e = estado as Dict;
  if (!isObj(e.loja) && fin(e.level) === null) return null;
  const xp = readXp(e);
  const look: TrainerLook | null = readTrainerLook(estado);
  // Só com a Pokédex do jogo (welcome/estado cheio); dexMud sozinho seria parcial.
  const dex = isObj(e.pokedex) ? { ...e.pokedex, ...(isObj(e.dex) ? e.dex : {}) } : null;
  let caught = 0, outland = 0, kills = 0, captures = 0, seen = 0, shinies = 0;
  if (dex) {
    for (const [k, v] of Object.entries(dex)) {
      if (!isObj(v)) continue;
      const c = Math.max(0, fin(v.c) ?? 0);
      kills += Math.max(0, fin(v.k) ?? 0);
      captures += c;
      seen += Math.max(0, fin(v.sv) ?? 0);
      shinies += Math.max(0, fin(v.sc) ?? 0);
      if (c > 0) { if (Number(k) >= OUTLAND_POKE_MIN) outland++; else caught++; }
    }
  }
  const loja = isObj(e.loja) ? e.loja : {};
  const vipUntil = fin(loja.vipAte) ?? 0;
  const vipActive = loja.vip === true && (vipUntil <= 0 || vipUntil > ctx.serverNow);
  const guild = isObj(e.guild) ? { tag: str(e.guild.tag), name: str(e.guild.nome) ?? str(e.guild.name) } : null;
  const title = str(e.titulo) ?? str(loja.titulo);
  return {
    name: str(e.nick) ?? ctx.nick ?? '',
    level: ctx.level,
    xpPct: xp ? Math.round((xp.into / xp.span) * 1000) / 10 : 0,
    xp,
    ...(look ? { look } : {}),
    ...(title ? { title } : {}),
    region: regionFor(ctx.level),
    ...(dex ? { pokedex: { caught, total: Math.max(caught, ctx.speciesTotal) }, outlandCaught: outland, kills, captures, shiny: { seen, caught: shinies } } : {}),
    ...(guild && (guild.tag || guild.name) ? { guild } : {}),
    vip: { active: vipActive, until: vipActive && vipUntil > 0 ? ctx.toLocal(vipUntil) : null },
    ...(ctx.pvp ? { pvp: { points: ctx.pvp.points, position: ctx.pvp.position } } : {}),
    at: ctx.now,
    live: true,
  };
}

// ---------------------------------------------------------------- capturas

const IV_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'] as const;

function readIvs(v: unknown): Record<string, number> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, number> = {};
  for (const k of IV_KEYS) { const n = fin(v[k]); if (n !== null) out[k] = n; }
  return Object.keys(out).length ? out : undefined;
}

const serverNota = (v: unknown): number | undefined => { const n = fin(v); return n !== null && n >= 0 && n <= 10 ? n : undefined; };

/** Evento `capturado` → registro. Completa com o pokémon de estado.pokemons quando o evento vier enxuto. */
export function captureFromEvent(ev: Dict, pokemons: Record<string, Dict>, findSpecies: (id: unknown, name: unknown) => SpeciesInfo | null, now: number): CaptureRecord | null {
  if (ev.k !== 'capturado' || !isObj(ev.pokemon)) return null;
  const id = fin(ev.pokemon.id);
  const full = id !== null ? pokemons[String(id)] ?? Object.values(pokemons).find((p) => fin(p.id) === id) : undefined;
  const pk: Dict = { ...(full ?? {}), ...ev.pokemon };
  const sp = findSpecies(pk.speciesId, pk.nome ?? pk.name);
  const speciesId = fin(pk.speciesId) ?? sp?.pokeId ?? null;
  if (speciesId === null) return null;
  const ivs = readIvs(ev.pokemon.ivs) ?? readIvs(full?.ivs);
  const quality = fin(pk.quality ?? pk.qualidade);
  const potencia = fin(pk.potencia);
  const nota = serverNota(ev.pokemon.nota) ?? serverNota(full?.nota);
  return {
    ts: now,
    ...(id !== null ? { pokemonId: id } : {}),
    speciesId,
    name: str(pk.nome) ?? str(pk.name) ?? sp?.name ?? `#${speciesId}`,
    level: Math.max(1, Math.round(fin(pk.level) ?? fin(pk.nivel) ?? 1)),
    shiny: pk.shiny === true,
    ...(quality !== null ? { quality } : {}),
    ...(potencia !== null ? { potencia } : {}),
    ...(ivs ? { ivs } : {}),
    ...(nota !== undefined ? { serverGrade: nota } : {}),
  };
}

/** Mais recente primeiro; a mesma captura (pokemonId) não entra duas vezes. */
export function pushCapture(list: CaptureRecord[] | undefined, rec: CaptureRecord, limit = RECENT_LIMIT): CaptureRecord[] {
  const rest = (list ?? []).filter((c) => rec.pokemonId === undefined || c.pokemonId !== rec.pokemonId);
  return [rec, ...rest].slice(0, limit);
}

/** Completa IVs, qualidade, potência e nota das capturas recentes com o que chegou em estado.pokemons. true = mudou. */
export function enrichCaptures(list: CaptureRecord[] | undefined, pokemons: Record<string, Dict>, now: number, windowMs = 10 * 60_000): boolean {
  let changed = false;
  for (const c of list ?? []) {
    if (now - c.ts > windowMs) break;
    if (c.pokemonId === undefined || (c.ivs && c.serverGrade !== undefined)) continue;
    const pk = pokemons[String(c.pokemonId)];
    if (!pk) continue;
    const ivs = c.ivs ?? readIvs(pk.ivs);
    const nota = c.serverGrade ?? serverNota(pk.nota);
    if (ivs && !c.ivs) { c.ivs = ivs; changed = true; }
    if (nota !== undefined && c.serverGrade === undefined) { c.serverGrade = nota; changed = true; }
    const q = fin(pk.quality ?? pk.qualidade);
    if (c.quality === undefined && q !== null) { c.quality = q; changed = true; }
    const p = fin(pk.potencia);
    if (c.potencia === undefined && p !== null) { c.potencia = p; changed = true; }
  }
  return changed;
}

/** valorBase da espécie tem teto de 64.907 (base de uma espécie da hunt Nv 2.500). */
export const NPC_BASE_CAP = 64_907;

/** Venda ao NPC: valorBase × (1 + mín(nível, 100)/50) × qualidade × (shiny ? 10 : 1). Potência não entra. */
export function npcPokemonPrice(c: { level: number; quality?: number; shiny: boolean }, sp: SpeciesInfo | null): number | undefined {
  if (!sp?.sellValue || !(sp.sellValue > 0) || c.quality === undefined) return undefined;
  const base = Math.min(sp.sellValue, NPC_BASE_CAP);
  return Math.round(base * (1 + Math.min(c.level, 100) / 50) * c.quality * (c.shiny ? 10 : 1));
}

/** Faixa mínima do Mercado (motivoNaoAnunciavel): Nv 50+ e nota 3,5+; shiny, P5 e lendário entram sempre.
 * null = pode anunciar. Nota desconhecida (sem IVs) não bloqueia. */
export function marketBlock(c: { level: number; shiny: boolean; potencia?: number }, grade: number | null, legendary: boolean): string | null {
  if (c.shiny || (c.potencia ?? 0) >= 5 || legendary) return null;
  if (grade !== null && !atendeNotaMercado(grade)) return 'nota abaixo de 3,5: o Mercado não aceita';
  if (c.level < MERCADO_POKEMON_MIN.level) return 'o Mercado só aceita a partir do Nv 50';
  return null;
}

const level3 = (n: number, high: number, mid: number): Level3 => (n >= high ? 'alta' : n >= mid ? 'média' : 'baixa');

/** Vendas de pokémon do jogo por espécie e moeda, com a fila de consultas (uma por vez, espaçadas). */
export class PokemonPriceBook {
  static TTL_MS = 30 * 60_000;
  static GAP_MS = 90_000;
  static WAIT_MS = 30_000;
  private book = new Map<string, { at: number; sales: SaleDetail[] }>();
  private pending = new Map<number, { sp: number; currency: Currency; at: number }>();
  private lastAskAt = 0;

  /** `species` dá a nota oficial das fichas vendidas que vierem sem nota. */
  constructor(private readonly species: (id: number) => SpeciesInfo | null = (id) => speciesCatalog.get(id)) {}

  /** Nota da ficha vendida: a do servidor, senão a fórmula oficial com a espécie (pokemonNotaInfo diz se é aproximada). */
  private gradeInfo = (card: Dict): GradeInfo | null => {
    const server = serverGradeOf(card);
    if (server !== null && server !== undefined) return { nota: server, approximate: false };
    const info = pokemonNotaInfo(card, this.species(Number(card.speciesId)));
    return info ? { nota: info.nota, approximate: info.approximate } : null;
  };

  private key = (sp: number, currency: Currency) => `${sp}:${currency}`;

  sales(sp: number, currency: Currency): SaleDetail[] { return this.book.get(this.key(sp, currency))?.sales ?? []; }
  observedAt(sp: number, currency: Currency): number | undefined { return this.book.get(this.key(sp, currency))?.at; }
  has(sp: number, currency: Currency): boolean { return this.book.has(this.key(sp, currency)); }

  /** O que consultar agora (null = nada ou cedo demais). */
  next(wanted: { sp: number; name: string; currency: Currency }[], now: number): { sp: number; name: string; currency: Currency } | null {
    for (const [seq, p] of this.pending) if (now - p.at > PokemonPriceBook.WAIT_MS) this.pending.delete(seq);
    if (this.pending.size || now - this.lastAskAt < PokemonPriceBook.GAP_MS) return null;
    for (const w of wanted) {
      const got = this.book.get(this.key(w.sp, w.currency));
      if (!got || now - got.at > PokemonPriceBook.TTL_MS) return w;
    }
    return null;
  }

  asked(seq: number, w: { sp: number; currency: Currency }, now: number): void {
    this.pending.set(seq, { sp: w.sp, currency: w.currency, at: now });
    this.lastAskAt = now;
  }

  /** Resposta de market.historicoGlobal de pokémon. true = era nossa. */
  ingest(msg: Dict, now: number): boolean {
    if (msg.t !== 'market' || msg.aba !== 'historicoGlobal') return false;
    const p = this.pending.get(Number(msg.seq));
    if (!p) return false;
    this.pending.delete(Number(msg.seq));
    const ids = new Set<number>();
    const sales = (Array.isArray(msg.linhas) ? msg.linhas : []).map((r) => reduceSaleDetailed(r, { gradeInfo: this.gradeInfo }))
      .filter((s): s is SaleDetail => !!s && s.sp === p.sp && s.currency === p.currency && s.at <= now)
      // A mesma linha (mesmo ID) repetida na página conta uma vez; sem ID não há como saber.
      .filter((s) => s.id === null || (ids.has(s.id) ? false : (ids.add(s.id), true)));
    this.book.set(this.key(p.sp, p.currency), { at: now, sales });
    return true;
  }

  reset(): void { this.pending.clear(); this.lastAskAt = 0; }
}

export interface CaptureValueContext {
  species: (id: number) => SpeciesInfo | null;
  prices: PokemonPriceBook;
  now: number;
  /** Com regras verificadas, o valor leva `detail` (PriceEvidence). Ausente = resumo de sempre, sem detail. */
  rules?: VerifiedMarketRules | null;
}

export function captureView(c: CaptureRecord, ctx: CaptureValueContext): CaptureView {
  const sp = ctx.species(c.speciesId);
  const legendary = isLegendary(sp);
  const pk: Dict = { ivs: c.ivs, quality: c.quality, potencia: c.potencia, shiny: c.shiny, nota: c.serverGrade };
  const grade = legendary && c.serverGrade === undefined ? null : captureGrade(pk, sp);
  // Faixa, rótulo e Mercado usam a nota cheia (3 casas, como o jogo); só a exibida é arredondada.
  const roundedGrade = grade === null ? null : Math.round(grade * 100) / 100;
  const band = gradeBand(grade, legendary);
  const iv = ivPct(pk);
  const npcSell = npcPokemonPrice(c, sp);
  const source = c.serverGrade !== undefined ? 'server' : 'formula';
  return {
    ts: c.ts,
    ...(c.pokemonId !== undefined ? { pokemonId: c.pokemonId } : {}),
    speciesId: c.speciesId, name: c.name, level: c.level, shiny: c.shiny,
    ...(c.quality !== undefined ? { quality: c.quality } : {}),
    ...(c.potencia !== undefined ? { potencia: c.potencia } : {}),
    ...(c.ivs ? { ivs: c.ivs } : {}),
    ...(iv !== null ? { ivPct: iv } : {}),
    grade: roundedGrade,
    gradeSource: source,
    gradeLabel: gradeLabel(grade, legendary),
    ...(band ? { gradeBand: band } : {}),
    ...(npcSell !== undefined ? { npcSell } : {}),
    market: captureWorth(c, grade, legendary, npcSell, ctx),
  };
}

/** Semana de vendas ainda não coberta: a contagem é um piso e a liquidez não tem nota. */
export function coverageNote(count: number, ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  return `liquidez em aquecimento (${hours}h de 168h cobertas, pelo menos ${count} venda(s) em 7 dias)`;
}

/** `grade` está na escala oficial (servidor ou fórmula), a mesma das vendas comparáveis. */
export function captureWorth(c: CaptureRecord, grade: number | null, legendary: boolean, npcSell: number | undefined, ctx: CaptureValueContext): MarketWorth {
  const block = marketBlock(c, grade, legendary);
  if (block) return { worth: false, note: npcSell ? `${block}; vende ao NPC` : block };
  const worth = captureWorthSummary(c, grade, npcSell, ctx);
  if (!ctx.rules) return worth;
  const currency: Currency = c.shiny ? 'orb' : 'gold';
  const observedAt = ctx.prices.observedAt(c.speciesId, currency);
  const detail: PriceEvidence = pokemonPriceEvidence({
    target: { sp: c.speciesId, sh: c.shiny, pot: Math.min(5, Math.max(1, c.potencia ?? 1)), tm: false, lv: c.level, grade },
    currency, rows: observedAt === undefined ? [] : ctx.prices.sales(c.speciesId, currency), queriedAt: observedAt ?? null, rules: ctx.rules, now: ctx.now,
  });
  return { ...worth, detail };
}

/** O resumo de sempre (sem detail): mesma conta, mesmos textos. */
function captureWorthSummary(c: CaptureRecord, grade: number | null, npcSell: number | undefined, ctx: CaptureValueContext): MarketWorth {
  const currency: Currency = c.shiny ? 'orb' : 'gold';
  const observedAt = ctx.prices.observedAt(c.speciesId, currency);
  if (observedAt === undefined) return { worth: true, confidence: 'baixa', note: 'pode anunciar; preço ainda não consultado' };
  const rows = ctx.prices.sales(c.speciesId, currency).filter((s) => s.at <= ctx.now);
  const oldest = rows.reduce((t, s) => Math.min(t, s.at), observedAt);
  const complete = observedAt <= ctx.now && ctx.now - observedAt <= PokemonPriceBook.TTL_MS && observedAt - oldest >= 7 * DAY;
  const sales = rows.filter((s) => s.at > ctx.now - 7 * DAY);
  const target = { sp: c.speciesId, sh: c.shiny, pot: Math.min(5, Math.max(1, c.potencia ?? 1)), tm: false, lv: c.level, grade };
  const est = estimateValue(target, currency, sales, ctx.now);
  const liquidity = complete ? level3(sales.length / 7, 3, 0.5) : undefined;
  const covered = Math.max(0, Math.min(ctx.now, observedAt) - Math.max(oldest, ctx.now - 7 * DAY));
  const suffix = complete ? '' : `. ${coverageNote(sales.length, covered)}`;
  const warm: Partial<MarketWorth> = {
    coverageMs: covered, liquidityState: complete ? (liquidity === 'baixa' ? 'low' : 'normal') : 'warming',
    ...(!complete ? { warming: true } : {}),
  };
  if (est.value === null) {
    return { worth: true, confidence: 'baixa', liquidity, ...warm, note: (est.n ? `${est.n} venda(s) parecida(s): poucas para dar preço` : 'nenhuma venda parecida recente') + suffix };
  }
  const value = Math.round(est.value);
  const confidence: Level3 = complete && est.n >= MIN_REFS_EXCEPTIONAL ? 'alta' : est.n >= MIN_REFS ? 'média' : 'baixa';
  if (currency === 'orb') return { worth: true, gems: value, confidence, liquidity, ...warm, note: `${est.n} venda(s) parecida(s) em Gemas` + suffix };
  const net = netProceeds(value, 'gold', 'pokemon');
  const worth = npcSell === undefined || net > npcSell;
  return {
    worth, gold: value, coins: value, confidence, liquidity, ...warm,
    note: (worth ? `${est.n} venda(s) parecida(s); líquido ${net} após a taxa de 15%` : `o NPC paga ${npcSell}, mais que o líquido do Mercado (${net})`) + suffix,
  };
}

// ---------------------------------------------------------------- drops

/** Drops de um evento de batalha (abate de selvagem ou boss). */
export function dropsFromEvent(ev: Dict, items: Map<number, Dict>): { itemId: number; name: string; qty: number }[] {
  const kill = ev.k === 'morte' && ev.safari !== true && (ev.quem !== undefined ? ev.quem === 'selvagem' : ev.lado !== 'time' && ev.lado !== 'jogador' && ev.aliado !== true && ev.proprio !== true);
  if (!kill && ev.k !== 'bossMorto') return [];
  const out: { itemId: number; name: string; qty: number }[] = [];
  for (const d of Array.isArray(ev.drops) ? ev.drops : []) {
    if (!isObj(d)) continue;
    const itemId = fin(d.itemId ?? d.id);
    if (itemId === null) continue;
    const qty = Math.max(1, Math.floor(fin(d.qtd ?? d.qty) ?? 1));
    out.push({ itemId, name: str(d.nome ?? d.name) ?? str(items.get(itemId)?.name) ?? `Item ${itemId}`, qty });
  }
  return out;
}

/** Mais recente primeiro; o mesmo item dentro de DROP_MERGE_MS soma na linha existente (que sobe para o topo). */
export function pushDrops(list: DropRecord[] | undefined, drops: { itemId: number; name: string; qty: number }[], now: number, limit = RECENT_LIMIT): DropRecord[] {
  let out = [...(list ?? [])];
  for (const d of drops) {
    const i = out.findIndex((x) => x.itemId === d.itemId && now - x.ts < DROP_MERGE_MS);
    if (i >= 0) {
      const merged = { ...out[i], qty: out[i].qty + d.qty, ts: now };
      out.splice(i, 1);
      out.unshift(merged);
    } else out.unshift({ ts: now, itemId: d.itemId, name: d.name, qty: d.qty });
  }
  if (out.length > limit) out = out.slice(0, limit);
  return out;
}

export function dropRarity(itemId: number, name: string, item: Dict | undefined): string {
  if (RARE_DROP_IDS.has(itemId) || RARE_DROP_NAMES.has(name.toLowerCase())) return 'raro';
  if (item?.rare === true) return 'incomum';
  return 'comum';
}

export interface DropValueContext {
  items: Map<number, Dict>;
  /** null = o welcome não disse o que é negociável. */
  tradable: Set<string> | null;
  minGold: number | null;
  averages: MarketAverages | null;
  /** Vendas reais do item (LiquidityRadar.report). */
  report: (itemId: string) => { sales7d: number; median7d: number | null; liquidity: string; complete?: boolean; coverageMs?: number };
  now: number;
  /** Evidência por moeda já montada pelo main (farm-price.ts). Ausente = resumo de sempre, sem detail. */
  evidence?: (itemId: number, currency: 'gold') => PriceEvidence | null;
}

/** Média do jogo mais velha que isso não vale como preço. */
export const AVERAGES_MAX_AGE_MS = 6 * 3_600_000;

export function dropWorth(d: DropRecord, ctx: DropValueContext): MarketWorth {
  const worth = dropWorthSummary(d, ctx);
  if (!ctx.evidence || (ctx.tradable && !ctx.tradable.has(String(d.itemId)))) return worth;
  const detail = ctx.evidence(d.itemId, 'gold');
  return detail ? { ...worth, detail } : worth;
}

function dropWorthSummary(d: DropRecord, ctx: DropValueContext): MarketWorth {
  const id = String(d.itemId);
  if (ctx.tradable && !ctx.tradable.has(id)) return { worth: false, note: 'não se negocia no Mercado' };
  const rep = ctx.report(id);
  const avg = ctx.averages && ctx.averages.at <= ctx.now && ctx.now - ctx.averages.at < AVERAGES_MAX_AGE_MS ? ctx.averages.items[id] : undefined;
  let value: number | null = null;
  let confidence: Level3 = 'baixa';
  let liquidity: Level3 | undefined;
  let warming = false;
  let note: string;
  if (rep.sales7d > 0 && rep.median7d) {
    value = rep.median7d;
    confidence = rep.complete ? level3(rep.sales7d, 10, 3) : rep.sales7d >= 3 ? 'média' : 'baixa';
    if (rep.complete) liquidity = rep.liquidity === 'high' ? 'alta' : rep.liquidity === 'medium' ? 'média' : 'baixa';
    else warming = true;
    note = rep.complete ? `mediana de ${rep.sales7d} venda(s) em 7 dias` : `mediana observada. ${coverageNote(rep.sales7d, rep.coverageMs ?? 0)}`;
  } else if (avg?.gold) {
    value = avg.gold.avg;
    const perDay = avg.gold.units / Math.max(1, ctx.averages!.days);
    confidence = level3(avg.gold.units, 20, 5);
    liquidity = level3(perDay, 20, 5);
    note = `média vendida do jogo (${avg.gold.units} un. em ${ctx.averages!.days} dias)`;
  } else {
    return ctx.tradable ? { worth: true, confidence: 'baixa', note: 'negociável; preço ainda não consultado' } : { worth: false, confidence: 'baixa', note: 'sem preço de mercado' };
  }
  const gold = Math.round(value);
  const worth = ctx.minGold === null || gold >= ctx.minGold;
  const gems = avg?.orb ? Math.round(avg.orb.avg) : undefined;
  return {
    ...(rep.coverageMs != null ? { coverageMs: rep.coverageMs } : {}),
    ...(warming || liquidity ? { liquidityState: warming ? 'warming' : liquidity === 'baixa' ? 'low' : 'normal' } : {}),
    worth, gold, coins: gold, goldTotal: gold * d.qty, ...(gems !== undefined ? { gems } : {}), confidence, ...(liquidity ? { liquidity } : {}), ...(warming ? { warming } : {}),
    note: worth ? note : `abaixo do preço mínimo do Mercado (${ctx.minGold})`,
  };
}

/** Item não se vende ao NPC desde 15/10/2026; só sobra preço de NPC em loot antigo do catálogo. */
export function npcItemPrice(item: Dict | undefined): number | undefined {
  const p = fin(item?.npcPrice);
  return item?.category === 'loot' && p !== null && p > 0 ? p : undefined;
}

export function dropView(d: DropRecord, ctx: DropValueContext): DropView {
  const item = ctx.items.get(d.itemId);
  const icon = str(item?.icon);
  const npcSell = npcItemPrice(item);
  return {
    ts: d.ts, itemId: d.itemId, name: d.name, qty: d.qty,
    rarity: dropRarity(d.itemId, d.name, item),
    ...(icon ? { icon } : {}),
    market: dropWorth(d, ctx),
    ...(npcSell !== undefined ? { npcSell } : {}),
  };
}

/** Capturas que pedem preço agora: as que podem ir ao Mercado, das mais recentes (até 2 h). */
export function capturesToPrice(list: CaptureRecord[] | undefined, species: (id: number) => SpeciesInfo | null, now: number): { sp: number; name: string; currency: Currency }[] {
  const out: { sp: number; name: string; currency: Currency }[] = [];
  const seen = new Set<string>();
  for (const c of list ?? []) {
    if (now - c.ts > 2 * 3_600_000) break;
    const sp = species(c.speciesId);
    const grade = c.serverGrade ?? captureGrade({ ivs: c.ivs, quality: c.quality, potencia: c.potencia, shiny: c.shiny }, sp);
    if (marketBlock(c, grade, isLegendary(sp))) continue;
    const currency: Currency = c.shiny ? 'orb' : 'gold';
    const k = `${c.speciesId}:${currency}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ sp: c.speciesId, name: sp?.name ?? c.name, currency });
  }
  return out;
}

/** Registros salvos vindos do disco: descarta o que não tem forma válida. */
export function normalizeCaptures(v: unknown): CaptureRecord[] {
  return (Array.isArray(v) ? v : []).filter((c): c is CaptureRecord => isObj(c) && fin(c.ts) !== null && fin(c.speciesId) !== null && typeof c.name === 'string').slice(0, RECENT_LIMIT);
}
export function normalizeDrops(v: unknown): DropRecord[] {
  return (Array.isArray(v) ? v : []).filter((d): d is DropRecord => isObj(d) && fin(d.ts) !== null && fin(d.itemId) !== null && typeof d.name === 'string' && fin(d.qty) !== null).slice(0, RECENT_LIMIT);
}
