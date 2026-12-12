import { describe, expect, it } from 'vitest';
import { BRANCH_DESTINATIONS, ancestorsOf, buildEvolutionIndex, evolutionIndex } from '../electron/automation/ancestry';
import { captureCaps } from '../electron/automation/capture-stage';
import { officialNota, pokemonNota, pokemonNotaInfo } from '../electron/automation/nota';
import { BRANCHED_EVOLUTION } from '../electron/automation/team-review';
import { captureGradeInfo } from '../electron/automation/grade';
import type { SpeciesInfo } from '../electron/autopilot/species';

const flat = (n: number) => ({ hp: n, atk: n, def: n, spAtk: n, spDef: n, speed: n });
const creature = (pokeId: number, base: number, evolvesToId?: number) => ({
  pokeId, evolvesToId, baseHp: base, baseAtk: base, baseDef: base, baseSpAtk: base, baseSpDef: base, baseSpeed: base,
});
const species = (pokeId: number, base: number): SpeciesInfo => ({
  pokeId, name: `#${pokeId}`, types: ['GRASS'], base: flat(base), huntLevel: 0, evolvesToId: null, evolveLevel: null, attacks: [],
});
// Oddish → Gloom → Vileplume pelo evolvesToId; Bellossom só pela tabela de ramificadas.
const CATALOG = { creatures: [creature(43, 100, 44), creature(44, 60, 45), creature(45, 40), creature(182, 40)] };
const PK = { ivs: { hp: 30, atk: 25, def: 20, spAtk: 28, spDef: 22, speed: 25 }, quality: 1.4, potencia: 2 };

describe('ancestralidade da nota', () => {
  it('evoluído pelo evolvesToId: piso do ancestral +0,1 por passo, também via pokemonNota', () => {
    const own = officialNota({ iv: 150, ivs: PK.ivs, qualidade: 1.4, potencia: 2, bases: flat(40) }).nota;
    const oddish = officialNota({ iv: 150, ivs: PK.ivs, qualidade: 1.4, potencia: 2, bases: flat(100) }).nota;
    const gloom = officialNota({ iv: 150, ivs: PK.ivs, qualidade: 1.4, potencia: 2, bases: flat(60) }).nota;
    expect(Math.max(oddish + 0.2, gloom + 0.1)).toBeGreaterThan(own); // o piso precisa mudar a nota neste cenário
    const index = buildEvolutionIndex(CATALOG);
    expect(ancestorsOf(index, 45).map(a => [a.pokeId, a.passos])).toEqual([[44, 1], [43, 2]]);
    const expected = Math.round(Math.min(10, Math.max(own, oddish + 0.2, gloom + 0.1)) * 1000) / 1000;
    expect(pokemonNotaInfo(PK, species(45, 40), null, index)).toEqual({ nota: expected, source: 'species', approximate: false });
    // Sem índice: nota própria e marcada como aproximação.
    expect(pokemonNotaInfo(PK, species(45, 40), null, null)).toEqual({ nota: own, source: 'species', approximate: true });
  });

  it('cadeia ramificada: Bellossom herda Gloom e Oddish, e o captureCaps registra o índice', () => {
    expect(evolutionIndex()).toBeNull();
    captureCaps(CATALOG);
    expect(evolutionIndex()).not.toBeNull();
    const bellossom = pokemonNota(PK, species(182, 40));
    const vileplume = pokemonNota(PK, species(45, 40));
    expect(bellossom).toBe(vileplume);
    expect(bellossom).toBeGreaterThan(officialNota({ iv: 150, ivs: PK.ivs, qualidade: 1.4, potencia: 2, bases: flat(40) }).nota);
    expect(captureGradeInfo(PK, species(182, 40))).toEqual({ grade: bellossom, approximate: false });
    expect(captureGradeInfo({ ...PK, nota: 4.2 }, null)).toEqual({ grade: 4.2, approximate: false });
  });

  it('sem catálogo usa pk.bases do card antes da régua de referência', () => {
    const card = pokemonNotaInfo({ ...PK, bases: { hp: 40, atk: 40, def: 40, spAtk: 40, spDef: 40, speed: 40 } }, null, [], null);
    expect(card).toMatchObject({ source: 'card', approximate: false });
    expect(card!.nota).toBe(pokemonNota(PK, species(999, 40), []));
    expect(pokemonNotaInfo(PK, null, null, null)).toMatchObject({ source: 'reference', approximate: true });
    expect(pokemonNotaInfo({ ...PK, bases: { hp: 40 } }, null, null, null)?.source).toBe('reference');
  });
});

describe('destinos ramificados', () => {
  it('mesma lista de espécies que team-review bloqueia para "Evoluir sozinho"', () => {
    expect(new Set(Object.keys(BRANCH_DESTINATIONS).map(Number))).toEqual(new Set(BRANCHED_EVOLUTION));
  });

  it('degrau de captura considera o destino ramificado que evolui de novo, e ignora destino fora do catálogo', () => {
    // Applin → Flapple pelo evolvesToId; Dipplin (1011) → Hydrapple (1019) só pela tabela.
    const base = [creature(840, 40, 841), creature(841, 80)];
    expect(captureCaps({ creatures: base }).get(840)).toBe(40);
    expect(captureCaps({ creatures: [...base, creature(1011, 60, 1019), creature(1019, 90)] }).get(840)).toBe(20);
    expect(captureCaps({ creatures: [creature(133, 55)] }).get(133)).toBe(100); // eeveelutions ausentes: Eevee sozinho
  });
});
