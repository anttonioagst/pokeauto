import { expect, it } from 'vitest';
import { DEFAULT_SNIPER, type SpendData } from '../shared/types';
import { SpendLedger } from '../electron/automation/ledger';
import { RotomSniper } from '../electron/automation/sniper';

it.each(['disabled', 'removed', 'price', 'mode', 'expired', 'quantity', 'reserve'])('discards a stale quote after %s', change => {
  let now = 1000;
  let spend: SpendData | undefined;
  const cfg = { ...DEFAULT_SNIPER, enabled: true, dryRun: change === 'mode', targets: [{ itemId: '5', maxPrice: 200, maxQty: 6 }] };
  const sent: unknown[] = [];
  const sniper = new RotomSniper({
    now: () => now, config: () => cfg, random: () => 0, gold: () => 1_000_000,
    ledger: new SpendLedger(() => spend, d => { spend = d; }),
    blockReason: () => null, noteSuccess() {}, log() {}, tradable: () => null, itemName: String,
    send: m => { sent.push(m.t); return { ok: true }; },
  });
  sniper.tick();
  now += 60_000;
  sniper.tick();
  if (change === 'disabled') cfg.enabled = false;
  if (change === 'removed') cfg.targets = [];
  if (change === 'price') cfg.targets[0].maxPrice = 150;
  if (change === 'quantity') cfg.targets[0].maxQty = 1;
  if (change === 'mode') cfg.dryRun = false;
  if (change === 'expired') now += 60_000;
  if (change === 'reserve') cfg.minGoldReserve++;
  sniper.onMessage({ t: 'market', aba: 'cotacaoLote', seq: 1, tipo: 'item', moeda: 'gold', itemId: 5, disponivel: 3, faixas: [{ qtd: 3, preco: 100 }] });
  expect(sent).toEqual(['market.cotarLote']);
  expect(sniper.status).toContain('descartada');
});
