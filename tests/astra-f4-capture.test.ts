import { expect, it } from 'vitest';
import { previewCapture, speciesRate } from '../electron/automation/capture-preview';
import { parseCaptureRules, parseShop } from '../electron/automation/shop';
import { EconomyManager } from '../electron/automation/economy';
import { SpendLedger } from '../electron/automation/ledger';
import { DEFAULT_ECONOMY, type SpendData } from '../shared/types';

it('limits mixed hunts by species share, stock and catalog rules', () => {
  const species = [{ pokeId: 1, name: 'A', points: 1 }, { pokeId: 2, name: 'B', points: 9 }];
  const shop = parseShop({ catalogoBolas: [1, 2, 255].map(catchRate => ({ id: catchRate, catchRate, compravel: true, priceGold: 1 })) });
  const rules = parseCaptureRules({ base: 0.01, porDegrau: { 100: 2 } });
  const rate = speciesRate(species, 1, 300);
  expect(rate).toBe(30);
  const preview = (balls: object, corpsesPerHour = rate) => previewCapture(shop, { balls }, { value: 'high', windowMinutes: 60, corpsesPerHour }, rules);
  expect(preview({ 2: 5 })?.windowChance).toBeCloseTo(1 - (1 - 0.014) ** 5, 9);
  expect(preview({ 255: 100 })).toMatchObject({ attempts: 30, windowChance: 1 });
  expect(preview({})).toBeNull();
  expect(preview({ 2: 5 }, speciesRate(species, 1, 0))?.windowChance).toBeNull();
  species[0].points = 0;
  expect(speciesRate(species, 1, 300)).toBeNull();
});

it('Economy sizes the ball for the species share of the target hunt, not every kill of the current one', () => {
  const now = Date.UTC(2026, 11, 10, 15, 0);
  let spend: SpendData | undefined;
  const eco = new EconomyManager({
    now: () => now + 15 * 60_000,
    estado: () => ({ gold: 400_000, balls: {}, items: {} }),
    catalogs: () => ({ catalogoBolas: [
      { id: 2, nome: 'Great Ball', catchRate: 2, priceGold: 20, compravel: true },
      { id: 3, nome: 'Super Ball', catchRate: 3, priceGold: 50, compravel: true },
      { id: 4, nome: 'Ultra Ball', catchRate: 4, priceGold: 130, compravel: true },
    ] }),
    config: () => ({ ...DEFAULT_ECONOMY, enabled: true }),
    send: () => ({ ok: true }), blockReason: () => null, noteSuccess() {},
    ledger: new SpendLedger(() => spend, d => { spend = d; }), log() {}, random: () => 0,
    captureCap: () => 20,
  });
  for (let i = 0; i < 150; i++) eco.onBattle({ t: 'batalha', ev: [{ k: 'morte', quem: 'selvagem' }] }); // 600 abates/h
  const ball = (corpsesPerHour?: number | null) => (eco.forProgression().ballFor as (t: object) => number | null)(
    { pokeId: 4, name: 'Charmander', huntLevel: 20, minutes: 30, ...(corpsesPerHour !== undefined && { corpsesPerHour }) });
  const all = ball();
  const share = ball(30);
  expect(all).not.toBeNull();
  expect(share).not.toBeNull();
  expect(share!).toBeGreaterThan(all!); // poucos corpos da espécie → bola mais forte
  expect(ball(null)).toBe(all); // fatia desconhecida: volta para a medição da hunt atual
});
