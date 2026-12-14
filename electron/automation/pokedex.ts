// Pokédex, catálogo de hunts por espécie, VIP, bolas e corpos no chão. Puro: sem Electron, testável em Node.
// Fonte: cliente oficial pokeidle.io (app.js v1.540.10) e módulos públicos:
// - Pokédex: estado.pokedex = { [chave]: { k: abates, c: capturas, sv, sc } }; deltas em estado.dexMud / dexFora
//   (shared/estado-delta.mjs). Espécie capturada = c > 0 (especiesComCaptura, app.js l. 58330).
// - Hunts: welcome.hunts = [{ slug, nome, area, nivel, especies: [{ pokeId, nome, pontos }] }] (uma espécie por hunt hoje).
// - VIP: estado.loja.vip (app.js l. 32766 / 36328). Auto-ball (Lançar até Capturar) é benefício VIP.
// - Bolas: estado.balls[id]; catálogo welcome.catalogoBolas [{ id, nome, catchRate, priceGold, compravel }].
// - Corpos: {t:'campo', mobs:[{ s: slot, morto, expiraEm, nome, level, ... }], fora:[slot]} (campo.mjs `aplicar`/`corpos`);
//   o arremesso manual é {t:'ball.throw', ballId, slot} (app.js l. 33007). Corpo fica 30 s no chão (TEMPO_CHAO_MS).
import type { Dict } from '../pokeidle/protocol';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };

/** Outland: pokeIds a partir de 2001 têm Pokédex própria e não contam como espécie de hunt comum. */
export const OUTLAND_POKE_MIN = 2001;

export interface DexEntry { k: number; c: number }

/** Pokédex da conta: base do welcome/estado cheio + o que chegou em dexMud (nosso mesclador guarda em estado.dex). */
export function readPokedex(estado: Dict): Record<string, DexEntry> {
  const out: Record<string, DexEntry> = {};
  for (const src of [estado.pokedex, estado.dex]) {
    if (!isObj(src)) continue;
    for (const [k, v] of Object.entries(src)) {
      if (!isObj(v)) continue;
      out[k] = { k: Math.max(0, fin(v.k) ?? 0), c: Math.max(0, fin(v.c) ?? 0) };
    }
  }
  return out;
}

/** A Pokédex já chegou (sem ela, não dá para dizer o que falta). */
export const pokedexKnown = (estado: Dict): boolean => isObj(estado.pokedex);

export const captured = (dex: Record<string, DexEntry>, pokeId: number): boolean => (dex[String(pokeId)]?.c ?? 0) > 0;

export interface HuntSpecies { pokeId: number; name: string; points: number }
/**
 * `level` é o nível dos mobs (welcome `nivel`); `minLevel` é o requisito do treinador (`nivelMin`) quando o catálogo o
 * traz separado. Os dois podem divergir: liberar usa o requisito, dificuldade e XP usam o nível do mob.
 */
export interface HuntEntry { slug: string; name: string; area: string; level: number; minLevel?: number; species: HuntSpecies[] }

/** Requisito de nível do treinador para entrar na hunt (sem `nivelMin` no catálogo, o nível do mob). */
export const huntRequirement = (h: { level: number; minLevel?: number }): number => h.minLevel ?? h.level;

/** welcome.hunts com as espécies (normalizeHunts do Autopilot descarta essa parte). */
export function parseHuntCatalog(raw: unknown): HuntEntry[] {
  const list: [string | null, unknown][] = Array.isArray(raw) ? raw.map((h) => [null, h]) : isObj(raw) ? Object.entries(raw) : [];
  const out: HuntEntry[] = [];
  for (const [key, h] of list) {
    if (!isObj(h)) continue;
    const slug = typeof h.slug === 'string' && h.slug ? h.slug : key;
    if (!slug) continue;
    const level = fin(h.nivel) ?? fin(h.nivelMin) ?? fin(h.minNivel) ?? 0;
    const req = fin(h.nivelMin) ?? fin(h.minNivel);
    const species: HuntSpecies[] = [];
    for (const e of Array.isArray(h.especies) ? h.especies : []) {
      if (!isObj(e)) continue;
      const pokeId = fin(e.pokeId);
      if (pokeId === null || pokeId < 1) continue;
      species.push({ pokeId, name: typeof e.nome === 'string' && e.nome ? e.nome : `#${pokeId}`, points: fin(e.pontos) ?? 0 });
    }
    const entry: HuntEntry = { slug, name: typeof h.nome === 'string' ? h.nome : slug, area: h.area === 'outland' || h.regiao === 'outland' || /^outland/i.test(slug)
      ? 'outland' : typeof h.area === 'string' ? h.area : '', level, species };
    if (req !== null && req !== level) entry.minLevel = req;
    out.push(entry);
  }
  return out.sort((a, b) => a.level - b.level);
}

export interface CaptureTarget { pokeId: number; name: string; slug: string; huntName: string; huntLevel: number }

/**
 * Espécies que faltam na Pokédex e dá para capturar agora: hunt liberada pelo nível, fora da Outland,
 * fora das hunts arriscadas (nocaute recente) e fora das espécies puladas (tempo esgotado).
 * Ordem: espécie preferida (Prey de captura) primeiro, depois hunt de nível mais alto (mais XP enquanto captura,
 * espécies mais raras do catálogo liberado). Cada espécie aparece uma vez, na hunt de menor nível que a tem.
 */
export function missingTargets(
  dex: Record<string, DexEntry>,
  hunts: HuntEntry[],
  level: number,
  opts: { skip?: Set<number>; risky?: Set<string>; prefer?: Set<number> } = {},
): CaptureTarget[] {
  const best = new Map<number, CaptureTarget>();
  for (const h of hunts) {
    if (h.area === 'outland' || huntRequirement(h) > level || opts.risky?.has(h.slug)) continue;
    for (const s of h.species) {
      if (s.pokeId >= OUTLAND_POKE_MIN || captured(dex, s.pokeId) || opts.skip?.has(s.pokeId)) continue;
      const cur = best.get(s.pokeId);
      if (!cur || h.level < cur.huntLevel) best.set(s.pokeId, { pokeId: s.pokeId, name: s.name, slug: h.slug, huntName: h.name, huntLevel: h.level });
    }
  }
  const pref = opts.prefer ?? new Set<number>();
  return [...best.values()].sort((a, b) =>
    Number(pref.has(b.pokeId)) - Number(pref.has(a.pokeId)) || b.huntLevel - a.huntLevel || a.pokeId - b.pokeId);
}

/** Contagem da Pokédex das hunts comuns: total de espécies do catálogo e quantas já têm captura. */
export function dexProgress(dex: Record<string, DexEntry>, hunts: HuntEntry[]): { caught: number; total: number } {
  const all = new Set<number>();
  for (const h of hunts) if (h.area !== 'outland') for (const s of h.species) if (s.pokeId < OUTLAND_POKE_MIN) all.add(s.pokeId);
  let caught = 0;
  for (const id of all) if (captured(dex, id)) caught++;
  return { caught, total: all.size };
}

/** VIP: true/false pelo estado; null = estado ainda sem a loja. vipAte (quando vier) precisa estar no futuro. */
export function vipActive(estado: Dict, serverNow: number): boolean | null {
  const l = estado.loja;
  if (!isObj(l)) return null;
  if (l.vip !== true) return false;
  const ate = fin(l.vipAte);
  return ate === null || ate <= 0 || ate > serverNow;
}

export interface BallInfo { id: number; name: string; catchRate: number; price: number; buyable: boolean }

export function parseBalls(raw: unknown): BallInfo[] {
  const out: BallInfo[] = [];
  for (const b of Array.isArray(raw) ? raw : []) {
    if (!isObj(b)) continue;
    const id = fin(b.id);
    if (id === null) continue;
    out.push({
      id, name: typeof b.nome === 'string' ? b.nome : `Ball #${id}`, catchRate: fin(b.catchRate) ?? 1,
      price: Math.max(0, fin(b.priceGold) ?? 0), buyable: b.compravel === true,
    });
  }
  return out.sort((a, b) => a.catchRate - b.catchRate);
}

export const ballStock = (estado: Dict, id: number): number =>
  Math.max(0, Math.floor(fin(isObj(estado.balls) ? estado.balls[id] : 0) ?? 0));

/**
 * Recuo local da Economia: a bola mais barata que a conta tem para alvo de hunt baixa;
 * a melhor que tem para alvo de hunt alta (mais perto do nível do treinador, onde cada corpo é mais valioso).
 */
export function fallbackBall(estado: Dict, balls: BallInfo[], target: { huntLevel: number }, level: number): number | null {
  // Bola que não se compra por gold (Beast Ball) fica de fora: é rara demais para o recuo gastar sozinho.
  const have = balls.filter((b) => b.buyable && ballStock(estado, b.id) > 0);
  if (!have.length) return null;
  const hard = level > 0 && target.huntLevel >= Math.max(20, level * 0.75);
  return (hard ? have[have.length - 1] : have[0]).id;
}

// ---------------------------------------------------------------- corpos no chão (caminho sem VIP)

export interface Corpse { slot: number; name: string; level: number; expiresAt: number }

/** Espelho mínimo do Campo do cliente: só o que precisa para arremessar bola num corpo. */
export class CorpseTracker {
  private mobs = new Map<number, { name: string; level: number; dead: boolean; expiresAt: number }>();

  reset(): void { this.mobs.clear(); }

  /** {t:'campo.init'} zera a cena; {t:'campo'} é delta (mobs / fora). */
  ingest(m: Dict): void {
    if (m.t === 'campo.init') this.mobs.clear();
    else if (m.t !== 'campo') return;
    for (const raw of Array.isArray(m.mobs) ? m.mobs : []) {
      if (!isObj(raw)) continue;
      const slot = fin(raw.s);
      if (slot === null) continue;
      const cur = this.mobs.get(slot) ?? { name: '', level: 0, dead: false, expiresAt: 0 };
      if (typeof raw.nome === 'string') cur.name = raw.nome;
      if (fin(raw.level) !== null) cur.level = fin(raw.level)!;
      if (typeof raw.morto === 'boolean') cur.dead = raw.morto;
      if (fin(raw.expiraEm) !== null) cur.expiresAt = fin(raw.expiraEm)!;
      this.mobs.set(slot, cur);
    }
    for (const s of Array.isArray(m.fora) ? m.fora : []) { const slot = fin(s); if (slot !== null) this.mobs.delete(slot); }
  }

  /** Corpos ainda no chão (relógio do servidor), do que vence por último para o que vence primeiro. */
  corpses(serverNow: number): Corpse[] {
    const out: Corpse[] = [];
    for (const [slot, e] of this.mobs) if (e.dead && e.expiresAt > serverNow) out.push({ slot, name: e.name, level: e.level, expiresAt: e.expiresAt });
    return out.sort((a, b) => b.expiresAt - a.expiresAt);
  }
}

const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
export const sameSpecies = (a: string, b: string): boolean => !!a && !!b && norm(a) === norm(b);

/** Evento de batalha {k:'capturado', pokemon:{ speciesId, nome }}: espécie capturada (null = não é captura). */
export function capturedSpecies(ev: unknown): { pokeId: number | null; name: string } | null {
  if (!isObj(ev) || ev.k !== 'capturado' || !isObj(ev.pokemon)) return null;
  const p = ev.pokemon;
  return { pokeId: fin(p.speciesId) ?? fin(p.pokeId), name: typeof p.nome === 'string' ? p.nome : '' };
}
