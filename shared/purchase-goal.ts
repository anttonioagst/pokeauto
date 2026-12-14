import type { HuntObjective } from './types';

export interface StrategicGoal {
  title: string;
  reason: string;
  objective?: HuntObjective;
  sources?: { url: string; title: string }[];
}

export interface PurchaseGoalInput {
  source: 'npc' | 'market';
  kind: 'ball' | 'item';
  itemId: number;
  quantity: number;
  maxGold: number;
  marketQuote?: number;
  action: 'preview' | 'farm' | 'buy' | 'lot';
}

export interface PurchaseGoal extends PurchaseGoalInput {
  id: string;
  state: 'active' | 'pending' | 'done' | 'review';
}

export interface PurchaseGoalView {
  suggestion?: string;
  goal: PurchaseGoal | null;
  options: { kind: 'ball' | 'item'; id: number; name: string; price: number }[];
  marketOptions: { id: number; name: string }[];
  itemName: string | null;
  quoteSource: 'npc' | 'market' | 'manual' | null;
  cost: number | null;
  missingGold: number | null;
  minutes: number | null;
  route: string | null;
  status: string;
  availableGold?: number | null;
  goldPerHour?: number | null;
  team?: TeamPurchasePlan;
}

export interface TeamPurchaseOption {
  source: 'npc' | 'market' | 'team';
  cost: number;
  manualQuote?: boolean;
  seller?: { id: string; fee: number; goldAfter: number | null };
  buyerGoldAfter: number | null;
  missingGold: number | null;
  farmMinutes: number | null;
}

export interface TeamFundingTrade {
  buyerId: string;
  itemId: number;
  name: string;
  quantity: number;
  cost: number;
  fee: number;
  buyerGoldAfter: number;
}

export interface TeamPurchasePlan {
  options: TeamPurchaseOption[];
  stockAccounts: string[];
  funding: { trades: TeamFundingTrade[]; goldAfter: number; missingGold: number } | null;
}

export type PurchaseGoalResult = { ok: true } | { ok: false; message: string };

export function parsePurchaseGoal(input: unknown): PurchaseGoalInput | null {
  if (!input || typeof input !== 'object') return null;
  const { source, kind, itemId, quantity, maxGold, action, marketQuote } = input as Partial<PurchaseGoalInput>;
  if (source !== 'npc' && source !== 'market') return null;
  if (kind !== 'item' && (kind !== 'ball' || source !== 'npc')) return null;
  if (!positiveInteger(itemId) || !positiveInteger(quantity) || quantity > 9999 || !positiveInteger(maxGold)) return null;
  if (action === 'lot') {
    if (source !== 'market' || marketQuote !== undefined || ![70011, 70013].includes(itemId) || quantity > 10) return null;
  } else if (action !== 'preview' && action !== 'farm' && (action !== 'buy' || source !== 'npc')) return null;
  if (marketQuote !== undefined && (source !== 'market' || !positiveInteger(marketQuote))) return null;
  return { source, kind, itemId, quantity, maxGold, action, ...(marketQuote !== undefined ? { marketQuote } : {}) };
}

export function readPurchaseGoal(input: unknown): PurchaseGoal | undefined {
  const config = parsePurchaseGoal(input);
  if (!config) return undefined;
  const { id, state } = input as PurchaseGoal;
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(id)) return undefined;
  if (state !== 'active' && state !== 'pending' && state !== 'done' && state !== 'review') return undefined;
  return { ...config, id, state };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
