import type { DropProjection, PriceEvidence, Reading } from '../../shared/farm';
import type { StrategicGoal } from '../../shared/purchase-goal';
import type { AccountView } from '../../shared/types';
import { META_BRACKETS } from './routes-meta';

type StrategyInput = Pick<AccountView,
  'active' | 'mode' | 'status' | 'level' | 'huntSlug' | 'hunts' | 'farm' | 'purchaseGoal' | 'recentDrops' | 'recentCaptures'
>;

const positive = (reading: Reading | undefined): reading is Reading & { value: number } =>
  reading?.value != null && Number.isFinite(reading.value) && reading.value > 0 && !reading.shortSample && reading.quality !== 'low'
  && (reading.status === 'measured' || reading.status === 'estimated');

function gemSales(price: PriceEvidence, now: number): boolean {
  const age = price.sales.lastSaleAt === null ? Infinity : now - price.sales.lastSaleAt;
  return price.currency === 'orb' && price.status !== 'unavailable' && price.gap !== 'stale-price'
    && price.sales.n >= 3 && age >= 0 && age <= 48 * 60 * 60_000
    && price.uncertainty.quality !== 'low' && price.uncertainty.quality !== null
    && price.net.unit !== null && price.net.unit > 0;
}

function bestGemDrop(projections: DropProjection[], prices: PriceEvidence[]): DropProjection | undefined {
  return projections.filter(drop => {
    const price = prices.find(p => p.asset.kind === 'item' && p.asset.id === drop.itemId);
    return !!price && !!drop.rule && positive(drop.expected) && positive(drop.netPerHour.orb);
  }).sort((a, b) => b.netPerHour.orb!.value! - a.netPerHour.orb!.value!)[0];
}

/** Chooses the next goal from this account's live state. Output is advice, not an order. */
export function chooseStrategicGoal(account: StrategyInput, now: number): StrategicGoal | undefined {
  if (!account.active || account.mode !== 'light' || account.status !== 'online' || account.level < 1) return;
  const purchase = account.purchaseGoal;
  if (purchase?.goal?.state === 'pending' || purchase?.goal?.state === 'review') {
    return { title: 'Conferir a meta de compra', reason: purchase.status };
  }
  if (purchase?.goal?.state === 'active' && !purchase.suggestion) {
    return { title: `Concluir a meta de ${purchase.itemName ?? 'compra'}`, reason: purchase.status };
  }
  const farm = account.farm?.stale ? undefined : account.farm;
  const current = farm?.current;
  const route = farm?.decision?.rows.find(row => row.slug === current?.slug);
  if (current && route?.risk === 'high') {
    return { title: 'Estabilizar a hunt', reason: 'A rota atual tem risco alto. Volte a medir com o time em uma hunt sustentável antes de buscar loot raro.' };
  }

  const prices = (farm?.prices ?? []).filter(price => gemSales(price, now));
  if (account.level >= 150 && current?.slug && !current.shortSample && (route?.risk === 'low' || route?.risk === 'medium')) {
    const loot = bestGemDrop(farm?.projections ?? [], prices);
    if (loot) {
      const item = account.recentDrops?.find(drop => drop.itemId === loot.itemId)?.name ?? `item #${loot.itemId}`;
      const hunt = account.hunts.find(h => h.slug === current.slug)?.name ?? current.slug;
      return {
        title: `Validar a venda de ${item} em Gemas`,
        reason: `${hunt} tem uma projeção positiva para esse drop e vendas comparáveis em Gemas. Use as vendas concluídas para avaliar o retorno da rota.`,
      };
    }
  }

  const rare = account.recentCaptures?.find(capture =>
    (capture.shiny || capture.potencia === 5) && capture.market?.detail?.asset.id === capture.speciesId
    && gemSales(capture.market.detail, now));
  if (rare) {
    return {
      title: `Avaliar ${rare.name} para venda em Gemas`,
      reason: 'A captura recente tem vendas comparáveis. Confira se ainda está na bag e se faz falta na equipe antes de anunciar.',
    };
  }

  for (const upgrade of farm?.upgrades ?? []) {
    if (upgrade.source !== 'shop' || upgrade.gap || upgrade.manualInputs || upgrade.requires.length !== 1
      || upgrade.affects !== 'gold' || upgrade.gain.status !== 'measured' || !positive(upgrade.gain)
      || !(upgrade.cost.gold && upgrade.cost.gold > 0) || upgrade.cost.orb || upgrade.cost.diamonds) continue;
    const [{ itemId, qty }] = upgrade.requires;
    const item = purchase?.options.find(option => option.kind === 'item' && option.id === itemId);
    if (!item || !qty || qty <= 0 || item.price * qty !== upgrade.cost.gold) continue;
    const hours = upgrade.cost.gold / upgrade.gain.value;
    if (!Number.isFinite(hours)) continue;
    return {
      title: `Juntar Gold para ${item.name}`,
      reason: `O ganho medido de Gold cobre o custo da loja em cerca de ${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(hours)} h de farm ativo.`,
    };
  }

  const target = META_BRACKETS.find(stage => stage.minLevel >= 150 && stage.minLevel > account.level);
  if (target && account.level < 200) {
    const best = farm?.decision?.requestedObjective === 'xp' ? farm.decision.winner : null;
    const measured = best && !best.blocked && (best.risk === 'low' || best.risk === 'medium')
      && best.netXpPerHour.status === 'measured' && positive(best.netXpPerHour);
    const hunt = measured ? account.hunts.find(h => h.slug === best.slug)?.name ?? null : null;
    return {
      title: `Chegar ao nível ${target.minLevel} para liberar ${target.label.replace(' (sem shiny)', '')}`,
      reason: hunt ? `Priorize XP líquido em ${hunt}. Reavalie o loot quando a próxima área abrir.`
        : 'Mantenha o foco em XP e use uma leitura estável para escolher a hunt. Reavalie o loot quando a próxima área abrir.',
    };
  }

  return {
    title: 'Medir uma rota de loot para Gemas',
    reason: 'Compare abates, consumo e drops numa hunt segura. Cruze os drops com vendas em Gemas antes de investir em upgrade.',
  };
}
