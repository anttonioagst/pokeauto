// Cérebro dos suprimentos: decide QUAL poção, revive e pokébola comprar e QUANTO, por custo-benefício medido.
// Modelo explicável, sem LLM: cada escolha vem com um "porquê" curto em português, com os números que decidiram.
// - Poção: custo por HP efetivamente aproveitado. O auto do jogo usa a poção quando o HP cai abaixo do limiar
//   (estado.automation.hpLimiar, 10% a 100%, padrão 30%): o que ela cura acima do HP que falta é desperdício.
//   Entre as que dão conta do dano medido por abate, a de menor gold por HP aproveitado.
// - Time caindo no Centro com frequência: poção grande não salva a hunt; compra a barata, sem estocar, e avisa o
//   Autopilot para preferir hunt mais fácil.
// - Revive: pela taxa medida de desmaios; time caindo = o mais barato e só o mínimo.
// - Pokébola: custo por captura esperada contra a chance de capturar o alvo dentro da janela da captura
//   (corpos por hora medidos). Alvo da Pokédex/Top Catch vale bola melhor; sem alvo, só estoque mínimo barato.
// Puro: sem Electron, testável em Node.
import type { Dict } from '../pokeidle/protocol';
import { type CaptureRules, type CaptureTarget, type ShopEntry, DEFAULT_CAPTURE, captureChance, effectiveHeal, isPremiumHeal, stockOf } from './shop';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };
const fmt = (n: number, d = 0) => n.toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const pct = (x: number) => `${Math.round(x * 100)}%`;

// ---------------------------------------------------------------- time e dano (medidos)

/** Limiar padrão do "Usar Poções" do jogo (30%). */
export const DEFAULT_HP_THRESHOLD = 0.3;
/** Uma poção que cura menos que isso do HP máximo por uso não segura a luta (usa várias por abate). */
export const ADEQUATE_HEAL = 0.15;
/** Sem dano medido, a poção "adequada" custa no máximo isso × o melhor gold por HP. */
export const UNMEASURED_COST_CAP = 2;
/** Centro (nocaute) a cada 30 min ou menos: o time não aguenta a hunt. */
export const STRUGGLE_WIPES_PER_HOUR = 2;
/** Nocautes recentes que já bastam para dizer que o time não aguenta (antes de ter 10 min de amostra). */
export const STRUGGLE_RECENT_WIPES = 3;
export const PRESSED_WIPES_PER_HOUR = 0.5;

export interface TeamHp {
  /** HP máximo do pokémon em campo (estado.activeId); sem ele, a média do time. */
  maxHp: number | null;
  name: string | null;
  /** Média do HP máximo do time em campo. */
  avgMaxHp: number | null;
  count: number;
  /** hpLimiar do auto do jogo (fração). */
  threshold: number;
}

const pokemonList = (estado: Dict): Dict[] => {
  const p = estado.pokemons;
  return (Array.isArray(p) ? p : isObj(p) ? Object.values(p) : []).filter(isObj);
};

/** HP do time a partir do estado: o ativo, a média e o limiar da poção. */
export function readTeamHp(estado: Dict): TeamHp {
  const team = pokemonList(estado).filter((p) => p.slot !== null && p.slot !== undefined && (fin(p.maxHp) ?? 0) > 0);
  const hps = team.map((p) => fin(p.maxHp)!);
  const avg = hps.length ? hps.reduce((a, b) => a + b, 0) / hps.length : null;
  const activeId = fin(estado.activeId);
  const active = activeId === null ? undefined : team.find((p) => fin(p.id) === activeId);
  const a = isObj(estado.automation) ? estado.automation : {};
  const lim = fin(a.hpLimiar);
  const nome = active ? (typeof active.nome === 'string' ? active.nome : typeof active.name === 'string' ? active.name : null) : null;
  return {
    maxHp: active ? fin(active.maxHp) : avg,
    name: nome,
    avgMaxHp: avg,
    count: team.length,
    threshold: lim !== null && lim > 0 && lim <= 1 ? lim : DEFAULT_HP_THRESHOLD,
  };
}

/** Taxas medidas em batalha (por hora; null = amostra curta). */
export interface CombatRates {
  killsPerHour: number | null;
  faintsPerHour: number | null;
  wipesPerHour: number | null;
  /** Nocautes nos últimos 10 min (vale antes de fechar a amostra). */
  recentWipes: number;
  /** Usos por hora de cada poção (id → usos/h). */
  potionUses: Record<number, number>;
  revivesPerHour: number | null;
  goldPerHour: number | null;
  /** Dano recebido por hora, somado dos golpes do selvagem ({k:'ataque', dano}); null = sem golpe medido. */
  damagePerHour?: number | null;
  /** Minutos desde o último nocaute (null = nenhum na janela). */
  minutesSinceWipe?: number | null;
  /** Abates desde o último nocaute (blocos limpos). */
  killsSinceWipe?: number;
}

export type TeamHealthLevel = 'unknown' | 'ok' | 'pressed' | 'struggling';
export interface TeamHealth { level: TeamHealthLevel; minutesBetweenWipes: number | null; text: string }

/** O time aguenta a hunt? Pela frequência de nocaute (ida ao Centro) e desmaios medidos. */
/** Sem nocaute há esse tempo, com abates no meio (blocos limpos), "caindo" vira "apertado". */
export const CLEAN_RECOVERY_MIN = 10;
export const CLEAN_RECOVERY_KILLS = 10;

export function assessTeam(r: Pick<CombatRates, 'wipesPerHour' | 'faintsPerHour' | 'recentWipes' | 'minutesSinceWipe' | 'killsSinceWipe'>): TeamHealth {
  const wph = r.wipesPerHour;
  const every = wph && wph > 0 ? Math.max(1, Math.round(60 / wph)) : null;
  const clean = r.minutesSinceWipe != null && r.minutesSinceWipe >= CLEAN_RECOVERY_MIN && (r.killsSinceWipe ?? 0) >= CLEAN_RECOVERY_KILLS;
  if (((wph !== null && wph >= STRUGGLE_WIPES_PER_HOUR) || r.recentWipes >= STRUGGLE_RECENT_WIPES) && clean) {
    // Caiu há pouco, mas já lutou blocos limpos: sai do modo cauteloso sem esperar a janela de 30 min esvaziar.
    return { level: 'pressed', minutesBetweenWipes: every, text: `Time voltou a aguentar: ${r.killsSinceWipe} abates em ${Math.round(r.minutesSinceWipe!)} min sem ir ao Centro.` };
  }
  if ((wph !== null && wph >= STRUGGLE_WIPES_PER_HOUR) || r.recentWipes >= STRUGGLE_RECENT_WIPES) {
    const when = every !== null ? `a cada ~${every} min` : `${r.recentWipes} vezes em 10 min`;
    return { level: 'struggling', minutesBetweenWipes: every, text: `Time caindo no Centro ${when}: a hunt está forte demais para o time.` };
  }
  if (wph === null) return { level: 'unknown', minutesBetweenWipes: null, text: 'Medindo o ritmo de nocautes (10 min).' };
  if (wph >= PRESSED_WIPES_PER_HOUR) return { level: 'pressed', minutesBetweenWipes: every, text: `Time vai ao Centro a cada ~${every} min.` };
  return { level: 'ok', minutesBetweenWipes: every, text: wph > 0 ? `Time aguenta a hunt (Centro a cada ~${every} min).` : 'Time aguenta a hunt (sem nocaute medido).' };
}

/** HP a curar por abate: o que as poções curaram (até o que faltava) mais um HP cheio por desmaio. */
/**
 * Dano medido por abate: os golpes que o pokémon em campo levou ({k:'ataque', por != 'jogador', dano}) divididos
 * pelos abates. É o número real; a estimativa por curas e desmaios (damagePerKill) fica só de reserva.
 */
export function measuredDamagePerKill(r: Pick<CombatRates, 'killsPerHour' | 'damagePerHour'>): number | null {
  if (!r.killsPerHour || r.killsPerHour <= 0 || !r.damagePerHour || r.damagePerHour <= 0) return null;
  return r.damagePerHour / r.killsPerHour;
}

/** Estimativa (sem golpes medidos): HP reposto pelas curas que cabiam + um HP cheio por desmaio, por abate. */
export function damagePerKill(shop: ShopEntry[], team: TeamHp, r: CombatRates): number | null {
  const M = team.maxHp;
  if (!M || !r.killsPerHour || r.killsPerHour <= 0) return null;
  const headroom = (1 - team.threshold) * M;
  let healed = 0;
  for (const [id, uses] of Object.entries(r.potionUses)) {
    const e = shop.find((x) => x.kind === 'item' && x.id === Number(id) && x.category === 'heal');
    if (e) healed += uses * Math.min(effectiveHeal(e, M), headroom);
  }
  const hpPerHour = healed + (r.faintsPerHour ?? 0) * M;
  return hpPerHour > 0 ? hpPerHour / r.killsPerHour : null;
}

// ---------------------------------------------------------------- poção

export interface PotionScore {
  entry: ShopEntry;
  /** Cura por uso no pokémon em campo. */
  heal: number;
  /** Cura que cabe no HP que falta quando o auto usa a poção. */
  useful: number;
  /** Fração da cura jogada fora (acima do HP máximo). */
  waste: number;
  /** Gold por HP aproveitado. */
  costPerHp: number;
  adequate: boolean;
}

export interface PotionDecision {
  entry: ShopEntry;
  reason: string;
  scores: PotionScore[];
  /** Mais barata por unidade (para não ficar sem quando o orçamento aperta). */
  fallback: ShopEntry | null;
}

/** Pontuação de cada poção para o pokémon em campo: cura aproveitada, desperdício e gold por HP. */
export function scorePotions(shop: ShopEntry[], team: TeamHp, dmgPerKill: number | null, measured = dmgPerKill !== null): PotionScore[] {
  const M = team.maxHp ?? 0;
  const heals = shop.filter((e) => e.category === 'heal' && e.buyable && (e.healPct || e.healAmount));
  if (!M) return heals.map((e) => ({ entry: e, heal: 0, useful: 0, waste: 0, costPerHp: Infinity, adequate: false }));
  const headroom = (1 - team.threshold) * M;
  // Cura que dá conta: o dano medido por abate, entre 15% do HP e o que falta no limiar.
  const need = Math.min(headroom, Math.max(ADEQUATE_HEAL * M, dmgPerKill ?? 0));
  const rows = heals.map((e) => {
    const heal = effectiveHeal(e, M);
    const useful = Math.min(heal, headroom);
    return { entry: e, heal, useful, waste: heal > 0 ? 1 - useful / heal : 0, costPerHp: e.price / Math.max(1, useful), adequate: useful >= need - 1e-9 };
  });
  // Sem dano medido nos golpes (logo depois de abrir o app, ou só a estimativa por curas e desmaios) o piso é um
  // palpite: não vale pagar mais que 2× o melhor gold/HP por ele (era assim que a conta fraca caía na Golden Potion).
  if (!measured) {
    const best = Math.min(...rows.map((r) => r.costPerHp));
    for (const r of rows) if (r.costPerHp > best * UNMEASURED_COST_CAP) r.adequate = false;
  }
  return rows;
}

/** A Golden só tem papel quando cura pelo menos isso × a melhor poção comum por uso (senão a comum dá conta mais barata). */
export const PREMIUM_HEAL_GAIN = 1.5;

/**
 * Poção certa. Sem HP conhecido: a mais barata. Time caindo no Centro: a mais barata por unidade entre as que
 * custam até 2× o melhor gold/HP (poção grande não segura uma hunt forte demais). Senão: entre as que dão conta do
 * dano medido, a de menor gold por HP aproveitado; se nenhuma dá conta, a que mais cura sem desperdício.
 * A Golden (cura premium, shop isPremiumHeal) fica fora da escolha comum. Só entra quando tem papel claro: o dano
 * MEDIDO nos golpes passa do que qualquer poção comum cura, ela cura ≥ 1,5× a melhor comum e o lote dela cabe no
 * orçamento (`premiumBudget` ≥ preço × `premiumLot`).
 */
export function decidePotion(
  shop: ShopEntry[], team: TeamHp,
  ctx: { dmgPerKill: number | null; health: TeamHealth; dmgMeasured?: boolean; premiumBudget?: number; premiumLot?: number },
): PotionDecision | null {
  const all = shop.filter((e) => e.category === 'heal' && e.buyable && (e.healPct || e.healAmount));
  if (!all.length) return null;
  const regularOnly = all.filter((e) => !isPremiumHeal(e));
  // Só a Golden à venda: ela é a poção (melhor que ficar sem).
  const pool = regularOnly.length ? regularOnly : all;
  const cheapest = [...pool].sort((a, b) => a.price - b.price)[0];
  const M = team.maxHp;
  if (!M) return { entry: cheapest, reason: 'HP do time desconhecido: a poção mais barata', scores: [], fallback: null };
  // dmgMeasured ausente = o número veio medido (chamadas antigas); a Economia passa false para a estimativa.
  const measured = ctx.dmgPerKill !== null && ctx.dmgMeasured !== false;
  // Comuns pontuadas entre si (a Golden não mexe no piso de 2× o melhor gold/HP delas); a Golden contra todas.
  const scores = scorePotions(pool, team, ctx.dmgPerKill, measured);
  const allScores = [...scores, ...scorePotions(all, team, ctx.dmgPerKill, measured).filter((x) => !pool.includes(x.entry))];
  const who = team.name ? `do ${team.name}` : 'do pokémon em campo';
  const hpTxt = `HP ${fmt(M)} ${who}`;
  const bestCpH = Math.min(...scores.map((s) => s.costPerHp));
  const wasteNote = (w: PotionScore) => {
    const big = [...scores].filter((s) => s.entry !== w.entry && s.waste >= 0.2).sort((a, b) => b.entry.price - a.entry.price)[0];
    return big ? `; ${big.entry.name} jogaria fora ${pct(big.waste)} da cura` : '';
  };
  let pick: PotionScore;
  let reason: string;
  if (ctx.health.level === 'struggling') {
    pick = [...scores].filter((s) => s.costPerHp <= bestCpH * 2).sort((a, b) => a.entry.price - b.entry.price || a.costPerHp - b.costPerHp)[0];
    reason = `${ctx.health.text.replace(/\.$/, '')}; poção grande não segura a luta, então a mais barata que rende (${fmt(pick.costPerHp, 1)} gold/HP no ${hpTxt})`;
  } else {
    const ok = scores.filter((s) => s.adequate).sort((a, b) => a.costPerHp - b.costPerHp || b.useful - a.useful);
    // Golden mais barata por HP aproveitado que a melhor comum: papel claro, se o lote couber.
    // Sem dano medido, só se a unidade também não for mais cara que a comum escolhida (senão é palpite de 2.500 a unidade).
    const premiumCheap = allScores.filter((p) => !pool.includes(p.entry) && p.adequate && (!ok.length || p.costPerHp < ok[0].costPerHp)
      && (measured || !ok.length || p.entry.price <= ok[0].entry.price)
      && (ctx.premiumBudget ?? Infinity) >= p.entry.price * Math.max(1, ctx.premiumLot ?? 1)).sort((a, b) => a.costPerHp - b.costPerHp)[0];
    if (premiumCheap && ok.length) ok.unshift(premiumCheap);
    if (ok.length) {
      pick = ok[0];
      const src = ctx.dmgMeasured ? 'o dano medido nos golpes' : 'o dano estimado pelas curas e desmaios';
      const dmg = ctx.dmgPerKill && ctx.dmgPerKill > ADEQUATE_HEAL * M ? `${src} (~${fmt(ctx.dmgPerKill)} HP por abate) pede ${fmt(pick.useful)} HP por uso; ` : '';
      reason = `${dmg}menor custo por HP aproveitado (${fmt(pick.costPerHp, 1)} gold/HP no ${hpTxt}, limiar ${pct(team.threshold)})${wasteNote(pick)}`;
    } else if (!measured) {
      pick = [...scores].sort((a, b) => a.costPerHp - b.costPerHp || b.useful - a.useful)[0];
      reason = ctx.dmgPerKill === null
        ? `ainda sem dano medido: menor custo por HP aproveitado (${fmt(pick.costPerHp, 1)} gold/HP no ${hpTxt}); poção maior só se o dano pedir`
        : `o dano estimado (~${fmt(ctx.dmgPerKill)} HP por abate) vem quase todo de desmaios, que poção grande não evita: menor custo por HP aproveitado (${fmt(pick.costPerHp, 1)} gold/HP no ${hpTxt})`;
    } else {
      pick = [...scores].sort((a, b) => b.useful - a.useful || a.costPerHp - b.costPerHp)[0];
      reason = `nenhuma poção cura o dano medido (~${fmt(ctx.dmgPerKill ?? 0)} HP por abate) no ${hpTxt}: a que mais cura (${fmt(pick.useful)} HP, ${fmt(pick.costPerHp, 1)} gold/HP)`;
      // Papel da Golden: o dano medido passa das comuns e ela cura bem mais. Só se o lote couber no orçamento.
      const premium = allScores.filter((s) => !pool.includes(s.entry) && s.useful >= pick.useful * PREMIUM_HEAL_GAIN)
        .sort((a, b) => a.costPerHp - b.costPerHp)[0];
      if (premium) {
        const lot = premium.entry.price * Math.max(1, ctx.premiumLot ?? 1);
        if ((ctx.premiumBudget ?? Infinity) >= lot) {
          reason = `nenhuma poção comum cura o dano medido (~${fmt(ctx.dmgPerKill ?? 0)} HP por abate) no ${hpTxt}; ${premium.entry.name} cura ${fmt(premium.useful)} HP (${fmt(premium.useful / Math.max(1, pick.useful), 1)}× a ${pick.entry.name}) e o lote cabe no orçamento`;
          pick = premium;
        } else {
          reason += `; ${premium.entry.name} curaria mais, mas o lote (${fmt(lot)} gold) não cabe no orçamento`;
        }
      }
    }
  }
  const fallback = pick.entry !== cheapest && cheapest.price < pick.entry.price ? cheapest : null;
  return { entry: pick.entry, reason, scores: allScores, fallback };
}

// ---------------------------------------------------------------- revive

export function decideRevive(shop: ShopEntry[], ctx: { health: TeamHealth; revivesPerHour: number | null }): { entry: ShopEntry; reason: string } | null {
  const revs = shop.filter((e) => e.category === 'revive' && e.buyable);
  if (!revs.length) return null;
  if (ctx.health.level === 'struggling') {
    const e = [...revs].sort((a, b) => a.price - b.price)[0];
    return { entry: e, reason: `${ctx.health.text.replace(/\.$/, '')}; revive só adia o nocaute: o mais barato, só o mínimo` };
  }
  const e = [...revs].sort((a, b) => a.price / (a.revivePct ?? 0.5) - b.price / (b.revivePct ?? 0.5) || (b.revivePct ?? 0) - (a.revivePct ?? 0))[0];
  const rate = ctx.revivesPerHour !== null ? `${fmt(ctx.revivesPerHour, 1)} desmaios revividos por hora; ` : '';
  return { entry: e, reason: `${rate}${e.revivePct ? `menor custo por % revivida (${pct(e.revivePct)} por ${fmt(e.price)} gold)` : 'o revive mais barato'}` };
}

// ---------------------------------------------------------------- pokébola

/** Chance de capturar ao menos uma vez em `n` arremessos. */
export const chanceIn = (p: number, n: number): number => (n <= 0 ? 0 : 1 - (1 - p) ** n);
/** Arremessos para chegar a `goal` de chance de captura. */
export const throwsFor = (p: number, goal = 0.9): number => (p >= 1 ? 1 : Math.ceil(Math.log(1 - goal) / Math.log(1 - p)));

/** Chance mínima de capturar um alvo valioso dentro da janela para aceitar a bola mais barata. */
export const WINDOW_SUCCESS = 0.8;

export type TargetValue = 'high' | 'low' | 'shiny';

export interface BallTarget extends CaptureTarget {
  /** high = Pokédex, Top Catch, Prey de captura, raro; low = comum / sem alvo; shiny = arremessar em todo corpo. */
  value?: TargetValue;
  /** Corpos por hora (abates medidos; uma espécie por hunt). */
  corpsesPerHour?: number | null;
  /** Janela da captura (min) antes de pular a espécie. */
  windowMinutes?: number;
}

export interface BallDecision {
  ballId: number;
  name: string;
  chance: number;
  /** Gold esperado por captura (preço / chance); null para bola que não se compra. */
  costPerCapture: number | null;
  stock: number;
  needsBuy: boolean;
  reason: string;
  /** Arremessos para ~90% de chance (lote de compra para um alvo). */
  throws90: number;
  /** Chance de capturar dentro da janela (null = ritmo de abates desconhecido). */
  windowChance: number | null;
}

const pctTxt = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 2 : 0).replace('.', ',')}%`;

/**
 * Bola por custo por captura esperada:
 * - low (comum, sem alvo): menor gold por captura;
 * - shiny (Lançar sem Parar em todo corpo): menor preço por arremesso (o brilho sai no arremesso, igual em qualquer bola);
 * - high (Pokédex/Top Catch/raro): a mais barata que chega a 80% de chance de capturar dentro da janela pelos corpos
 *   medidos por hora; se nenhuma chega, a de maior chance. Sem ritmo medido, começa pela mais barata por captura.
 * Bola que não se compra (Beast Ball) só entra para alvo valioso.
 */
export function decideBall(shop: ShopEntry[], estado: Dict, t: BallTarget, r: CaptureRules = DEFAULT_CAPTURE): BallDecision | null {
  const value: TargetValue = t.value ?? (t.goal === 'fast' ? 'high' : 'low');
  const balls = shop.filter((e) => e.category === 'ball' && e.catchRate && (e.buyable || (value === 'high' && stockOf(estado, e) > 0)));
  if (!balls.length) return null;
  const n = t.corpsesPerHour && t.corpsesPerHour > 0 ? (t.corpsesPerHour * (t.windowMinutes ?? 30)) / 60 : null;
  const rows = balls.map((e) => {
    const chance = captureChance(e.catchRate!, t, r);
    const stock = stockOf(estado, e);
    return { e, chance, stock, cpc: e.buyable ? e.price / chance : 0, win: n === null ? null : chanceIn(chance, n) };
  });
  const who = t.name ? ` para ${t.name}${t.tetoCaptura ? ` (degrau ${t.tetoCaptura})` : ''}` : '';
  let w: (typeof rows)[number];
  let reason: string;
  const cheapest = () => [...rows].filter((x) => x.e.buyable).sort((a, b) => a.cpc - b.cpc || b.chance - a.chance)[0] ?? rows[0];
  if (value === 'shiny') {
    w = [...rows].filter((x) => x.e.buyable).sort((a, b) => a.e.price - b.e.price)[0] ?? rows[0];
    reason = `caça de shiny: o brilho sai no arremesso, igual em qualquer bola; a mais barata por arremesso (${fmt(w.e.price)} gold)`;
  } else if (value === 'low') {
    w = cheapest();
    reason = `${t.name ? `alvo comum${who}` : 'sem alvo valioso'}: menor gold por captura (~${fmt(w.cpc)} gold, ${pctTxt(w.chance)} por arremesso)`;
  } else if (n === null) {
    w = cheapest();
    reason = `alvo da Pokédex${who}, ainda sem ritmo de abates medido: começo pela menor gold por captura (~${fmt(w.cpc)} gold, ${pctTxt(w.chance)} por arremesso)`;
  } else {
    const winTxt = `${Math.round(n)} corpos em ${t.windowMinutes ?? 30} min`;
    const ok = rows.filter((x) => (x.win ?? 0) >= WINDOW_SUCCESS).sort((a, b) => a.cpc - b.cpc || b.chance - a.chance);
    if (ok.length) {
      w = ok[0];
      const cheaper = cheapest();
      const vs = cheaper.e !== w.e ? `; a ${cheaper.e.name} ficaria em ${pctTxt(cheaper.win ?? 0)}` : '';
      reason = `alvo da Pokédex${who}: a mais barata com ${pctTxt(w.win!)} de chance de capturar na janela (${winTxt}, ${pctTxt(w.chance)} por arremesso)${vs}`;
    } else {
      w = [...rows].sort((a, b) => b.chance - a.chance || a.e.price - b.e.price)[0];
      reason = `alvo da Pokédex${who}: nenhuma bola chega a ${pctTxt(WINDOW_SUCCESS)} na janela (${winTxt}); a de maior chance (${pctTxt(w.win ?? 0)}, ${pctTxt(w.chance)} por arremesso)`;
    }
  }
  return {
    ballId: w.e.id, name: w.e.name, chance: w.chance, costPerCapture: w.e.buyable ? w.cpc : null, stock: w.stock, needsBuy: w.stock < 1,
    reason, throws90: throwsFor(w.chance), windowChance: w.win,
  };
}

// ---------------------------------------------------------------- quantidade

/** A reposição enche até o dobro do mínimo (lote), nunca 1 por vez. */
export const LOT_FACTOR = 2;

/**
 * Estoque-alvo depois da compra: o consumo medido para `hours`, no mínimo um lote (2× o mínimo).
 * Time caindo no Centro: poção e revive ficam só no mínimo (não estocar numa hunt que derruba o time).
 */
export function stockTarget(i: { role: 'potion' | 'revive' | 'ball'; min: number; perHour: number | null; hours: number; health: TeamHealthLevel; lot?: number }): number {
  const byRate = i.perHour !== null ? Math.ceil(i.perHour * i.hours) : 0;
  if (i.role !== 'ball' && i.health === 'struggling') return Math.max(i.min, Math.min(byRate, i.min * LOT_FACTOR));
  return Math.max(i.min * LOT_FACTOR, byRate, i.lot ?? 0);
}
