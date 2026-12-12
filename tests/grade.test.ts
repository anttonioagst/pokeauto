import { describe, expect, it } from 'vitest';
import { captureGrade, meetsGrade } from '../electron/automation/grade';
import { parseCreatures } from '../electron/autopilot/species';

describe('nota da captura', () => {
  it('preserva a nota oficial, inclusive zero', () => {
    expect(captureGrade({ nota: 0, shiny: true })).toBe(0);
    expect(captureGrade({ nota: 3.5111 })).toBe(3.5111);
    expect(meetsGrade(7)).toBe(true);
    expect(meetsGrade(6.999)).toBe(false);
  });

  it('ignora dados inválidos e distingue nota desconhecida de zero', () => {
    expect(captureGrade({ nota: NaN, ivs: {} })).toBeNull();
    expect(meetsGrade(null, 0)).toBe(false);
    expect(meetsGrade(0, 0)).toBe(true);
  });

  it('sem nota do servidor usa a fórmula oficial do jogo (mesma escala da Calculadora)', () => {
    const [sp] = parseCreatures([{ pokeId: 1, type1: 'GRASS', baseHp: 45, baseAtk: 49, baseDef: 49, baseSpAtk: 65, baseSpDef: 65, baseSpeed: 45 }]);
    const ivs = { hp: 30, atk: 31, def: 28, spAtk: 20, spDef: 10, speed: 32 }; // IV vai de 1 a 32
    expect(captureGrade({ ivs, quality: 1.23, potencia: 2 }, sp)).toBe(2.269);
    expect(captureGrade({ ivs, quality: 1.23, potencia: 2, shiny: true }, sp)).toBe(6.15);
    expect(captureGrade({ ivs: { hp: 32, atk: 32, def: 32, spAtk: 32, spDef: 32, speed: 32 }, quality: 1.8, potencia: 5, shiny: true }, sp)).toBe(10);
    expect(captureGrade({ quality: 1.8, potencia: 5, shiny: true }, sp)).toBeNull(); // sem IVs não há nota
    expect(captureGrade({ ivs, quality: 1.23, potencia: 2, nota: 4.4 }, sp)).toBe(4.4);
  });
});
