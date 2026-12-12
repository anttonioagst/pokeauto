import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bestLotPerCurrency, checkBudget, compareLots, filterByBudget, lotForQty } from '../shared/farm-scenarios';
import { lot, makeBossNoOdds } from './farm-f1-fixtures';

describe('F5 · cenários locais (renderer)', () => {
  it('orçamento por moeda: cabe, zero, incompatível, desconhecido, acima e grátis', () => {
    expect(checkBudget({ gold: 10 }, { gold: 10 }).fit).toBe('fits');
    expect(checkBudget({ gold: 10 }, { gold: 0 }).fit).toBe('budget-zero');
    expect(checkBudget({ orb: 10 }, { gold: 1_000 })).toMatchObject({ fit: 'mixed-currency', currencies: ['orb'] });
    expect(checkBudget({ gold: null }, { gold: 1_000 }).fit).toBe('unknown-cost');
    expect(checkBudget({ gold: 11 }, { gold: 10 }).fit).toBe('over-budget');
    expect(checkBudget({}, {}).fit).toBe('free');
    expect(checkBudget({ gold: 0 }, { gold: 0 }).fit).toBe('fits');
    // Moedas não se somam: 5 Coins + 5 Gemas num orçamento de 10 Coins não cabe.
    expect(checkBudget({ gold: 5, orb: 5 }, { gold: 10 }).fit).toBe('mixed-currency');
    expect(checkBudget({ gold: 4 }, { gold: 10 }).remaining).toEqual({ gold: 6 });
  });

  it('filtra mantendo ordem e motivo', () => {
    const items = [{ id: 'a', cost: { gold: 1 } }, { id: 'b', cost: { orb: 1 } }, { id: 'c', cost: {} }];
    const r = filterByBudget(items, { gold: 5 });
    expect(r.within.map((i) => i.id)).toEqual(['a', 'c']);
    expect(r.excluded.map((e) => [e.item.id, e.check.fit])).toEqual([['b', 'mixed-currency']]);
  });

  it('lote exato, sem extrapolar de outro lote', () => {
    const opts = makeBossNoOdds().sellOptions;
    expect(lotForQty(opts, 2)!.net.gold).toBe(108_000);
    expect(lotForQty(opts, 3)).toBeNull();
    expect(lotForQty(opts, 0)).toBeNull();
  });

  it('compara lotes numa moeda só e escolhe o melhor por moeda', () => {
    const a = lot(1, { gold: 55_000, orb: 900 });
    const b = lot(2, { gold: 108_000, orb: null }, { gold: 500 });
    expect(compareLots(a, b, 'gold')).toEqual({ status: 'ok', currency: 'gold', better: 'b', diff: -53_000 });
    expect(compareLots(a, b, 'orb')).toEqual({ status: 'unknown', currency: 'orb', reason: 'b-unknown' });
    const best = bestLotPerCurrency([a, b], { gold: 1_000 });
    expect(best.gold!.qty).toBe(2);
    expect(best.orb!.qty).toBe(1);
    expect(best.diamonds).toBeUndefined();
    expect(bestLotPerCurrency([a, b], { gold: 100 }).gold!.qty).toBe(1);
  });
});

describe('F5 · fronteiras de import', () => {
  const root = path.resolve(__dirname, '..');
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
  const imports = (src: string) => [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);

  it('shared/farm-scenarios só depende de ./farm (seguro no renderer)', () => {
    expect(imports(read('shared/farm-scenarios.ts'))).toEqual(['./farm']);
  });

  it('F5 não importa Electron, rede, runtime nem módulos de outras fases em andamento', () => {
    const dirs = ['electron/farm/projections', 'electron/farm/advice'];
    const allowed = /^(\.\/|\.\.\/projections\/common$|\.\.\/\.\.\/\.\.\/shared\/(farm|farm-scenarios)$|\.\.\/\.\.\/automation\/game-rules$)/;
    for (const d of dirs) {
      for (const f of fs.readdirSync(path.join(root, d))) {
        const src = read(`${d}/${f}`);
        for (const imp of imports(src)) expect(imp, `${d}/${f} → ${imp}`).toMatch(allowed);
        // Consultivo: nenhum envio de comando ao jogo.
        expect(src).not.toMatch(/\.send\(|hunt\.select|ipcRenderer|ipcMain|WebSocket/);
      }
    }
  });
});
