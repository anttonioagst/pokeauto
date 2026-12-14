// Economia do Autopilot: suprimentos e gold da conta.
// - Mede o consumo real pelos eventos de batalha (sessao-hunt.mjs do cliente: {k:'bola', ballId}, {k:'cura', itemId},
//   {k:'revive', itemId}) e o gold ganho ({k:'morte', quem:'selvagem', ouro}, {k:'bossMorto', valor}).
// - Repõe na loja do NPC ({t:'shop.buy', kind, id, qty}) o item certo, na quantidade para N horas de hunt.
// - Orçamento: suprimentos essenciais > pedidos da Progressão > reserva. Nunca deixa o gold abaixo da reserva
//   nem passa do teto diário (% do gold do dia). Tudo pelo ActionGate; compra só conta quando o estado confirma.
// - Nada de mercado entre jogadores, diamantes, Boss Token ou ação com 2FA: isso não passa por aqui.
// Puro: sem Electron, testável em Node.
import {
  type AutopilotMode, type DecisionLog, type EconomyConfig, type EconomyPurchaseView, type EconomySupplyView, type EconomyView,
  type ProgressionEconomy, type ProgressionPurchaseRequest, normalizeEconomy,
} from '../../shared/types';
import type { Dict } from '../pokeidle/protocol';
import { ERROR_ATTRIBUTION_MS, type SendResult, jitter } from './gate';
import { pacoteAutoSet } from './game-rules';
import type { SpendLedger, ShopIntent } from './ledger';
import {
  type BallChoice, type CaptureTarget, type ShopEntry, SHOP_MAX_QTY, ballThrowMsg, isPremiumHeal, parseCaptureRules, parseShop, shopBuyMsg, stockOf,
  supplyKey, vipStatus,
} from './shop';
import { nextSpendDayAt } from './ledger';
import {
  type BallTarget, type CombatRates, type TeamHealth, assessTeam, damagePerKill, decideBall, measuredDamagePerKill, decidePotion, decideRevive, readTeamHp,
  stockTarget,
} from './supply-brain';

const HOUR = 3_600_000;
const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };
const fmtGold = (n: number) => Math.round(n).toLocaleString('pt-BR');

/** Janela da medição de consumo e de gold. */
export const METER_WINDOW_MS = 2 * HOUR;
/** Antes disso a taxa medida não vale (pouca amostra). */
export const METER_MIN_MS = 10 * 60_000;
/** Reconexão mais curta que isso, na mesma hunt, mantém a amostra (antes zerava a cada reconexão). */
export const METER_RESUME_MS = 5 * 60_000;
/** Sem nenhum sinal (recibo ou estoque) até aqui, a compra conta como falha; o custo segue reservado no teto. */
export const BUY_CONFIRM_MS = 15_000;
/**
 * Compra com recibo ou entrega parcial: até aqui espera o estoque completo; depois conta como feita. Sem esse prazo,
 * uma compra sem eco completo travava a Economia para sempre.
 */
export const BUY_RECONCILE_MS = 10 * 60_000;
/** Depois de uma falha, espera isso antes de tentar o mesmo item. */
export const BUY_RETRY_MS = 10 * 60_000;
/** Tempo mínimo entre duas reordenações da lista de poções sem compra no meio. */
export const POTION_SWAP_HOLD_MS = 10 * 60_000;
/** Espaço entre duas compras (como uma pessoa clicando). */
export const BUY_GAP_MS: [number, number] = [6_000, 15_000];
/** Primeira compra depois de ficar online (welcome e estado assentarem). */
export const BUY_FIRST_DELAY_MS: [number, number] = [20_000, 40_000];
/** Pedidos da Progressão esperando orçamento. */
export const MAX_PROGRESS_QUEUE = 5;

/**
 * Config efetiva: no Autopilot completo ('full') as compras na loja do NPC nascem ligadas (decisão do Antonio);
 * um liga/desliga explícito da conta vale sempre.
 */
export function resolveEconomy(stored: Partial<EconomyConfig> | undefined, mode: AutopilotMode): EconomyConfig {
  const cfg = normalizeEconomy(stored);
  return { ...cfg, enabled: typeof stored?.enabled === 'boolean' ? stored.enabled : mode === 'full' };
}

// ---------------------------------------------------------------- medição
export class ConsumptionMeter {
  private uses = new Map<string, [number, number][]>();
  private gold: [number, number][] = [];
  private since: number | null = null;
  private lastWipeAt = -Infinity;
  /** Amostra guardada na queda da conexão: hunt e quando caiu. */
  private held: { at: number; hunt: string } | null = null;

  reset(): void { this.uses.clear(); this.gold = []; this.since = null; this.lastWipeAt = -Infinity; this.held = null; }

  /** Começa a contar o tempo observado (conta online e caçando). */
  start(now: number): void {
    if (this.held && now - this.held.at >= METER_RESUME_MS) this.reset();
    if (this.since === null) this.since = now;
  }

  /**
   * Conexão caiu: guarda a amostra para uma volta curta na mesma hunt. Sem hunt conhecida ou sem amostra, zera.
   * Chamar de novo (já guardada) não muda a hora da queda.
   */
  hold(now: number, hunt: string | null): void {
    if (this.held) return;
    if (!hunt || this.since === null) { this.reset(); return; }
    this.held = { at: now, hunt };
  }

  get isHeld(): boolean { return this.held !== null; }

  /**
   * Primeira hunt da conexão nova. Mesma hunt em menos de METER_RESUME_MS: a amostra continua, e o tempo fora
   * não conta como tempo caçando (o início anda para frente). Outra hunt ou volta demorada: zera.
   */
  resume(now: number, hunt: string): void {
    const h = this.held;
    if (!h) return;
    this.held = null;
    if (h.hunt !== hunt || now - h.at >= METER_RESUME_MS) { this.reset(); return; }
    if (this.since !== null) this.since = Math.min(now, this.since + Math.max(0, now - h.at));
  }

  /** Início da amostra de gold/h (ms; null = ainda não começou). Reconexão curta na mesma hunt não zera. */
  get sampleSince(): number | null { return this.since; }

  private push(key: string, qty: number, now: number): void {
    const list = this.uses.get(key) ?? [];
    list.push([now, qty]);
    this.uses.set(key, list);
  }

  /** Mensagem {t:'batalha', ev:[...]}. Mesmas regras do contarNaSessao do cliente. */
  ingestBattle(msg: Dict, now: number): void {
    if (!Array.isArray(msg.ev)) return;
    this.start(now);
    for (const raw of msg.ev as unknown[]) {
      if (!isObj(raw)) continue;
      switch (raw.k) {
        case 'bola': { const id = fin(raw.ballId); if (id !== null && id > 0) this.push(`ball:${id}`, 1, now); break; }
        // Golpe do selvagem no pokémon em campo (app.js aoEvento 'ataque' → campo.golpe({por, dano})).
        case 'ataque': { const d = fin(raw.dano) ?? 0; if (raw.por !== undefined && raw.por !== 'jogador' && d > 0) this.push('dmg', d, now); break; }
        case 'cura':
        case 'revive': { const id = fin(raw.itemId); if (id !== null && id > 0) this.push(`item:${id}`, 1, now); break; }
        case 'morte': {
          if (raw.safari === true) break;
          if (raw.quem !== 'selvagem') {
            // Desmaio do nosso pokémon; o do time inteiro (wipe) também vira nocaute.
            if (raw.quem !== undefined) this.push('faint', 1, now);
            if (raw.wipe === true || raw.todos === true) this.wipe(now);
            break;
          }
          this.push('kill', 1, now);
          const g = (fin(raw.ouro) ?? 0) + (fin(raw.ouroLoot) ?? 0); if (g > 0) this.gold.push([now, g]);
          break;
        }
        case 'bossMorto': { const g = fin(raw.valor) ?? 0; if (g > 0) this.gold.push([now, g]); break; }
        // Time inteiro caiu: a Enfermeira leva ao Centro ({k:'centro', motivo:'morte'}, app.js aoReceberBatalha).
        case 'centro': if (raw.motivo === 'morte') this.wipe(now); break;
        case 'wipe': this.wipe(now); break;
        default: break;
      }
    }
  }

  /** Um nocaute pode chegar em dois eventos (morte com wipe + centro): conta uma vez. */
  private wipe(now: number): void {
    if (now - this.lastWipeAt < 5_000) return;
    this.lastWipeAt = now;
    this.push('wipe', 1, now);
  }

  /** Último registro de `key` (ms) na janela; null = nenhum. */
  lastAt(key: string): number | null {
    const list = this.uses.get(key);
    return list && list.length ? list[list.length - 1][0] : null;
  }

  /** Quantas vezes `key` aconteceu desde `since` (ms). */
  countSince(key: string, since: number): number {
    return (this.uses.get(key) ?? []).reduce((s, [t, q]) => s + (t > since ? q : 0), 0);
  }

  /** Quantas vezes `key` aconteceu nos últimos `ms` (vale antes de fechar a amostra). */
  recent(key: string, now: number, ms = 10 * 60_000): number {
    return (this.uses.get(key) ?? []).reduce((s, [t, q]) => s + (now - t <= ms ? q : 0), 0);
  }

  observedHours(now: number): number | null {
    if (this.since === null) return null;
    const ms = Math.min(now - this.since, METER_WINDOW_MS);
    return ms >= METER_MIN_MS ? ms / HOUR : null;
  }

  private sum(list: [number, number][] | undefined, now: number): number {
    if (!list) return 0;
    while (list.length && now - list[0][0] > METER_WINDOW_MS) list.shift();
    return list.reduce((s, [, q]) => s + q, 0);
  }

  /** Unidades por hora de um suprimento (`ball:1`, `item:12`) ou evento (`kill`, `faint`, `wipe`). null = ainda sem amostra. */
  perHour(key: string, now: number): number | null {
    const h = this.observedHours(now);
    return h === null ? null : this.sum(this.uses.get(key), now) / h;
  }

  /** Soma por hora das chaves com o prefixo (ex.: `ball:` = arremessos de qualquer bola). null = sem amostra. */
  perHourPrefix(prefix: string, now: number): number | null {
    const h = this.observedHours(now);
    if (h === null) return null;
    let n = 0;
    for (const [k, list] of this.uses) if (k.startsWith(prefix)) n += this.sum(list, now);
    return n / h;
  }

  /** Gold ganho por hora em batalha. null = ainda sem amostra. */
  goldPerHour(now: number): number | null {
    const h = this.observedHours(now);
    return h === null ? null : this.sum(this.gold, now) / h;
  }
}

// ---------------------------------------------------------------- planejamento (puro)
export type SupplyRole = 'potion' | 'revive' | 'ball';

export interface SupplyNeed {
  role: SupplyRole;
  entry: ShopEntry;
  /** Estoque do item escolhido. */
  stock: number;
  /** Estoque total da categoria (todas as poções, todos os revives); bola conta só ela. */
  roleStock: number;
  min: number;
  /** Consumo medido da categoria por hora (null = sem amostra). */
  perHour: number | null;
  /** Por que este item (texto curto). */
  pick: string;
  /** Estoque-alvo depois da compra (lote); sem ele, o mínimo ou N horas de consumo. */
  target?: number;
  /** Mais barata por unidade: entra no lugar quando o orçamento não paga a escolhida (melhor que ficar sem). */
  fallback?: ShopEntry | null;
}

export function minutesLeft(stock: number, perHour: number | null): number | null {
  if (perHour === null || perHour <= 0) return null;
  return Math.floor((stock / perHour) * 60);
}

/** A reposição é devida? Abaixo do mínimo, ou acaba dentro de `lowMin` minutos pelo consumo medido. */
export function restockDue(n: SupplyNeed, lowMin: number): string | null {
  if (n.roleStock < n.min) return n.roleStock === 0 ? 'o estoque acabou' : `o estoque estava abaixo do mínimo (${n.roleStock}/${n.min})`;
  const left = minutesLeft(n.roleStock, n.perHour);
  if (left !== null && left <= lowMin) return `o estoque ia acabar em ${Math.max(1, left)} min`;
  return null;
}

/** Quantidade para `hours` de hunt pelo consumo medido (no mínimo até o mínimo configurado). */
export function restockQty(n: SupplyNeed, hours: number): number {
  const byRate = n.perHour !== null ? Math.ceil(n.perHour * hours) : 0;
  const target = n.target ?? Math.max(n.min, byRate);
  return Math.max(0, Math.min(SHOP_MAX_QTY, target - n.roleStock));
}

export interface Budget {
  gold: number; reserve: number; capToday: number; spentToday: number;
  /** Teto da cura e do revive mínimos (fôlego acima do teto do dia). Sem ele, vale o teto do dia. */
  essentialCap?: number;
}

/** Fatia máxima do gold atual que uma única reposição pode gastar. */
export const MAX_ORDER_SHARE = 0.2;
/** Abaixo disso a reposição é curta demais: tenta a alternativa mais barata (se houver). */
export const MIN_USEFUL_ORDER = 5;
/** Bola escolhida para um alvo fica em estoque por este tempo depois do último pedido. */
export const BALL_PIN_MS = 45 * 60_000;
/** O mesmo aviso de compra que não coube sai no máximo uma vez neste intervalo. */
export const SKIP_LOG_MS = 30 * 60_000;

/** "a virada do dia (00:00, em 5 h 12 min)": quando o teto do dia renova. */
export function renewText(now: number): string {
  const min = Math.max(1, Math.ceil((nextSpendDayAt(now) - now) / 60_000));
  const h = Math.floor(min / 60);
  return `a virada do dia (00:00 de Brasília, em ${h ? `${h} h ` : ''}${min % 60} min)`;
}

const ECONOMY_OFF_TEXT = 'Compras na loja do NPC desligadas nesta conta.';

/** Teto do dia: % do gold que a conta tinha hoje (gold atual + o que já gastou). */
export function dailyCap(gold: number, spentToday: number, pct: number): number {
  return Math.max(0, Math.floor((Math.max(0, gold) + Math.max(0, spentToday)) * Math.max(0, pct) / 100));
}

/** Gold que ainda pode sair agora: acima da reserva e dentro do teto do dia. */
export function budgetLeft(b: Budget): number {
  return Math.max(0, Math.min(b.gold - b.reserve, b.capToday - b.spentToday));
}

/**
 * Fôlego da cura e do revive: com o teto do dia batido, poção e revive para não ficar sem (até o mínimo e meia hora
 * de consumo, nunca estoque de horas) podem ir até mais esta fatia do gold do dia. Medido ao vivo (11/12): a conta
 * com ~300 mil parados ficou presa no teto de 40%, comprando 6 Small Potion por minuto e com o Revive zerado.
 */
export const ESSENTIAL_EXTRA_PCT = 30;

/** Teto da cura e do revive mínimos: teto do dia + o fôlego (teto 0 = gasto desligado, fica 0). */
export function essentialCap(gold: number, spentToday: number, pct: number): number {
  return pct > 0 ? dailyCap(gold, spentToday, Math.min(100, pct + ESSENTIAL_EXTRA_PCT)) : 0;
}

/** Gold que a cura e o revive mínimos ainda podem gastar (reserva e teto de essenciais). */
export function essentialLeft(b: Budget): number {
  return Math.max(0, Math.min(b.gold - b.reserve, (b.essentialCap ?? b.capToday) - b.spentToday));
}

export interface Purchase {
  goalId?: string;
  entry: ShopEntry;
  qty: number;
  cost: number;
  why: string;
  tier: 'essential' | 'progress';
  /** Quem pediu (Progressão) e a justificativa. */
  by?: string;
}

/** Estoque no fim: abaixo da metade do mínimo ou acabando em até 10 min. Só aí vale comprar pingado. */
export function restockCritical(n: SupplyNeed): boolean {
  const left = minutesLeft(n.roleStock, n.perHour);
  return n.roleStock < Math.ceil(n.min / 2) || (left !== null && left <= 10);
}

/** Lote que vale a mensagem: 15 min de consumo medido (mínimo 5), nunca mais que o pedido. */
export function usefulLot(n: SupplyNeed, want: number): number {
  return Math.min(want, Math.max(MIN_USEFUL_ORDER, Math.ceil((n.perHour ?? 0) / 4)));
}

/**
 * Ordem dentro do orçamento: revive abaixo do mínimo primeiro (sem ele um desmaio vira nocaute), depois poção,
 * depois o resto do revive e por último as bolas; dentro do grupo, o que acaba antes.
 */
const restockRank = (n: SupplyNeed): number => (n.role === 'revive' && n.roleStock < n.min ? 0 : n.role === 'ball' ? 2 : 1);

export interface SkippedSupply { name: string; why: string; /** Barrado pelo teto do dia (não pela reserva nem pela espera de lote). */ cap?: boolean }

/**
 * Compras essenciais devidas, por prioridade (restockRank), já cabendo no orçamento.
 * Se o gold não dá para N horas, compra o que couber. Com o teto do dia batido, poção e revive ainda repõem o
 * mínimo (e meia hora de consumo) dentro do fôlego (essentialCap); bola espera o teto renovar.
 */
export function planEssentials(needs: SupplyNeed[], budget: Budget, cfg: { hours: number; lowMinutes: number }): { orders: Purchase[]; skipped: SkippedSupply[] } {
  const urgency = (n: SupplyNeed) => minutesLeft(n.roleStock, n.perHour) ?? (n.roleStock < n.min ? -1 : Infinity);
  const due = needs
    .map((n) => ({ n, why: restockDue(n, cfg.lowMinutes) }))
    .filter((x): x is { n: SupplyNeed; why: string } => x.why !== null)
    .sort((a, b) => restockRank(a.n) - restockRank(b.n) || urgency(a.n) - urgency(b.n));
  const orders: Purchase[] = [];
  const skipped: SkippedSupply[] = [];
  let left = budgetLeft(budget);
  let extra = essentialLeft(budget);
  // Uma reposição sozinha nunca leva mais que esta fatia do gold atual: o resto vem nas próximas rodadas.
  const perOrderCap = Math.max(0, budget.gold * MAX_ORDER_SHARE);
  const pick = (n: SupplyNeed, want: number, money: number, why: string) => {
    // Revive até o mínimo não passa pela fatia de 20% por pedido: é pouco gold e sem ele um desmaio vira nocaute.
    const share = n.role === 'revive' && n.roleStock < n.min ? Infinity : perOrderCap;
    const fit = (w: number, price: number) => (price > 0 ? Math.min(w, Math.floor(money / price), Math.max(1, Math.floor(share / price))) : w);
    let entry = n.entry;
    let qty = fit(want, entry.price);
    let reason = why;
    // Orçamento curto para a escolhida: a mais barata cobre mais usos (melhor que ficar sem).
    const fb = n.fallback;
    if (fb && fb.price > 0 && fb.price < entry.price && qty < usefulLot(n, want)) {
      const fbQty = fit(Math.ceil((want * entry.price) / fb.price), fb.price);
      if (fbQty > qty) {
        reason = `${why}; o orçamento não paga ${want} ${entry.name}, então ${fb.name} (mais barata) para não ficar sem`;
        entry = fb;
        qty = fbQty;
      }
    }
    return { entry, qty, reason };
  };
  for (const { n, why } of due) {
    const want = restockQty(n, cfg.hours);
    if (want < 1) continue;
    let r = pick(n, want, left, why);
    let lot = usefulLot(n, want);
    // Teto do dia batido: poção e revive repõem só o mínimo (e meia hora de consumo) com o fôlego.
    if (n.role !== 'ball' && r.qty < usefulLot(n, want) && extra > left) {
      const keep = Math.min(want, Math.max(n.min - n.roleStock, Math.ceil(((n.perHour ?? 0) * cfg.lowMinutes) / 60) - n.roleStock, 1));
      const r2 = pick(n, keep, extra, why);
      if (r2.qty > r.qty) lot = usefulLot(n, keep);
      if (r2.qty > r.qty) r = { ...r2, reason: `${r2.reason}; teto do dia (${fmtGold(budget.capToday)}) batido, cura e revive mínimos seguem até ${fmtGold(budget.essentialCap ?? budget.capToday)}` };
    }
    if (r.qty < 1) {
      const reserve = budget.gold - budget.reserve < r.entry.price;
      skipped.push({ name: r.entry.name, why: reserve ? `gold abaixo da reserva de ${fmtGold(budget.reserve)}` : `teto do dia (${fmtGold(budget.capToday)}) atingido`, cap: !reserve });
      continue;
    }
    // Pingado só com o estoque no fim; revive abaixo do mínimo nunca espera lote (o mínimo é garantido).
    const mustBuy = restockCritical(n) || (n.role === 'revive' && n.roleStock < n.min);
    if (r.qty < lot && !mustBuy) {
      skipped.push({ name: r.entry.name, why: `o orçamento só paga ${r.qty} agora; espero juntar para um lote (estoque ${n.roleStock}/${n.min})` });
      continue;
    }
    const cost = r.qty * r.entry.price;
    left = Math.max(0, left - cost);
    extra = Math.max(0, extra - cost);
    orders.push({ entry: r.entry, qty: r.qty, cost, why: r.reason, tier: 'essential' });
  }
  return { orders, skipped };
}

/** Gold reservado para manter os essenciais por `hours` (o que falta comprar pelo consumo medido). */
export function essentialsReserve(needs: SupplyNeed[], hours: number): number {
  return needs.reduce((s, n) => s + restockQty(n, hours) * n.entry.price, 0);
}

/** Gold livre para a Progressão: orçamento do dia menos o que os essenciais vão precisar nas próximas horas. */
export function freeGoldForProgress(needs: SupplyNeed[], budget: Budget, hours: number): number {
  return Math.max(0, budgetLeft(budget) - essentialsReserve(needs, hours));
}

export const purchaseText = (p: { entry: ShopEntry; qty: number; cost: number; why: string; by?: string }, done: boolean): string =>
  `${done ? 'comprei' : 'comprando'} ${p.qty.toLocaleString('pt-BR')} ${p.entry.name} por ${fmtGold(p.cost)} gold: ${p.why}${p.by ? ` (pedido da ${p.by})` : ''}`;

// ---------------------------------------------------------------- gerente por conta
export interface EconomyDeps {
  goalSaving?(): boolean;
  goalPurchase?(freeGold: number): Purchase | undefined;
  goalState?(id: string, state: 'active' | 'pending' | 'done' | 'review'): void;
  now(): number;
  estado(): Dict;
  catalogs(): { catalogoBolas?: unknown; itensNossos?: unknown; captura?: unknown };
  config(): EconomyConfig;
  send(msg: Dict): SendResult;
  blockReason(): string | null;
  noteSuccess(): void;
  ledger: SpendLedger;
  log(kind: DecisionLog['kind'], message: string): void;
  random?(): number;
  /** Degrau de captura da espécie (tetoCaptura do catálogo público); null = desconhecido (vale o pior caso, 100). */
  captureCap?(pokeId: number): number | null;
}

/** Captura de um alvo: auto-ball do jogo (VIP) ou arremesso manual no corpo caído (sem VIP). */
export type CaptureSetup =
  | { mode: 'auto-ball'; ball: BallChoice; msg: Dict }
  | { mode: 'throw'; ball: BallChoice; msg: (slot: number) => Dict }
  | { mode: 'none'; reason: string };

export class EconomyManager {
  readonly meter = new ConsumptionMeter();
  private paidPrice = new Map<string, number>();
  private potionFixAfter = 0;
  /** Depois de reordenar a lista de poções, a escolha só troca de novo após POTION_SWAP_HOLD_MS (salvo estoque zerado). */
  private potionSwapAfter = 0;
  private pending: ShopIntent | null;
  private nextAt = 0;
  private retryAt = new Map<string, number>();
  private queue: Purchase[] = [];
  private purchases: EconomyPurchaseView[] = [];
  /** Bolas escolhidas para um alvo: ficam em estoque até `until` (renovado a cada pedido), com o lote do alvo. */
  private pinnedBalls = new Map<number, { until: number; lot: number; why: string }>();
  /** Último aviso de "não comprei" por item (o conjunto de itens pulados oscila entre rodadas). */
  private skipLogged = new Map<string, number>();
  private statusText = '';
  /** Itens que o teto do dia segurou na última conferência. */
  private capHeld: string[] = [];
  /** auto.set pendente para pôr o item comprado na lista do jogo (potionIds/reviveIds). */
  private listFix: { field: 'potionIds' | 'reviveIds'; id: number; front: boolean } | null = null;

  constructor(private deps: EconomyDeps) {
    this.pending = deps.ledger.shopIntent() ?? null;
    if (this.pending) {
      const { sentAt, p } = this.pending;
      this.pushPurchase({ at: sentAt, text: purchaseText(p, false), state: 'pending', cost: p.cost });
    }
  }

  private rnd(): number { return this.deps.random?.() ?? Math.random(); }

  /**
   * Conexão nova: preserva a reserva até reconciliar. A medição recomeça, salvo se a anterior foi guardada por `suspend`
   * (aí decide em `onHuntChanged`, ao saber a hunt da conexão nova).
   */
  reset(): void {
    this.listFix = null;
    this.nextAt = 0;
    if (!this.meter.isHeld) this.meter.reset();
  }

  /** Conexão caindo: guarda a amostra de gold/consumo com a hunt atual. */
  suspend(hunt: string | null): void { this.meter.hold(this.deps.now(), hunt); }

  /** Hunt da conexão (a primeira depois de reconectar decide se a amostra guardada continua). */
  onHuntChanged(slug: string): void { this.meter.resume(this.deps.now(), slug); }

  onBattle(msg: Dict): void {
    this.meter.ingestBattle(msg, this.deps.now());
    if (!this.pending || !Array.isArray(msg.ev)) return;
    const pd = this.pending;
    const { entry, qty } = pd.p;
    let { consumed, receipt } = pd;
    for (const ev of msg.ev) {
      if (!isObj(ev)) continue;
      if (entry.kind === 'ball' ? ev.k === 'bola' && fin(ev.ballId) === entry.id
        : (ev.k === 'cura' || ev.k === 'revive') && fin(ev.itemId) === entry.id) consumed++;
      if (ev.k !== 'compra' || fin(ev.qtd) !== qty || (ev.kind != null && ev.kind !== entry.kind)) continue;
      const id = ev.id ?? ev.itemId ?? ev.ballId;
      if (id != null && fin(id) !== entry.id) continue;
      const cost = fin(ev.gasto);
      if (cost !== null && cost > 0) receipt = cost;
    }
    if (consumed !== pd.consumed || receipt !== pd.receipt) {
      this.pending = { ...pd, consumed, receipt };
      this.deps.ledger.updateShop(this.pending);
    }
  }

  // ------------------------------------------------------------ leitura
  shop(): ShopEntry[] {
    return parseShop(this.deps.catalogs()).map(e => ({ ...e, price: this.paidPrice.get(supplyKey(e)) ?? e.price }));
  }

  gold(): number | null { return fin(this.deps.estado().gold); }

  private budget(): Budget | null {
    const gold = this.gold();
    if (gold === null) return null;
    const cfg = this.deps.config();
    const now = this.deps.now();
    const spent = this.deps.ledger.used('economyGold', now);
    return {
      gold, reserve: cfg.minReserve, capToday: dailyCap(gold, spent, cfg.dailyCapPct), spentToday: spent,
      essentialCap: essentialCap(gold, spent, cfg.dailyCapPct),
    };
  }

  /** Taxas medidas em batalha: abates, desmaios, nocautes (últimos 30 min), uso de poção e revive, gold. */
  rates(): CombatRates {
    const now = this.deps.now();
    const shop = this.shop();
    const potionUses: Record<number, number> = {};
    let revives: number | null = null;
    for (const e of shop) {
      if (e.kind !== 'item') continue;
      const r = this.meter.perHour(supplyKey(e), now);
      if (r === null) continue;
      if (e.category === 'heal' && r > 0) potionUses[e.id] = r;
      if (e.category === 'revive') revives = (revives ?? 0) + r;
    }
    const h = this.meter.observedHours(now);
    const recent30 = this.meter.recent('wipe', now, 30 * 60_000);
    const lastWipe = this.meter.lastAt('wipe');
    return {
      killsPerHour: this.meter.perHour('kill', now),
      faintsPerHour: this.meter.perHour('faint', now),
      wipesPerHour: h === null ? null : recent30 / Math.min(0.5, h),
      recentWipes: this.meter.recent('wipe', now),
      potionUses,
      revivesPerHour: revives,
      goldPerHour: this.meter.goldPerHour(now),
      damagePerHour: this.meter.perHour('dmg', now),
      minutesSinceWipe: lastWipe === null ? null : (now - lastWipe) / 60_000,
      killsSinceWipe: lastWipe === null ? 0 : this.meter.countSince('kill', lastWipe),
    };
  }

  /** O time aguenta a hunt? (nocautes medidos). Também sinaliza ao Autopilot preferir hunt mais fácil. */
  teamHealth(): TeamHealth { return assessTeam(this.rates()); }

  /** Arremessos de bola por hora (qualquer bola), medidos nos eventos {k:'bola'}. */
  throwsPerHour(): number | null { return this.meter.perHourPrefix('ball:', this.deps.now()); }

  /** Bolas que a conta está usando: as do auto-ball do jogo (se ligado) e as que a Progressão escolheu. */
  private ballsInUse(now: number): { id: number; lot: number; why: string }[] {
    const a = isObj(this.deps.estado().automation) ? this.deps.estado().automation as Dict : {};
    const out = new Map<number, { id: number; lot: number; why: string }>();
    for (const [id, pin] of this.pinnedBalls) {
      if (pin.until <= now) this.pinnedBalls.delete(id);
      else out.set(id, { id, lot: pin.lot, why: pin.why });
    }
    // Lançar até Capturar que nós armamos já está nos pins; o resto é escolha do jogador no jogo.
    const auto = a.autoBallAteCapturar === true || a.autoBallSemParar === true || a.autoBall === true;
    const why = a.autoBallSemParar === true ? 'bola do Lançar sem Parar do jogo (arremessa em todo corpo)' : 'bola do auto-ball do jogo';
    if (auto && Array.isArray(a.ballIds)) for (const v of a.ballIds) { const n = fin(v); if (n !== null && !out.has(n)) out.set(n, { id: n, lot: 0, why }); }
    return [...out.values()];
  }

  /** O que precisa ter na mochila e o item escolhido para repor cada coisa (com o porquê). */
  needs(): SupplyNeed[] {
    const now = this.deps.now();
    const cfg = this.deps.config();
    const estado = this.deps.estado();
    const shop = this.shop();
    const out: SupplyNeed[] = [];
    const roleStock = (chosen: ShopEntry) => shop.filter((e) => e.category === chosen.category
      && (chosen.category !== 'heal' || isPremiumHeal(e) === isPremiumHeal(chosen))).reduce((s, e) => s + stockOf(estado, e), 0);
    const roleRate = (cat: 'heal' | 'revive') => {
      let total: number | null = null;
      for (const e of shop.filter((x) => x.category === cat)) {
        const r = this.meter.perHour(supplyKey(e), now);
        if (r !== null) total = (total ?? 0) + r;
      }
      return total;
    };
    const rates = this.rates();
    const health = assessTeam(rates);
    const team = readTeamHp(estado);
    const measured = measuredDamagePerKill(rates);
    const b = this.budget();
    // A Golden só entra se um lote (2× o mínimo) couber no que o teto do dia ainda deixa gastar.
    const potion = decidePotion(shop, team, {
      dmgPerKill: measured ?? damagePerKill(shop, team, rates), dmgMeasured: measured !== null, health,
      premiumBudget: b ? budgetLeft(b) : 0, premiumLot: Math.max(1, cfg.minPotions * 2),
    });
    if (potion) {
      const perHour = roleRate('heal');
      out.push({
        role: 'potion', entry: potion.entry, stock: stockOf(estado, potion.entry), roleStock: roleStock(potion.entry), min: cfg.minPotions, perHour, pick: potion.reason,
        target: stockTarget({ role: 'potion', min: cfg.minPotions, perHour, hours: cfg.hours, health: health.level }), fallback: potion.fallback,
      });
    }
    const revive = decideRevive(shop, { health, revivesPerHour: rates.revivesPerHour });
    if (revive) {
      const perHour = roleRate('revive');
      out.push({
        role: 'revive', entry: revive.entry, stock: stockOf(estado, revive.entry), roleStock: roleStock(revive.entry), min: cfg.minRevives, perHour, pick: revive.reason,
        target: stockTarget({ role: 'revive', min: cfg.minRevives, perHour, hours: cfg.hours, health: health.level }),
      });
    }
    if (cfg.buyBalls) {
      const inUse = this.ballsInUse(now);
      for (const b of inUse) {
        const e = shop.find((x) => x.category === 'ball' && x.id === b.id);
        if (!e || !e.buyable) continue;
        const stock = stockOf(estado, e);
        const perHour = this.meter.perHour(supplyKey(e), now);
        out.push({
          role: 'ball', entry: e, stock, roleStock: stock, min: cfg.minBalls, perHour, pick: b.why,
          target: stockTarget({ role: 'ball', min: cfg.minBalls, perHour, hours: cfg.hours, health: health.level, lot: b.lot }),
        });
      }
      // Sem alvo de captura nem auto-ball: só um estoque mínimo da bola mais barata, para a próxima captura começar já.
      if (!inUse.length && cfg.minBalls > 0) {
        const cheap = decideBall(shop, estado, { value: 'low', inHunt: true });
        const e = cheap ? shop.find((x) => x.category === 'ball' && x.id === cheap.ballId && x.buyable) : undefined;
        if (e) {
          const stock = stockOf(estado, e);
          out.push({
            role: 'ball', entry: e, stock, roleStock: stock, min: cfg.minBalls, perHour: null, pick: `sem alvo de captura: só um estoque mínimo da bola mais barata (${e.name})`,
            target: cfg.minBalls * 2,
          });
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------ API para a Progressão
  /** Gold livre para progressão agora (já descontados reserva, teto do dia e os essenciais das próximas horas). */
  goalBudget(): { available: number; spendable: number } | null {
    const b = this.budget();
    if (!b) return null;
    const essentials = essentialsReserve(this.needs(), this.deps.config().hours);
    return {
      available: b.gold - b.reserve - essentials,
      spendable: Math.max(0, budgetLeft(b) - essentials),
    };
  }

  freeGold(): number {
    const b = this.budget();
    if (!b) return 0;
    return freeGoldForProgress(this.needs(), b, this.deps.config().hours);
  }

  /**
   * Pedido de compra na loja do NPC com justificativa. Entra na fila e sai depois dos essenciais,
   * se couber no gold livre. Devolve se foi aceito na fila e por quê.
   */
  requestPurchase(req: { kind: 'ball' | 'item'; id: number; qty: number; reason: string; by?: string }): { ok: boolean; message: string } {
    const cfg = this.deps.config();
    if (!cfg.enabled) return { ok: false, message: 'Economia desligada nesta conta.' };
    if (!cfg.progressBuys) return { ok: false, message: 'Compras pedidas pela Progressão estão desligadas.' };
    const entry = this.shop().find((e) => e.kind === req.kind && e.id === req.id);
    if (!entry || !entry.buyable) return { ok: false, message: 'Item fora da loja do NPC (ou não se compra com gold).' };
    const qty = Math.max(1, Math.min(SHOP_MAX_QTY, Math.floor(req.qty)));
    const cost = qty * entry.price;
    const free = this.freeGold();
    if (cost > free) return { ok: false, message: `${qty} ${entry.name} custam ${fmtGold(cost)} gold; livre para progressão: ${fmtGold(free)}.` };
    if (this.queue.length >= MAX_PROGRESS_QUEUE) return { ok: false, message: 'Fila de pedidos cheia.' };
    if (this.queue.some((q) => q.entry.kind === entry.kind && q.entry.id === entry.id)) return { ok: false, message: `${entry.name} já está na fila.` };
    this.queue.push({ entry, qty, cost, why: req.reason, tier: 'progress', by: req.by ?? 'Progressão' });
    return { ok: true, message: `Na fila: ${qty} ${entry.name} por ${fmtGold(cost)} gold.` };
  }

  /**
   * Bola para um alvo pelo custo por captura esperada (supply-brain decideBall), com os corpos por hora medidos.
   * `use` = passa a manter essa bola em estoque por 45 min, com lote para ~90% de chance de capturar.
   */
  ballFor(target: BallTarget, opts: { use?: boolean } = {}): BallChoice | null {
    const now = this.deps.now();
    const c = decideBall(this.shop(), this.deps.estado(), { corpsesPerHour: this.meter.perHour('kill', now), ...target }, parseCaptureRules(this.deps.catalogs().captura));
    if (c && opts.use) {
      const corpses = target.windowMinutes && c.windowChance !== null ? Math.ceil(((this.meter.perHour('kill', now) ?? 0) * target.windowMinutes) / 60) : Infinity;
      this.pinnedBalls.set(c.ballId, { until: now + BALL_PIN_MS, lot: Math.min(c.throws90, corpses), why: c.reason });
    }
    return c;
  }

  /** Para de manter estoque de uma bola escolhida antes. */
  releaseBall(ballId: number): void { this.pinnedBalls.delete(ballId); }

  vip(): { vip: boolean; until: number | null } { return vipStatus(this.deps.estado(), this.deps.now()); }

  /**
   * Como capturar o alvo. VIP: auto.set com autoBallAteCapturar e a bola escolhida (reenvia o resto como está,
   * igual ao pacoteAutoSet do cliente). Sem VIP (VIP expirou): {t:'ball.throw', ballId, slot} no corpo caído.
   * Não envia nada: quem captura é a Progressão.
   */
  captureSetup(target: CaptureTarget): CaptureSetup {
    const ball = this.ballFor(target, { use: true });
    if (!ball) return { mode: 'none', reason: 'Nenhuma bola na mochila nem à venda.' };
    const estado = this.deps.estado();
    if (this.vip().vip) {
      return { mode: 'auto-ball', ball, msg: pacoteAutoSet(estado.automation, { autoBallAteCapturar: true, autoBallSemParar: false, ballIds: [ball.ballId] }) };
    }
    return { mode: 'throw', ball, msg: (slot: number) => ballThrowMsg(ball.ballId, slot) };
  }

  /** Implementação da interface que a Progressão usa (shared/types ProgressionEconomy). */
  forProgression(): ProgressionEconomy {
    const said = new Map<string, number>();
    const once = (key: string, msg: string) => {
      const now = this.deps.now();
      if ((said.get(key) ?? 0) > now) return;
      said.set(key, now + 60 * 60_000);
      this.deps.log('info', msg);
    };
    return {
      // corpsesPerHour (opcional, fora do contrato de shared/types): corpos da espécie na hunt do alvo, que a
      // Progressão estima pela fatia da espécie; sem ele vale a medição de abates da hunt atual.
      ballFor: (target: Parameters<ProgressionEconomy['ballFor']>[0] & { corpsesPerHour?: number | null }) => this.ballFor({
        ...(target.corpsesPerHour != null && { corpsesPerHour: target.corpsesPerHour }),
        name: target.name, inHunt: true, value: target.value ?? 'high', windowMinutes: target.minutes,
        tetoCaptura: this.deps.captureCap?.(target.pokeId) ?? null,
      }, { use: true })?.ballId ?? null,
      request: (req: ProgressionPurchaseRequest) => {
        if (req.kind === 'balls') {
          const ballId = req.ballId ?? this.ballFor({ value: 'low' })?.ballId;
          if (ballId === undefined) { once('balls', 'economia: pedido de bolas sem bola à venda'); return; }
          const pin = this.pinnedBalls.get(ballId);
          this.pinnedBalls.set(ballId, { until: this.deps.now() + BALL_PIN_MS, lot: pin?.lot ?? 0, why: pin?.why ?? req.reason });
          const r = this.requestPurchase({ kind: 'ball', id: ballId, qty: req.qty ?? this.deps.config().minBalls, reason: req.reason, by: 'Progressão' });
          once(`balls:${ballId}:${r.ok}`, `economia: pedido da Progressão (${req.reason}): ${r.message}`);
          return;
        }
        // Bike sai da Garagem (fabricar/craftar com fragmentos) e boost custa diamante (loja.comprar): fora do gold.
        once(req.kind, req.kind === 'bike'
          ? `economia: bike não se compra com gold (é fabricada na Garagem com fragmentos); pedido "${req.reason}" fica com você`
          : `economia: boost custa diamante (loja.comprar) e gasto de diamante é desligado; pedido "${req.reason}" fica com você`);
      },
    };
  }

  // ------------------------------------------------------------ ciclo
  /** Chamar ~1×/s com a conta online em Modo Leve. */
  tick(): void {
    const now = this.deps.now();
    const cfg = this.deps.config();
    if (this.pending) this.checkPending(now);
    if (!cfg.enabled) { this.statusText = ECONOMY_OFF_TEXT; return; }
    // Religou: o aviso de "desligadas" não pode ficar parado até a próxima conferência.
    if (this.statusText === ECONOMY_OFF_TEXT) this.statusText = 'Compras ligadas. Conferindo o estoque…';
    this.meter.start(now);
    if (this.pending) { this.statusText = now - this.pending.sentAt > BUY_CONFIRM_MS ? `Compra incerta, custo reservado e compras suspensas até conciliar: ${purchaseText(this.pending.p, false)}.` : `Aguardando o jogo confirmar: ${purchaseText(this.pending.p, false)}.`; return; }
    if (!this.nextAt) { this.nextAt = now + jitter(BUY_FIRST_DELAY_MS[0], BUY_FIRST_DELAY_MS[1], () => this.rnd()); return; }
    if (now < this.nextAt) return;
    const block = this.deps.blockReason();
    if (block) { this.statusText = `${block}.`; return; }
    if (this.listFix && this.sendListFix(now)) return;

    const b = this.budget();
    if (!b) { this.statusText = 'Gold da conta ainda desconhecido.'; return; }
    if (!this.shop().length) { this.statusText = 'Catálogo da loja ainda não chegou (welcome).'; return; }
    const needs = this.needs();
    const { orders, skipped } = planEssentials(needs, b, cfg);
    const ready = orders.filter((o) => (this.retryAt.get(supplyKey(o.entry)) ?? 0) <= now);
    let next: Purchase | undefined = ready[0];
    if (!next && cfg.progressBuys) next = this.deps.goalPurchase?.(freeGoldForProgress(needs, b, cfg.hours));
    if (!next && this.queue.length && !this.deps.goalSaving?.()) {
      const free = freeGoldForProgress(needs, b, cfg.hours);
      const q = this.queue[0];
      if (q.cost <= free) next = this.queue.shift();
      else if (q.cost > budgetLeft(b)) {
        this.queue.shift();
        this.deps.log('info', `economia: pedido da ${q.by} cancelado (${q.qty} ${q.entry.name} por ${fmtGold(q.cost)} gold não cabe mais no orçamento)`);
      }
    }
    // Teto do dia: um aviso por item por dia (persistido no ledger; zera na virada). O resto: por item e motivo a cada
    // 30 min (a chave ignora os números, que mudam a cada gold que entra).
    this.capHeld = [...new Set(skipped.filter((s) => s.cap).map((s) => s.name))];
    const capNew = this.capHeld.filter((name) => this.deps.ledger.firstToday(`cap:${name}`, now));
    if (capNew.length) {
      this.deps.log('warn', `economia: teto do dia (${fmtGold(b.capToday)}) atingido; não compro ${capNew.join(', ')} até ${renewText(now)}`);
    }
    const fresh = skipped.filter((s) => {
      if (s.cap) return false;
      const key = `${s.name}:${s.why.replace(/[\d.,]+/g, '#')}`;
      if (now - (this.skipLogged.get(key) ?? -Infinity) < SKIP_LOG_MS) return false;
      this.skipLogged.set(key, now);
      return true;
    });
    if (fresh.length) this.deps.log('warn', `economia: não comprei ${fresh.map((s) => `${s.name} (${s.why})`).join(', ')}`);
    if (!next) {
      const chosen = needs.find(n => n.role === 'potion' && n.stock > 0);
      // Sem compra nova, só reordena a lista se a poção da frente acabou ou depois de um tempo: a escolha oscila
      // com o dano medido e, ao vivo, a lista ficou alternando 200 ↔ 201 a cada 30 s.
      if (chosen && now >= this.potionFixAfter && (now >= this.potionSwapAfter || this.frontPotionEmpty())) {
        this.queueListFix(chosen.entry);
        if (this.listFix && this.sendListFix(now)) return;
      }
      const other = skipped.filter((s) => !s.cap);
      const parts = [
        ...(this.capHeld.length ? [`teto do dia atingido (${fmtGold(b.spentToday)} de ${fmtGold(b.capToday)}): ${this.capHeld.join(', ')} esperam até ${renewText(now)}`] : []),
        ...other.map((s) => `${s.name}, ${s.why}`),
      ];
      this.statusText = parts.length ? `Sem gold para repor: ${parts.join('; ')}.` : 'Estoque em dia.';
      return;
    }
    this.buy(next, now);
  }

  private buy(p: Purchase, now: number): void {
    const estado = this.deps.estado();
    const goldBefore = this.gold();
    if (goldBefore === null || this.deps.ledger.shopIntent()) return;
    if (p.goalId) this.deps.goalState?.(p.goalId, 'pending');
    try {
      this.pending = this.deps.ledger.reserveShop({ p, sentAt: now, stockBefore: stockOf(estado, p.entry), goldBefore, consumed: 0 });
    } catch {
      if (p.goalId) this.deps.goalState?.(p.goalId, 'review');
      this.statusText = 'Falha ao gravar a compra. Pedido não enviado.';
      this.deps.log('warn', this.statusText);
      this.nextAt = now + BUY_RETRY_MS;
      return;
    }
    const r = this.deps.send(shopBuyMsg(p.entry, p.qty));
    if (!r.ok) {
      // Nada saiu (o gate barrou): solta a reserva sem contar como falha do jogo, como antes.
      this.pending = null;
      if (p.goalId) this.deps.goalState?.(p.goalId, 'active');
      this.deps.ledger.settleShop(0, now);
      this.statusText = `${r.reason}.`;
      return;
    }
    this.nextAt = now + jitter(BUY_GAP_MS[0], BUY_GAP_MS[1], () => this.rnd());
    this.pushPurchase({ at: now, text: purchaseText(p, false), state: 'pending', cost: p.cost });
  }

  /**
   * Entrega completa no estoque (somando o consumo visto desde a ordem) confirma. O ouro não entra na conta: ele
   * muda a cada abate e travava a confirmação. Recibo ou entrega parcial seguram a compra como incerta até
   * BUY_RECONCILE_MS. Sem sinal nenhum depois de BUY_CONFIRM_MS, conta como falha, mas o custo segue no teto do dia:
   * uma resposta tardia não escapa do teto.
   */
  private checkPending(now: number): void {
    const pd = this.pending!;
    if (this.gold() === null) return; // estado ainda não chegou (boot ou reconexão)
    const delivered = stockOf(this.deps.estado(), pd.p.entry) + pd.consumed - pd.stockBefore;
    if (delivered >= pd.p.qty) { this.finish(true, ''); return; }
    const evidence = pd.receipt !== undefined || delivered > 0;
    if (pd.p.goalId) {
      const timeout = evidence ? BUY_RECONCILE_MS : BUY_CONFIRM_MS;
      if (now - pd.sentAt > timeout) this.finish(false, 'entrega da meta sem confirmação', true);
      return;
    }
    if (evidence) { if (now - pd.sentAt >= BUY_RECONCILE_MS) this.finish(true, ''); return; }
    if (now - pd.sentAt > BUY_CONFIRM_MS) this.finish(false, 'o jogo não confirmou a compra; o custo segue reservado no teto do dia', true);
  }

  /** `keepReserve`: falha sem prova (nem recusa nem entrega): o custo reservado continua contando no teto. */
  private finish(ok: boolean, why: string, keepReserve = false): void {
    const pd = this.pending;
    if (!pd) return;
    this.pending = null;
    const now = this.deps.now();
    const cost = pd.receipt ?? pd.p.cost;
    if (pd.p.goalId) this.deps.goalState?.(pd.p.goalId, ok ? 'done' : 'review');
    this.deps.ledger.settleShop(ok ? cost : keepReserve ? pd.p.cost : 0, now);
    const last = this.purchases[0];
    if (ok) {
      this.deps.noteSuccess();
      pd.p = { ...pd.p, cost };
      this.paidPrice.set(supplyKey(pd.p.entry), cost / pd.p.qty);
      this.retryAt.delete(supplyKey(pd.p.entry));
      const text = purchaseText(pd.p, true);
      if (last && last.state === 'pending') Object.assign(last, { state: 'ok', text, cost: pd.p.cost, at: now });
      this.deps.log('restock', text);
      // Poção comprada no lugar da escolhida (alternativa barata) só entra na lista: a escolhida com estoque segue na
      // frente. Antes as duas trocavam de lugar a cada minuto (um auto.set por minuto).
      const chosen = pd.p.entry.category === 'heal' ? this.needs().find((n) => n.role === 'potion') : undefined;
      if (!pd.p.goalId) this.queueListFix(pd.p.entry, !chosen || chosen.entry.id === pd.p.entry.id || chosen.stock < 1);
    } else {
      this.retryAt.set(supplyKey(pd.p.entry), now + BUY_RETRY_MS);
      if (last && last.state === 'pending') Object.assign(last, { state: 'failed', text: `${last.text} — não deu: ${why}` });
      this.deps.log('warn', `economia: não comprei ${pd.p.qty} ${pd.p.entry.name}: ${why}${pd.p.goalId ? ' (meta exige revisão)' : ` (tento de novo em ${BUY_RETRY_MS / 60_000} min)`}`);
    }
  }

  /** Recusa {t:'erro'} logo depois do shop.buy: a compra não saiu. */
  onError(err: { chave: string; msg: string }): boolean {
    const pd = this.pending;
    if (!pd || pd.receipt !== undefined || !err.chave.startsWith('shop.') || this.deps.now() - pd.sentAt > ERROR_ATTRIBUTION_MS) return false;
    this.finish(false, err.msg || err.chave || 'o jogo recusou');
    return true;
  }

  /** A primeira poção da lista do jogo está sem estoque (ou a lista está vazia). */
  private frontPotionEmpty(): boolean {
    const a = this.deps.estado().automation;
    const ids = isObj(a) && Array.isArray(a.potionIds) ? (a.potionIds as unknown[]).map(Number) : [];
    const front = ids.length ? this.shop().find((e) => e.id === ids[0]) : undefined;
    return !front || stockOf(this.deps.estado(), front) <= 0;
  }

  /** Poção/revive comprado fora da lista escolhida no jogo (potionIds/reviveIds): o auto do jogo não usaria. */
  private queueListFix(e: ShopEntry, front = true): void {
    if (!this.deps.config().enabled || e.category === 'ball') return;
    const field = e.category === 'heal' ? 'potionIds' : 'reviveIds';
    const a = this.deps.estado().automation;
    const ids = isObj(a) && Array.isArray(a[field]) ? (a[field] as unknown[]).map(Number) : [];
    const head = field === 'potionIds' && front;
    if (head ? ids[0] !== e.id : ids.length && !ids.includes(e.id)) this.listFix = { field, id: e.id, front: head };
  }

  private sendListFix(now: number): boolean {
    const fix = this.listFix!;
    if (fix.field === 'potionIds' && now < this.potionFixAfter) return false;
    this.listFix = null;
    const a = this.deps.estado().automation;
    const ids = isObj(a) && Array.isArray(a[fix.field]) ? (a[fix.field] as unknown[]).map(Number) : [];
    let ordered: number[];
    if (fix.field === 'potionIds' && fix.front) {
      if (ids[0] === fix.id) return false;
      const rest = ids.length ? ids : this.shop().filter(e => e.category === 'heal').sort((a, b) => b.price - a.price).map(e => e.id);
      ordered = [fix.id, ...rest.filter(id => id !== fix.id)];
    } else {
      if (!ids.length || ids.includes(fix.id)) return false;
      ordered = [...ids, fix.id];
    }
    const r = this.deps.send(pacoteAutoSet(a, { [fix.field]: ordered }));
    if (!r.ok) { this.listFix = fix; return true; }
    this.nextAt = now + jitter(BUY_GAP_MS[0], BUY_GAP_MS[1], () => this.rnd());
    if (fix.field === 'potionIds') { this.potionFixAfter = now + 30_000; this.potionSwapAfter = now + POTION_SWAP_HOLD_MS; }
    this.deps.log('auto', `economia: pus o item ${fix.id} na lista de ${fix.field === 'potionIds' ? 'poções' : 'revives'} do jogo para o auto usar o que comprei`);
    return true;
  }

  private pushPurchase(p: EconomyPurchaseView): void {
    this.purchases.unshift(p);
    if (this.purchases.length > 20) this.purchases.pop();
  }

  // ------------------------------------------------------------ status
  /** Início da amostra de gold/h (ms); null = ainda não começou. */
  goldSampleSince(): number | null { return this.meter.sampleSince; }

  view(): EconomyView {
    const now = this.deps.now();
    const cfg = this.deps.config();
    const estado = this.deps.estado();
    const gold = this.gold();
    const b = this.budget();
    const needs = this.shop().length ? this.needs() : [];
    const vip = Object.keys(estado).length > 2 ? this.vip() : null;
    const supplies: EconomySupplyView[] = needs.map((n) => ({
      key: supplyKey(n.entry), role: n.role, name: n.entry.name, stock: n.roleStock, min: n.min,
      perHour: n.perHour === null ? null : Math.round(n.perHour * 10) / 10, minutesLeft: minutesLeft(n.roleStock, n.perHour), pick: n.pick,
    }));
    const gph = this.meter.goldPerHour(now);
    const health = this.teamHealth();
    return {
      config: cfg,
      vip: vip ? vip.vip : null,
      vipUntil: vip?.until ?? null,
      gold,
      freeGold: b ? freeGoldForProgress(needs, b, cfg.hours) : 0,
      spentToday: b?.spentToday ?? this.deps.ledger.used('economyGold', now),
      capToday: b?.capToday ?? 0,
      essentialCapToday: b?.essentialCap ?? 0,
      capResetsAt: nextSpendDayAt(now),
      capHeld: [...this.capHeld],
      reserve: cfg.minReserve,
      goldPerHour: gph === null ? null : Math.round(gph),
      goldSampleSince: this.meter.sampleSince,
      status: this.statusText || (cfg.enabled ? 'Primeira conferência em instantes.' : ECONOMY_OFF_TEXT),
      purchases: this.purchases.slice(0, 8),
      supplies,
      queue: this.queue.map((q) => `${q.qty} ${q.entry.name} (${q.why})`),
      team: { level: health.level, text: health.text },
    };
  }
}
