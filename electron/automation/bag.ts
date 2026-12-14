// O que o Modo Leve mostra da mochila e dos bônus, lido do estado do jogo com as mesmas regras do cliente oficial:
// - moedas (pintarTreinador: gold, diamonds, orbs);
// - bolas e itens de cura/revive com quantidade (estado.balls / estado.items), marcando os que o auto do jogo usa
//   (automation.ballIds com auto-ball ligado, potionIds, reviveIds);
// - time com HP (pokémons com slot; o ativo primeiro);
// - bônus ativos (pintarAtivosDoTreinador): boosts da loja (loja.boosts / boostsPausados), VIP, bônus de Twitch/Kick,
//   evento, Sacrifício, e o multiplicador de XP total (bonusXpAgora: produto das partes ainda valendo).
// Horários do jogo vêm no relógio do servidor; saem no relógio local. Puro: sem Electron, testável em Node.
import type { BagView, FieldLog } from '../../shared/types';
import type { Dict } from '../pokeidle/protocol';
import { type ShopEntry, stockOf } from './shop';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? n : null; };
const ids = (v: unknown): Set<number> => new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0));

/** Boosts da loja: nome e ícone mini do jogo (ARQ_ICONE_LOJA → /img/loja/mini-*.png). */
export const BOOST_INFO: Record<string, { label: string; icon: string }> = {
  xp: { label: 'XP do treinador', icon: '/img/loja/mini-xp-treinador.png' },
  pokexp: { label: 'XP dos pokémons', icon: '/img/loja/mini-xp-pokemon.png' },
  loot: { label: 'Loot', icon: '/img/loja/mini-loot.png' },
  captura: { label: 'Captura', icon: '/img/loja/mini-captura.png' },
  shiny: { label: 'Shiny', icon: '/img/loja/mini-shiny.png' },
};
const LIVE_LABEL: Record<string, string> = { xp: 'XP', captura: 'Captura', shiny: 'Shiny' };

export function readBag(estado: Dict, shop: ShopEntry[], serverNow: number, localNow: number,
  catalog: ReadonlyMap<number, Dict> = new Map(), log?: FieldLog,
): BagView {
  const items = isObj(estado.items) ? Object.entries(estado.items).flatMap(([key, value]) => {
    const id = Number(key);
    const qty = fin(value);
    if (!Number.isSafeInteger(id) || id <= 0 || !qty || qty < 1 || !Number.isSafeInteger(qty) || typeof value === 'boolean') return [];
    const item = catalog.get(id);
    const name = item?.name || item?.nome;
    return [{ id, qty, name: typeof name === 'string' ? name : `Item #${id}`,
      ...(typeof item?.icon === 'string' ? { icon: item.icon } : {}) }];
  }) : undefined;
  const local = (t: number) => t + (localNow - serverNow);
  const a = isObj(estado.automation) ? estado.automation : {};
  const autoBall = a.autoBall === true || a.autoBallAteCapturar === true || a.autoBallSemParar === true;
  const usedBalls = autoBall ? ids(a.ballIds) : new Set<number>();
  const usedPotions = a.autoPotion === false ? new Set<number>() : ids(a.potionIds);
  const usedRevives = a.autoRevive === false ? new Set<number>() : ids(a.reviveIds);

  const stockRow = (e: ShopEntry, inUse: boolean) => ({ id: e.id, name: e.name, qty: stockOf(estado, e), inUse });
  const balls = shop.filter((e) => e.kind === 'ball').map((e) => stockRow(e, usedBalls.has(e.id)))
    .filter((r) => r.qty > 0 || r.inUse);
  const heals = shop.filter((e) => e.kind === 'item' && (e.category === 'heal' || e.category === 'revive'))
    .map((e) => ({ ...stockRow(e, (e.category === 'heal' ? usedPotions : usedRevives).has(e.id)), revive: e.category === 'revive' }))
    .filter((r) => r.qty > 0 || r.inUse);

  const pks = (Array.isArray(estado.pokemons) ? estado.pokemons : isObj(estado.pokemons) ? Object.values(estado.pokemons) : []).filter(isObj);
  const activeId = fin(estado.activeId);
  const team = pks.filter((p) => p.slot !== null && p.slot !== undefined)
    .map((p) => {
      const lt = fin(p.looktype);
      const name = typeof p.name === 'string' ? p.name : typeof p.nome === 'string' ? p.nome : '?';
      return {
        ...(p.starter === true ? { starter: true } : {}),
        ...(log && Number(p.id) > 0 ? { fieldKills: log.counts[Number(p.id)] ?? 0 } : {}),
        id: fin(p.id) ?? 0, name, level: fin(p.level) ?? fin(p.nivel) ?? 0, looktype: lt !== null && lt > 1 ? lt : null,
        shiny: p.shiny === true, hp: fin(p.hp), maxHp: fin(p.maxHp), active: activeId !== null && fin(p.id) === activeId, slot: fin(p.slot) ?? 99,
      };
    })
    .sort((x, y) => Number(y.active) - Number(x.active) || x.slot - y.slot)
    .map(({ slot: _slot, ...p }) => p)
    .slice(0, 6);

  const boosts: BagView['boosts'] = [];
  const loja = isObj(estado.loja) ? estado.loja : {};
  const paused = isObj(loja.boostsPausados) ? loja.boostsPausados : {};
  const shopBoosts = isObj(loja.boosts) ? loja.boosts : {};
  for (const key of new Set([...Object.keys(shopBoosts), ...Object.keys(paused)])) {
    const info = BOOST_INFO[key] ?? { label: key, icon: BOOST_INFO.xp.icon };
    const rest = fin(paused[key]) ?? 0;
    const until = fin(shopBoosts[key]) ?? 0;
    if (rest > 0) boosts.push({ key: `boost:${key}`, kind: 'boost', label: info.label, icon: info.icon, until: null, pausedMs: rest });
    else if (until > serverNow) boosts.push({ key: `boost:${key}`, kind: 'boost', label: info.label, icon: info.icon, until: local(until), pausedMs: null });
  }
  const vipUntil = fin(loja.vipAte) ?? 0;
  if (loja.vip === true && (vipUntil <= 0 || vipUntil > serverNow)) {
    boosts.unshift({ key: 'vip', kind: 'vip', label: 'VIP', icon: '/img/loja/mini-vip.png', until: vipUntil > 0 ? local(vipUntil) : null, pausedMs: null });
  }
  for (const platform of ['twitch', 'kick'] as const) {
    const b = isObj(estado[platform]) ? (estado[platform] as Dict).bonus : null;
    if (!isObj(b)) continue;
    for (const [type, v] of Object.entries(b)) {
      const until = fin(v) ?? 0;
      if (until > serverNow) {
        boosts.push({ key: `${platform}:${type}`, kind: platform, label: `${LIVE_LABEL[type] ?? type} +15%`, icon: null, until: local(until), pausedMs: null });
      }
    }
  }
  const ev = isObj(estado.evento) ? estado.evento : null;
  if (ev) {
    const until = fin(ev.terminaEm) ?? 0;
    const xp = Math.max(fin(ev.xpTreinadorPct) ?? 0, fin(ev.xpPokemonPct) ?? 0);
    const farm = fin(ev.farmPct) ?? 0;
    const parts = [xp > 0 ? `XP +${xp}%` : '', farm > 0 ? `farm +${farm}%` : ''].filter(Boolean);
    if (until > serverNow && parts.length) boosts.push({ key: 'evento', kind: 'event', label: `Evento: ${parts.join(', ')}`, icon: null, until: local(until), pausedMs: null });
  }
  for (const [field, label] of [['sacrificio', 'Sacrifício'], ['sacrificioShiny', 'Sacrifício shiny']] as const) {
    const s = isObj(a[field]) ? a[field] as Dict : null;
    const until = fin(s?.ate) ?? 0;
    if (until > serverNow) boosts.push({ key: field, kind: 'sacrifice', label, icon: null, until: local(until), pausedMs: null });
  }

  return {
    gold: fin(estado.gold),
    diamonds: fin(estado.diamonds),
    orbs: fin(estado.orbs),
    fieldSince: log?.since,
    items,
    balls,
    heals,
    autoBall,
    team,
    boosts,
    xpMult: readXpMult(estado.bonusXp, serverNow),
  };
}

/** bonusXpAgora: produto das partes que ainda valem (treinador e pokémon). null = o jogo não mandou. */
export function readXpMult(raw: unknown, serverNow: number): BagView['xpMult'] {
  if (!isObj(raw) || !Array.isArray(raw.partes)) return null;
  const factor = (x: unknown, k: string) => (isObj(x) ? fin(x[k]) : null) || 1;
  const live = raw.partes.filter((x) => isObj(x) && !((fin(x.ate) ?? 0) > 0 && (fin(x.ate) ?? 0) <= serverNow));
  const prod = (k: string) => live.reduce((m: number, x) => m * factor(x, k), 1);
  // O que o total tem além das partes listadas ("outros"), como o cliente.
  const rest = (k: string) => { const r = factor(raw, k) / (raw.partes as unknown[]).reduce((m: number, x) => m * factor(x, k), 1); return Math.abs(r - 1) < 1e-4 ? 1 : r; };
  return { trainer: prod('tr') * rest('tr'), pokemon: prod('pk') * rest('pk'), sources: live.map((x) => String((x as Dict).id ?? '?')) };
}
