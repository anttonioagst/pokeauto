import { describe, expect, it } from 'vitest';
import { emptyEstado, mergeEstado } from '../electron/pokeidle/protocol';
import { DEFAULT_TRAINER_LOOKTYPE, DEFAULT_VISUAL, packVisual, readTrainerCard, readTrainerLook, sameLook } from '../electron/pokeidle/trainer';

describe('trainer card', () => {
  it('packs the outfit colors like the game (array or object, invalid → default)', () => {
    expect(packVisual([1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
    expect(packVisual({ cabeca: 10, corpo: 999, pernas: -1, pes: '7' })).toEqual([10, DEFAULT_VISUAL[1], DEFAULT_VISUAL[2], 7]);
    expect(packVisual(undefined)).toEqual(DEFAULT_VISUAL);
  });

  it('reads the portrait from estado.loja, with the default trainer looktype', () => {
    expect(readTrainerLook(emptyEstado())).toBeNull();
    const e = mergeEstado(emptyEstado(), { loja: { visual: { cabeca: 1, corpo: 2, pernas: 3, pes: 4 } } });
    expect(readTrainerLook(e)).toEqual({ looktype: DEFAULT_TRAINER_LOOKTYPE, visual: [1, 2, 3, 4] });
    const f = mergeEstado(emptyEstado(), { loja: { looktype: 200, visual: [5, 6, 7, 8] } });
    expect(readTrainerLook(f)).toEqual({ looktype: 200, visual: [5, 6, 7, 8] });
    expect(sameLook(readTrainerLook(f), { looktype: 200, visual: [5, 6, 7, 8] })).toBe(true);
    expect(sameLook(readTrainerLook(f), null)).toBe(false);
  });

  it('reads level progress and the active pokemon', () => {
    const e = mergeEstado(emptyEstado(), {
      cheio: true, level: 21, xp: 1500, xpNivel: 1000, xpProximo: 3000, activeId: 7, loja: {},
      pokemons: [{ id: 7, name: 'Charmander', level: 21, looktype: 4, shiny: false }, { id: 8, name: 'Metapod', level: 10 }],
    });
    expect(readTrainerCard(e)).toEqual({ xp: { into: 500, span: 2000 }, active: { name: 'Charmander', level: 21, looktype: 4, shiny: false } });
    expect(readTrainerCard(emptyEstado())).toBeNull();
  });
});
