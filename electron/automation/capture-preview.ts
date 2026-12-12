import type { Dict } from '../pokeidle/protocol';
import type { HuntSpecies } from './pokedex';
import { stockOf, type CaptureRules, type ShopEntry } from './shop';
import { chanceIn, decideBall, type BallTarget } from './supply-brain';

export function speciesRate(species: HuntSpecies[], id: number, kills: number): number | null {
  if (!(kills > 0) || !Number.isFinite(kills)) return null;
  const target = species.find(s => s.pokeId === id);
  if (!target) return null;
  if (species.length === 1) return kills;
  if (species.some(s => !(s.points > 0))) return null;
  return kills * target.points / species.reduce((sum, s) => sum + s.points, 0);
}

/** Inventory-only scenario. No pinning, requests or assumptions about future purchases. */
export function previewCapture(shop: ShopEntry[], state: Dict, target: BallTarget, rules: CaptureRules) {
  const available = shop.filter(e => e.category === 'ball' && stockOf(state, e) > 0);
  const ball = decideBall(available, state, target, rules);
  if (!ball) return null;
  const bodies = target.corpsesPerHour && target.windowMinutes ? target.corpsesPerHour * target.windowMinutes / 60 : null;
  const attempts = bodies === null ? null : Math.min(ball.stock, bodies);
  return { ...ball, attempts, windowChance: attempts === null ? null : chanceIn(ball.chance, attempts) };
}
