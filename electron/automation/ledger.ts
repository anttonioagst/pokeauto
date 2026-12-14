// Contador de gasto por conta: ouro do dia (horário de Brasília), anúncios do dia e Boss Token da edição do Raid.
// Os tetos ficam na configuração de cada extensão; aqui só se soma e se confere. Puro e persistido em record.spend.
import type { SpendData } from '../../shared/types';
import { FUSO_BRASILIA_MS, brasiliaDay } from './game-rules';

import type { Purchase } from './economy';

export interface ShopIntent {
  p: Purchase;
  day: string;
  sentAt: number;
  stockBefore: number;
  goldBefore: number;
  consumed: number;
  receipt?: number;
}
type AccountSpend = SpendData & { shopIntent?: ShopIntent };

const DAY_MS = 24 * 3_600_000;

/** Quando o dia de gasto vira (próxima meia-noite de Brasília): o teto diário renova aí. */
export const nextSpendDayAt = (now: number): number => Math.floor((now - FUSO_BRASILIA_MS) / DAY_MS) * DAY_MS + DAY_MS + FUSO_BRASILIA_MS;

export type SpendKind = 'sniperGold' | 'restockGold' | 'marketGold' | 'listings' | 'economyGold';

const fresh = (day: string, prev?: AccountSpend): AccountSpend => ({
  ...(prev?.shopIntent && { shopIntent: prev.shopIntent }),
  day, sniperGold: 0, restockGold: 0, marketGold: 0, listings: 0, economyGold: 0, raidId: prev?.raidId ?? '', raidTokens: prev?.raidTokens ?? 0,
});

export class SpendLedger {
  constructor(private get: () => AccountSpend | undefined, private set: (d: AccountSpend) => void, private flush?: () => void) {}

  /** Dados do dia `now` (vira à meia-noite de Brasília). */
  data(now: number): AccountSpend {
    const day = brasiliaDay(now);
    const cur = this.get();
    if (cur && cur.day === day) return cur;
    const next = fresh(day, cur);
    this.set(next);
    return next;
  }

  shopIntent(): ShopIntent | undefined { return this.get()?.shopIntent; }

  reserveShop(intent: Omit<ShopIntent, 'day'>): ShopIntent {
    const d = this.data(intent.sentAt);
    if (d.shopIntent) throw new Error('Compra pendente');
    const shopIntent = { ...intent, day: d.day };
    this.set({ ...d, shopIntent, economyGold: (d.economyGold ?? 0) + intent.p.cost });
    try {
      this.flush?.();
    } catch (error) {
      this.set(d);
      throw error;
    }
    return shopIntent;
  }

  updateShop(shopIntent: ShopIntent): void {
    const d = this.get();
    if (d?.shopIntent) this.set({ ...d, shopIntent });
  }

  settleShop(cost: number, now: number): void {
    const { shopIntent, ...d } = this.data(now);
    if (!shopIntent) return;
    // The reservation belongs to the order day, even if the response arrives tomorrow.
    if (shopIntent.day === d.day) d.economyGold = Math.max(0, (d.economyGold ?? 0) - shopIntent.p.cost + cost);
    this.set(d);
  }

  used(kind: SpendKind, now: number): number { return this.data(now)[kind] ?? 0; }

  /** Quanto ainda cabe no teto (nunca negativo). */
  left(kind: SpendKind, cap: number, now: number): number { return Math.max(0, cap - this.used(kind, now)); }

  add(kind: SpendKind, amount: number, now: number): void {
    if (!(amount > 0)) return;
    const d = this.data(now);
    this.set({ ...d, [kind]: (d[kind] ?? 0) + Math.round(amount) });
  }

  /** Primeira vez hoje que `key` aparece? Marca e devolve true; nas outras, false (zera na virada do dia). */
  firstToday(key: string, now: number): boolean {
    const d = this.data(now);
    const seen = d.notedToday ?? [];
    if (seen.includes(key)) return false;
    this.set({ ...d, notedToday: [...seen, key].slice(-50) });
    return true;
  }

  raidTokensFor(raidId: string): number {
    const d = this.get();
    return d && d.raidId === raidId ? d.raidTokens : 0;
  }

  addRaidToken(raidId: string, now: number): void {
    const d = this.data(now);
    this.set({ ...d, raidId, raidTokens: (d.raidId === raidId ? d.raidTokens : 0) + 1 });
  }
}
