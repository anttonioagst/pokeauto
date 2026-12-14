import type { FarmCurrent, FarmSegment, PriceEvidence } from '../../shared/farm';
import type { HuntObjective } from '../../shared/types';
import type { StrategicGoal } from '../../shared/purchase-goal';

type RmtDecision = StrategicGoal & { objective: HuntObjective };
const MINUTE = 60_000;
const SAMPLE = 30 * MINUTE;
const RETEST = 3 * 60 * MINUTE;

interface Inputs {
  now: number;
  outland: boolean;
  struggling: boolean;
  availableGold: number | null;
  lootBoost: boolean;
  shinyBoost: boolean;
  prices: readonly PriceEvidence[];
  live: FarmCurrent | null;
  visits: readonly FarmSegment[];
}

/** Applies bounded farm experiments. Comparable prices value observed loot, never count as proceeds. */
export class RmtPlanner {
  private trial: { objective: 'drops' | 'shiny'; startedAt: number; initialActiveMs: number } | null = null;
  private tried: Partial<Record<'drops' | 'shiny', number>> = {};

  get testing(): boolean { return this.trial !== null; }

  pause(): void { this.trial = null; }

  decide(input: Inputs): RmtDecision {
    const { now, live } = input;
    if (input.struggling) {
      this.pause();
      return { objective: 'xp', title: 'Recuperar a estabilidade da conta', reason: 'Nocautes recentes. O Autopilot procura uma hunt sustentável antes de retomar a pesquisa de raros.' };
    }
    if (input.availableGold !== null && input.availableGold <= 0) {
      this.pause();
      return { objective: 'gold', title: 'Repor a reserva de Gold', reason: 'A carteira chegou à reserva de suprimentos. O Autopilot volta a buscar raros quando houver Gold livre.' };
    }

    const liveObjective = live?.context.area === 'outland' ? 'drops' : live?.context.area === 'hunt' ? 'shiny' : null;
    const preferred = input.shinyBoost ? 'shiny' : input.lootBoost && input.outland ? 'drops' : null;
    if (this.trial) {
      const trial = this.trial;
      const observedMs = liveObjective === trial.objective && live
        ? Math.max(0, live.activeMs - (live.startedAt < trial.startedAt ? trial.initialActiveMs : 0)) : 0;
      if (preferred && preferred !== trial.objective && now - trial.startedAt >= 10 * MINUTE) {
        this.trial = { objective: preferred, startedAt: now, initialActiveMs: 0 };
        return this.describe(preferred, true);
      }
      if ((trial.objective !== 'drops' || input.outland) && observedMs < SAMPLE && now - trial.startedAt < 2 * SAMPLE)
        return this.describe(trial.objective, true);
      this.tried[trial.objective] = now;
      this.trial = null;
    }

    const targets = input.outland ? ['drops', 'shiny'] as const : ['shiny'] as const;
    const untested = targets.filter(o => now - (this.tried[o] ?? -Infinity) >= RETEST);
    const next = preferred && untested.includes(preferred) ? preferred : untested[0];
    if (next) {
      this.trial = { objective: next, startedAt: now, initialActiveMs: liveObjective === next ? live?.activeMs ?? 0 : 0 };
      return this.describe(next, true);
    }

    const values = new Map<number, number>();
    for (const price of input.prices) {
      const age = now - (price.sales.lastSaleAt ?? -Infinity);
      if (price.asset.kind === 'item' && price.currency === 'orb' && price.status !== 'unavailable'
        && price.gap !== 'stale-price' && price.sales.n >= 3 && age >= 0 && age <= 48 * 60 * MINUTE
        && (price.uncertainty.quality === 'high' || price.uncertainty.quality === 'medium')
        && price.net.unit !== null && price.net.unit > 0)
        values.set(price.asset.id, price.net.unit);
    }
    const activeId = live?.context.active?.pokemonId;
    const day = live?.context.seasonal?.dayKey;
    const relevant = input.visits.filter(v => v.endedAt !== null && now - v.endedAt < RETEST
      && activeId != null && v.context.active?.pokemonId === activeId && v.context.seasonal?.dayKey === day);
    const outland = relevant.filter(v => v.context.area === 'outland');
    const minutes = outland.reduce((sum, v) => sum + v.activeMs / MINUTE, 0);
    const comparable = outland.some(v => v.drops.some(d => d.by === 'event' && values.has(d.itemId)));
    if (preferred) return this.describe(preferred, false);
    if (input.outland && minutes >= 30 && comparable) {
      return { objective: 'drops', title: 'Buscar loot na Outland', reason: 'A amostra de Outland contém drops com vendas recentes comparáveis em Gemas. Receita só entra quando a venda ocorrer.' };
    }
    return this.describe('shiny', false);
  }

  private describe(objective: 'drops' | 'shiny', trial: boolean): RmtDecision {
    if (objective === 'drops') return {
      objective, title: trial ? 'Medir loot na Outland' : 'Buscar loot na Outland',
      reason: trial ? 'Teste de até 30 minutos ativos numa hunt segura. O app pesquisa vendas em Gemas para os drops que observar.'
        : 'O estado do jogo indica um bônus de loot ativo. O Autopilot aproveita a janela enquanto ela durar.',
    };
    return {
      objective, title: trial ? 'Medir uma hunt de raros' : 'Caçar Pokémon raros para o Mercado',
      reason: trial ? 'O Autopilot compara abates em hunts elegíveis e consulta vendas comparáveis das capturas observadas.'
        : 'O Autopilot prioriza o volume de encontros em hunts elegíveis e reavalia com o próximo evento ou amostra.',
    };
  }
}
