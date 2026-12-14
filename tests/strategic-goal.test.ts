import { describe, expect, it } from 'vitest';
import { chooseStrategicGoal } from '../electron/autopilot/strategic-goal';
import { FX_ITEM, T0, makeDecision, makeFarmView, makePrices, makeProjections, makeRouteRow } from './farm-f1-fixtures';

type Input = Parameters<typeof chooseStrategicGoal>[0];
const online = (patch: Partial<Input> = {}): Input => ({
  active: true, mode: 'light', status: 'online', level: 163, huntSlug: 'test', hunts: [], ...patch,
});

describe('Próxima meta automática', () => {
  it('interpreta o marco de cada conta sem precisar cadastrar uma meta', () => {
    expect(chooseStrategicGoal(online({ level: 149 }), T0)?.title).toContain('150');
    expect(chooseStrategicGoal(online({ level: 150 }), T0)?.title).toContain('200');
    expect(chooseStrategicGoal(online({ level: 200 }), T0)?.title).toBe('Medir uma rota de loot para Gemas');
    expect(chooseStrategicGoal(online({ status: 'offline' }), T0)).toBeUndefined();
  });

  it('bloqueia a busca de raros quando o risco medido da hunt atual é alto', () => {
    const farm = makeFarmView();
    farm.decision = { ...makeDecision(), rows: [makeRouteRow(farm.current!.slug!, 100, { risk: 'high' })] };
    expect(chooseStrategicGoal(online({ farm }), T0)?.title).toBe('Estabilizar a hunt');
  });

  it('avança para um loot específico com projeção e vendas em Gemas e volta a XP se só houver preço em Gold', () => {
    const farm = makeFarmView();
    farm.current = { ...farm.current!, shortSample: false };
    farm.decision = { ...makeDecision(), rows: [makeRouteRow(farm.current.slug!, 100)] };
    const projection = makeProjections()[0];
    farm.projections = [{ ...projection, netPerHour: { orb: { ...projection.netPerHour.gold!, unit: 'orb/h' } } }];
    const base = makePrices()[0];
    const price = { ...base, sales: { ...base.sales, lastSaleAt: T0 } };
    farm.prices = [{ ...price, currency: 'orb' }];
    const account = online({ farm, recentDrops: [{ itemId: FX_ITEM.drop, name: 'Fragmento', qty: 2, ts: T0 }] });
    expect(chooseStrategicGoal(account, T0)?.title).toBe('Validar a venda de Fragmento em Gemas');
    farm.prices = [{ ...price, currency: 'gold' }];
    expect(chooseStrategicGoal(account, T0)?.title).toContain('200');
  });
});
