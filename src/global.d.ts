import type { PokeautoApi } from '../shared/types';

declare global {
  interface Window { pokeauto: PokeautoApi }
}
export {};
