// Rotom Sniper: compra anúncios de item abaixo do preço-alvo, pela compra em lote oficial do mercado
// (app.js v1.540.10, abrirCompraEmLote): market.cotarLote → {t:'market', aba:'cotacaoLote'} → market.comprarLote.
// O servidor respeita precoMax e totalMax: nunca paga mais que o teto mandado. Confirmação pelo evento de batalha
// {k:'marketCompradoLote', qtd, total}. Teto diário de ouro, reserva mínima e simulação ligada por padrão.
// Puro: sem Electron, testável em Node.
import type { DecisionLog, SniperConfig, SniperTarget } from '../../shared/types';
import type { Dict } from '../pokeidle/protocol';
import { type SendResult, ERROR_ATTRIBUTION_MS, jitter } from './gate';
import type { SpendLedger } from './ledger';

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) ? n : null; };

export const QUOTE_WAIT_MS = 20_000;
export const BUY_WAIT_MS = 20_000;
/** Primeira consulta depois de ficar online. */
const FIRST_DELAY_MS: [number, number] = [60_000, 120_000];

export interface PriceTier { qtd: number; preco: number }
export interface SnipePlan { qtd: number; precoMax: number; total: number }

/** Faixas de preço da cotação (mais barata primeiro). */
export function parseQuote(m: Dict): { seq: number; itemId: string; tiers: PriceTier[]; available: number } | null {
  if (m.t !== 'market' || m.aba !== 'cotacaoLote' || m.tipo !== 'item' || m.moeda !== 'gold') return null;
  const seq = fin(m.seq);
  const itemId = fin(m.itemId);
  if (seq === null || itemId === null) return null;
  const tiers: PriceTier[] = [];
  for (const f of Array.isArray(m.faixas) ? m.faixas : []) {
    const qtd = fin(isObj(f) ? f.qtd : null);
    const preco = fin(isObj(f) ? f.preco : null);
    if (qtd !== null && preco !== null && qtd > 0 && preco > 0) tiers.push({ qtd: Math.floor(qtd), preco: Math.ceil(preco) });
  }
  tiers.sort((a, b) => a.preco - b.preco);
  return { seq, itemId: String(itemId), tiers, available: Math.max(0, Math.floor(fin(m.disponivel) ?? 0)) };
}

/** Quanto comprar: só faixas até `maxPrice`, até `maxQty` unidades e dentro de `budget`. */
export function planSnipe(tiers: PriceTier[], maxPrice: number, maxQty: number, budget: number): SnipePlan {
  let qtd = 0, total = 0, precoMax = 0;
  for (const t of [...tiers].sort((a, b) => a.preco - b.preco)) {
    if (t.preco > maxPrice || qtd >= maxQty) break;
    const n = Math.min(t.qtd, maxQty - qtd, Math.floor((budget - total) / t.preco));
    if (n <= 0) break;
    qtd += n;
    total += n * t.preco;
    precoMax = t.preco;
  }
  return { qtd, precoMax, total };
}

export interface SniperDeps {
  now(): number;
  config(): SniperConfig;
  send(msg: Dict): SendResult;
  blockReason(): string | null;
  noteSuccess(): void;
  /** Ouro da conta (null = desconhecido). */
  gold(): number | null;
  itemName(id: string): string;
  /** Itens que o mercado aceita (null = catálogo ainda não chegou). */
  tradable(): Set<string> | null;
  ledger: SpendLedger;
  log(kind: DecisionLog['kind'], message: string): void;
  goalLimit?(id: string): number;
  reserveGoal?(id: string, amount: number): boolean;
  finishGoal?(id: string, complete: boolean): void;
  random?(): number;
}

export class RotomSniper {
  private nextAt = 0;
  private idx = 0;
  private seq = 0;
  private quote: { goalId?: string; seq: number; target: SniperTarget; rule: string; at: number } | null = null;
  private buy: { goalId?: string; itemId: string; plan: SnipePlan; at: number; goldBefore: number | null } | null = null;
  status = 'Desligada.';

  constructor(private deps: SniperDeps) {}

  private rnd(): number { return this.deps.random?.() ?? Math.random(); }

  reset(): void { this.nextAt = 0; this.quote = null; this.buy = null; }

  private schedule(now: number): void {
    const base = this.deps.config().intervalMin * 60_000;
    this.nextAt = now + jitter(base * 0.8, base * 1.2, () => this.rnd());
  }

  /** Orçamento de agora: teto do dia menos o gasto, sem baixar da reserva. */
  budget(now: number): { value: number; why: string | null } {
    const cfg = this.deps.config();
    const left = this.deps.ledger.left('sniperGold', cfg.dailyGoldCap, now);
    if (left <= 0) return { value: 0, why: `teto diário de ${cfg.dailyGoldCap.toLocaleString('pt-BR')} de ouro atingido` };
    const gold = this.deps.gold();
    if (gold === null) return { value: 0, why: 'ouro da conta desconhecido' };
    const free = gold - cfg.minGoldReserve;
    if (free <= 0) return { value: 0, why: `ouro abaixo da reserva de ${cfg.minGoldReserve.toLocaleString('pt-BR')}` };
    return { value: Math.min(left, free), why: null };
  }

  tick(): void {
    const now = this.deps.now();
    const cfg = this.deps.config();
    if (this.quote && this.quote.rule !== JSON.stringify(cfg)) this.invalidateQuote();
    if (!cfg.enabled && !this.buy?.goalId) { this.status = 'Desligada.'; return; }
    if (this.quote && now - this.quote.at > QUOTE_WAIT_MS) {
      this.deps.log('warn', `Sniper: sem resposta da cotação de ${this.deps.itemName(this.quote.target.itemId)}`);
      this.quote = null;
    }
    if (this.buy && now - this.buy.at > BUY_WAIT_MS) {
      // Sem o evento, o ouro diz se a compra saiu: a queda (até o total mandado) conta no teto do dia.
      const b = this.buy;
      this.buy = null;
      if (b.goalId) { this.deps.finishGoal?.(b.goalId, false); return; }
      const gold = this.deps.gold();
      const drop = b.goldBefore !== null && gold !== null ? Math.min(b.plan.total, Math.max(0, b.goldBefore - gold)) : 0;
      const name = this.deps.itemName(b.itemId);
      if (drop > 0) {
        this.deps.ledger.add('sniperGold', drop, now);
        this.deps.log('warn', `Sniper: a compra de ${name} não foi confirmada, mas o ouro caiu ${drop.toLocaleString('pt-BR')}; conto como gasto`);
      } else {
        this.deps.log('warn', `Sniper: a compra de ${name} não foi confirmada e o ouro não caiu; não conto como gasto`);
      }
    }
    if (this.quote || this.buy) return;
    const targets = cfg.targets.filter((t) => t.maxPrice > 0 && t.maxQty > 0);
    if (!targets.length) { this.status = 'Sem alvos: escolha itens e o preço máximo.'; return; }
    if (!this.nextAt) { this.nextAt = now + jitter(FIRST_DELAY_MS[0], FIRST_DELAY_MS[1], () => this.rnd()); }
    if (now < this.nextAt) { this.status = `${cfg.dryRun ? 'Simulação. ' : ''}Próxima consulta em ${Math.max(1, Math.ceil((this.nextAt - now) / 60_000))} min.`; return; }
    const block = this.deps.blockReason();
    if (block) { this.status = `${block}.`; return; }
    const b = this.budget(now);
    if (b.why) { this.status = `Parado: ${b.why}.`; this.schedule(now); return; }
    const tradable = this.deps.tradable();
    const target = targets[this.idx % targets.length];
    this.idx++;
    if (tradable && !tradable.has(target.itemId)) {
      this.deps.log('warn', `Sniper: ${this.deps.itemName(target.itemId)} não é negociável no mercado; fica de fora`);
      this.schedule(now);
      return;
    }
    const seq = ++this.seq;
    const rule = JSON.stringify(cfg);
    const r = this.deps.send({ t: 'market.cotarLote', tipo: 'item', itemId: Number(target.itemId), moeda: 'gold', qtd: target.maxQty, seq });
    this.schedule(now);
    if (!r.ok) { this.status = `${r.reason}.`; return; }
    this.quote = { seq, target: { ...target }, rule, at: now };
    this.status = `Consultando ${this.deps.itemName(target.itemId)} (até ${target.maxPrice.toLocaleString('pt-BR')}/un).`;
  }

  private nextGoalAt = 0;

  pendingGoal(id: string): boolean { return this.buy?.goalId === id; }

  requestGoal(id: string, itemId: number, quantity: number): void {
    const now = this.deps.now();
    if (this.buy || this.quote || now < this.nextGoalAt || this.deps.blockReason()) return;
    const limit = this.deps.goalLimit?.(id) ?? 0;
    if (!limit) return;
    const seq = ++this.seq;
    const config = this.deps.config();
    this.nextGoalAt = now + Math.max(60_000, config.intervalMin * 60_000);
    if (this.deps.send({ t: 'market.cotarLote', tipo: 'item', itemId, moeda: 'gold', qtd: quantity, seq }).ok)
      this.quote = { goalId: id, seq, rule: JSON.stringify(config), at: now,
        target: { itemId: String(itemId), maxPrice: limit, maxQty: quantity } };
  }

  invalidateQuote(): void {
    this.quote = null;
    this.status = 'Cotação descartada. Aguardando nova consulta.';
  }

  /** Mensagens do servidor: cotação e confirmação da compra. */
  onMessage(m: Dict): void {
    const q = parseQuote(m);
    if (q && this.quote && q.seq === this.quote.seq && q.itemId === this.quote.target.itemId) {
      const cfg = this.deps.config();
      const goalId = this.quote.goalId;
      const target = goalId ? this.quote.target : cfg.targets.find(t => t.itemId === q.itemId);
      const tradable = this.deps.tradable();
      if (!cfg.enabled || !target || JSON.stringify(cfg) !== this.quote.rule ||
          this.deps.now() - this.quote.at > QUOTE_WAIT_MS || this.deps.blockReason() ||
          (tradable && !tradable.has(q.itemId))) {
        this.invalidateQuote();
        return;
      }
      this.quote = null;
      this.onQuote(target, q.tiers, goalId);
      return;
    }
    if (m.t === 'batalha' && Array.isArray(m.ev)) {
      for (const e of m.ev as unknown[]) if (isObj(e) && e.k === 'marketCompradoLote') this.onBought(e);
    }
  }

  private onQuote(target: SniperTarget, tiers: PriceTier[], goalId?: string): void {
    const now = this.deps.now();
    const cfg = this.deps.config();
    const name = this.deps.itemName(target.itemId);
    const cheapest = tiers[0]?.preco ?? null;
    const b = this.budget(now);
    const budget = goalId ? Math.min(b.value, target.maxPrice, this.deps.goalLimit?.(goalId) ?? 0) : b.value;
    const plan = planSnipe(tiers, target.maxPrice, target.maxQty, budget);
    if (goalId && (plan.qtd !== target.maxQty || !Number.isSafeInteger(plan.total) || plan.total <= 0)) return;
    if (!plan.qtd) {
      const why = b.why ?? (cheapest === null ? 'nenhum anúncio' : cheapest > target.maxPrice ? `menor preço ${cheapest.toLocaleString('pt-BR')} acima do seu teto` : 'orçamento do dia não cobre 1 unidade');
      this.status = `${name}: nada a comprar (${why}).`;
      this.deps.log('info', `Sniper: ${name}: nada a comprar (${why})`);
      return;
    }
    const label = `${plan.qtd}× ${name} a até ${plan.precoMax.toLocaleString('pt-BR')}/un (total ${plan.total.toLocaleString('pt-BR')})`;
    if (cfg.dryRun) {
      this.status = `Simulação: compraria ${label}.`;
      this.deps.log('info', `[simulação] Sniper compraria ${label}`);
      return;
    }
    if (goalId && !this.deps.reserveGoal?.(goalId, plan.total)) return;
    const r = this.deps.send({ t: 'market.comprarLote', tipo: 'item', itemId: Number(target.itemId), moeda: 'gold', qtd: plan.qtd, precoMax: plan.precoMax, totalMax: plan.total });
    if (!r.ok) { if (goalId) this.deps.finishGoal?.(goalId, false); this.status = `Não comprei: ${r.reason}.`; return; }
    this.buy = { goalId, itemId: target.itemId, plan, at: now, goldBefore: this.deps.gold() };
    this.status = `Comprando ${label}; aguardando o jogo confirmar.`;
    this.deps.log('restock', `Sniper: market.comprarLote ${label}`);
  }

  private onBought(e: Dict): void {
    const b = this.buy;
    // O evento oficial é {k:'marketCompradoLote', qtd, total} (app.js l. 33705), sem itemId: só há uma compra
    // em voo por vez, então é dela. Se vier itemId de outro item, é compra feita à mão na tela: ignora.
    if (!b || (e.itemId != null && String(e.itemId) !== b.itemId)) return;
    this.buy = null;
    const qtd = Math.max(0, Math.floor(fin(e.qtd) ?? 0));
    const total = Math.max(0, Math.round(fin(e.total) ?? 0));
    const name = this.deps.itemName(b.itemId);
    if (b.goalId) this.deps.finishGoal?.(b.goalId, e.qtd === b.plan.qtd && Number.isSafeInteger(e.total) && total > 0 && total <= b.plan.total);
    if (!qtd) {
      this.status = `${name}: os anúncios sumiram antes da compra.`;
      this.deps.log('info', `Sniper: ${name}: nada comprado${typeof e.motivo === 'string' ? ` (${e.motivo})` : ''}`);
      return;
    }
    if (!b.goalId) this.deps.ledger.add('sniperGold', total, this.deps.now());
    this.deps.noteSuccess();
    this.status = `Comprou ${qtd}× ${name} por ${total.toLocaleString('pt-BR')}.`;
    this.deps.log('restock', `Sniper: comprou ${qtd}× ${name} por ${total.toLocaleString('pt-BR')} de ouro (confirmado pelo jogo)`);
  }

  /** Recusa {t:'erro'}. Devolve true se foi atribuída à compra/cotação pendente. */
  onError(err: { chave: string; msg: string }): boolean {
    const now = this.deps.now();
    const p = this.buy ?? this.quote;
    if (!p || now - p.at > ERROR_ATTRIBUTION_MS) return false;
    if (this.buy?.goalId) this.deps.finishGoal?.(this.buy.goalId, false);
    const what = this.buy ? 'compra' : 'cotação';
    this.buy = null;
    this.quote = null;
    this.status = `O jogo recusou a ${what}: ${err.msg || err.chave}.`;
    this.deps.log('warn', `Sniper: o jogo recusou a ${what} (${err.msg || err.chave})`);
    return true;
  }
}
