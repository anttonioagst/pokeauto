import type { AccountView, BonusProgress, CaptureView, DropView, GradeLabel, LiveChannelStatus, MarketWorth, TrainerProfileCard, WalletView } from '../../shared/types';

/*
 * Leitores da "central" do PokeIdle (tipos em shared/types.ts). Todo campo é opcional no snapshot:
 * cada leitor cai para o que a mochila do Modo Leve já traz ou devolve null/undefined, e a tela mostra o estado vazio.
 */

export type { BonusProgress, CaptureView, DropView, GradeLabel, WalletView };
export type MarketHint = MarketWorth;
export type TrainerCardView = TrainerProfileCard;

/** Moedas da conta. Sem `wallet`, usa o que a mochila do Modo Leve já traz (gold e diamantes). */
export function walletOf(a: AccountView): WalletView | null {
  const w = a.wallet;
  if (w) return w;
  const b = a.bag;
  if (!b || b.gold == null) return null;
  return { gold: b.gold, diamonds: b.diamonds ?? undefined, gems: b.orbs ? b.orbs : undefined };
}

/** Card do treinador. Sem `trainerCard`, monta o mínimo com nível e XP que já existem (xpPct NaN = XP desconhecido). */
export function trainerCardOf(a: AccountView): TrainerCardView {
  const c = a.trainerCard;
  // xpPct 0 sem régua = o jogo não mandou o XP: NaN esconde a barra em vez de mostrá-la vazia.
  if (c) return !c.xp && c.xpPct === 0 ? { ...c, xpPct: Number.NaN } : c;
  const xp = a.trainer?.xp;
  return { name: a.nick ?? a.label, level: a.level, xpPct: xp && xp.span > 0 ? (xp.into / xp.span) * 100 : Number.NaN };
}

/** undefined = a frente de dados ainda não manda o campo (estado "aguardando"); [] = manda, mas vazio. */
export const capturesOf = (a: AccountView): CaptureView[] | undefined => a.recentCaptures;
export const dropsOf = (a: AccountView): DropView[] | undefined => a.recentDrops;

export const channelAvatar = (c: LiveChannelStatus): string | null => c.avatarUrl ?? null;
export const bonusProgressOf = (c: LiveChannelStatus): BonusProgress[] | undefined => c.bonusProgress;

/** Qualidade em 6 degraus: cor da raridade do jogo (comum → lendária) para o selo. */
export const GRADE_TONE: Record<GradeLabel, string> = {
  ruim: 'text-mute bg-strong',
  comum: 'text-rar-comum bg-rar-comum/10',
  bom: 'text-rar-incomum bg-rar-incomum/10',
  'ótimo': 'text-rar-rara bg-rar-rara/10',
  excelente: 'text-rar-mitica bg-rar-mitica/12',
  'magnífico': 'text-rar-lendaria bg-rar-lendaria/12',
};

/** Valor de mercado preferido para ordenar e somar: gold; sem ele, moedas. */
export const marketValue = (m?: MarketHint): number => (m?.worth ? (m.gold ?? m.coins ?? 0) : 0);

/** Valor total de um drop: o total do market quando vale anunciar; senão o que a NPC paga pela pilha. */
export const dropValue = (d: DropView): number => (d.market?.worth ? (d.market.goldTotal ?? marketValue(d.market) * d.qty) : (d.npcSell ?? 0) * d.qty);
