import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import type { TeamPurchaseOption } from '../../../shared/purchase-goal';
import type { AccountView } from '../../../shared/types';

const number = new Intl.NumberFormat('pt-BR');
const gold = (amount: number) => `${number.format(amount)} Gold`;

function sourceLabel(option: TeamPurchaseOption, label: (id: string) => string): string {
  if (option.seller) return `Mercado com ${label(option.seller.id)}`;
  if (option.source === 'npc') return 'Loja do NPC';
  return option.manualQuote ? 'Mercado · cotação manual' : 'Mercado · ofertas lidas';
}

function accountPlan(account: AccountView, best: TeamPurchaseOption | undefined, label: (id: string) => string): string {
  if (!best) return account.purchaseGoal?.status || 'Aguardando preço dentro do limite.';
  if (best.missingGold === null) return 'Aguardando saldo no Modo Leve.';
  if (!best.missingGold) return `Saldo suficiente · ${sourceLabel(best, label)}`;
  const route = account.hunts.find(hunt => hunt.slug === account.purchaseGoal?.route)?.name;
  return best.farmMinutes === null
    ? `Faltam ${gold(best.missingGold)} · aguardando leitura de Gold líquido`
    : `Faltam ${gold(best.missingGold)} · ~${number.format(best.farmMinutes)} min${route ? ` em ${route}` : ' no ritmo atual'}`;
}

export function TeamPurchaseGoals({ accounts }: { accounts: readonly AccountView[] }) {
  const suggested = accounts.filter(account => !!account.strategicGoal && (account.purchaseGoal?.suggestion || account.purchaseGoal?.goal?.state !== 'active'));

  const goals = accounts.filter(account => account.purchaseGoal?.goal?.state === 'active');
  if (!goals.length && !suggested.length && accounts.length < 2) return null;
  const label = (id: string) => accounts.find(account => account.id === id)?.label ?? id;
  return (
    <Collapsible className="group/team-goals">
      <CollapsibleTrigger className="flex items-center gap-1.5 rounded-sm text-md font-semibold text-ink">
        <ChevronDown size={15} aria-hidden className="-rotate-90 text-mute transition-transform group-data-[state=open]/team-goals:rotate-0" />
        Metas das contas
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-4 pt-3 text-sm">
        {suggested.map(account => (
          <article key={account.id} className="flex min-w-0 flex-col gap-1 border-t border-border pt-3">
            <h3 className="break-words font-medium">{account.label} · {account.strategicGoal!.title}</h3>
            <p className="text-muted-foreground">{account.strategicGoal!.reason}</p>
          </article>
        ))}
        {goals.length === 0 && !suggested.length && <p className="text-muted-foreground">Aguardando dados das contas no Modo Leve.</p>}
        {goals.length > 0 && (
          <>
            <p className="text-muted-foreground">Simulação por meta para contas do mesmo dono. Cada cenário parte dos saldos atuais.</p>
            {goals.map(account => {
              const purchase = account.purchaseGoal!;
              const goal = purchase.goal!;
              const team = purchase.team;
              const best = team?.options[0];
              return (
                <article key={account.id} className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
                  <h3 className="break-words font-medium">{account.label} · {number.format(goal.quantity)} × {purchase.itemName}</h3>
                  {purchase.suggestion && <p className="text-muted-foreground">{purchase.suggestion}</p>}
                  {goal.action === 'lot' && !best && purchase.cost !== null && <p>Ofertas lidas · {gold(purchase.cost)}</p>}
                  {goal.action === 'lot' && best && <p>{purchase.status}</p>}
                  <p className="text-muted-foreground">{accountPlan(account, best, label)}</p>
                  {!!team?.options.length && (
                    <ul className="flex flex-col gap-2">
                      {team.options.map(option => (
                        <li key={option.seller?.id ?? option.source}>
                          {sourceLabel(option, label)} · {gold(option.cost)}
                          {option.buyerGoldAfter !== null && <span className="text-muted-foreground"> · saldo de {account.label}: {gold(option.buyerGoldAfter)}</span>}
                          {option.seller && <p className="text-muted-foreground">
                            Comissão: {gold(option.seller.fee)}{option.seller.goldAfter !== null && <> · saldo de {label(option.seller.id)}: {gold(option.seller.goldAfter)}</>}
                          </p>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {!!team?.stockAccounts.length && !team.options.some(option => option.seller) && (
                    <p className="text-muted-foreground">Lote disponível em {team.stockAccounts.map(label).join(', ')}. Sem preço que atenda ao limite da meta e às regras do Mercado.</p>
                  )}
                  {team?.funding && (
                    <div className="flex flex-col gap-2">
                      <h4 className="font-medium">Financiar com vendas de loot</h4>
                      <ul className="flex flex-col gap-2">
                        {team.funding.trades.map(trade => (
                          <li key={trade.itemId}>
                            {label(trade.buyerId)} compraria {number.format(trade.quantity)} × {trade.name} por {gold(trade.cost)}.
                            <p className="text-muted-foreground">Saldo após a compra: {gold(trade.buyerGoldAfter)} · comissão: {gold(trade.fee)}</p>
                          </li>
                        ))}
                      </ul>
                      <p className="text-muted-foreground">
                        Saldo de {account.label} após as vendas: {gold(team.funding.goldAfter)}.
                        {team.funding.missingGold > 0 ? <> Ainda faltariam {gold(team.funding.missingGold)}.</>
                          : best && <> Após comprar o item: {gold(team.funding.goldAfter - best.cost)}.</>}
                      </p>
                    </div>
                  )}
                  {(team?.funding || team?.options.some(option => option.seller)) && (
                    <p className="text-muted-foreground">Os anúncios do Mercado são públicos e têm retenção de 2 min.</p>
                  )}
                </article>
              );
            })}
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
