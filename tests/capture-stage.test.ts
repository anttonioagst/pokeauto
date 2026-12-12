import { describe, expect, it } from 'vitest';
import { CAPTURE_CAP_MAX, captureCaps } from '../electron/automation/capture-stage';

describe('degrau de captura (teto-captura.mjs do jogo)', () => {
  it('escada pelo tamanho da linhagem e pelo estágio', () => {
    const caps = captureCaps(
      { creatures: [
        { pokeId: 4, evolvesToId: 5 }, { pokeId: 5, evolvesToId: 6 }, { pokeId: 6, evolvesToId: 0 }, // 3 elos: 20/40/100
        { pokeId: 19, evolvesToId: 20 }, { pokeId: 20 }, // 2 elos: 40/100
        { pokeId: 128 }, // sozinho: 100
      ] },
      // catálogo extra (creatures-novos) entra na mesma linhagem: Pichu → Pikachu → Raichu
      [{ pokeId: 172, evolvesToId: 25 }, { pokeId: 25, evolvesToId: 26 }, { pokeId: 26 }],
    );
    expect([4, 5, 6].map((id) => caps.get(id))).toEqual([20, 40, 100]);
    expect([19, 20].map((id) => caps.get(id))).toEqual([40, 100]);
    expect(caps.get(128)).toBe(CAPTURE_CAP_MAX);
    expect([172, 25, 26].map((id) => caps.get(id))).toEqual([20, 40, 100]);
  });

  it('linhagem de 4 usa 20/40/70/100 e lixo no catálogo é ignorado', () => {
    const caps = captureCaps({ creatures: [{ pokeId: 1, evolvesToId: 2 }, { pokeId: 2, evolvesToId: 3 }, { pokeId: 3, evolvesToId: 7 }, { pokeId: 7 }, null, { pokeId: 'x' }, { pokeId: 9, evolvesToId: 9 }] }, null);
    expect([1, 2, 3, 7].map((id) => caps.get(id))).toEqual([20, 40, 70, 100]);
    expect(caps.get(9)).toBe(100);
    expect(captureCaps(undefined).size).toBe(0);
  });
});
