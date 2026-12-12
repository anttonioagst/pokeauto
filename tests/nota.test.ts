import { describe, expect, it } from 'vitest';
import {
  atendeNotaMercado, basesWithRefino, birthStatSum, faixaDaNota, ivsDeSoma, multPotencia, normalizeRefino, officialNota, pokemonNota, REF_BASE,
} from '../electron/automation/nota';
import { parseCreatures, type BaseStats, type SpeciesInfo } from '../electron/autopilot/species';
import kanto from './fixtures/kanto-species.json';

// Valores esperados calculados à mão por uma segunda implementação (Python), escrita a partir do texto de
// /shared/nota-pokemon.mjs do cliente v1.540.10 (NOTA_FORMULA_VERSAO 2). O módulo do jogo não é executado.
const species = parseCreatures(kanto);
const sp = (id: number) => species.find((s) => s.pokeId === id) as SpeciesInfo;
const withBase = (base: BaseStats): SpeciesInfo => ({ ...sp(1), pokeId: 9999, base });
const all = (n: number) => ({ hp: n, atk: n, def: n, spAtk: n, spDef: n, speed: n });
const MIX = { hp: 30, atk: 31, def: 28, spAtk: 20, spDef: 10, speed: 32 };
const CHARMANDER = { hp: 39, atk: 52, def: 43, spAtk: 60, spDef: 50, speed: 65 };
const BIG = { hp: 250, atk: 180, def: 160, spAtk: 150, spDef: 160, speed: 130 };

describe('nota oficial: fórmula do jogo', () => {
  it('bate com os exemplos calculados (espécies do catálogo e fichas variadas)', () => {
    const cases: [Record<string, unknown>, SpeciesInfo | null, number][] = [
      [{ ivs: all(16), quality: 1, potencia: 1 }, sp(1), 0.787],
      [{ ivs: MIX, quality: 1.23, potencia: 2 }, sp(1), 2.269],
      [{ ivs: MIX, quality: 1.23, potencia: 2, shiny: true }, sp(1), 6.15],
      [{ ivs: MIX, quality: 1.23, potencia: 2, refino: { atk: 20 } }, sp(1), 2.377],
      [{ ivs: all(32), quality: 1.8, potencia: 5 }, sp(1), 6.123],
      [{ ivs: MIX, quality: 1.5, potencia: 3 }, sp(10), 2.429],
      [{ ivs: MIX, quality: 1.1, potencia: 1 }, withBase(BIG), 2.249],
      [{ ivs: MIX, quality: 1.1, potencia: 4 }, withBase(BIG), 3.221],
      [{ ivs: all(32), quality: 1.5, potencia: 3 }, withBase(CHARMANDER), 3.439],
      [{ ivs: MIX, quality: 1.5, potencia: 3 }, withBase(CHARMANDER), 3.003],
      // sem espécie: régua de referência (bases 80) e IVs espalhados pela soma
      [{ iv: 100, quality: 1.5, potencia: 3, shiny: true }, null, 6.735],
    ];
    for (const [pk, s, want] of cases) expect(pokemonNota(pk, s)).toBe(want);
  });

  it('o pior pokémon da espécie tira 0 e o melhor tira 10', () => {
    for (const s of species.slice(0, 30)) {
      expect(pokemonNota({ ivs: all(1), quality: 0.8, potencia: 1 }, s)).toBe(0);
      expect(pokemonNota({ ivs: all(32), quality: 1.8, potencia: 5, shiny: true }, s)).toBe(10);
    }
  });

  it('cada eixo só sobe a nota: IV, qualidade, potência, shiny e refino', () => {
    const base = { ivs: MIX, quality: 1.2, potencia: 2 };
    const g = pokemonNota(base, sp(1)) as number;
    expect(pokemonNota({ ...base, ivs: all(32) }, sp(1))).toBeGreaterThan(g);
    expect(pokemonNota({ ...base, quality: 1.6 }, sp(1))).toBeGreaterThan(g);
    expect(pokemonNota({ ...base, potencia: 4 }, sp(1))).toBeGreaterThan(g);
    expect(pokemonNota({ ...base, shiny: true }, sp(1))).toBeGreaterThan(g);
    expect(pokemonNota({ ...base, refino: '{"spAtk":30}' }, sp(1))).toBeGreaterThan(g);
    expect(pokemonNota({ ...base, refino: { speed: 50 } }, sp(1))).toBe(g); // Speed não refina
  });

  it('aceita iv/ivTotal no lugar dos IVs, "qualidade" no lugar de quality, e limita entradas fora da faixa', () => {
    const viaIvs = pokemonNota({ ivs: ivsDeSoma(100), quality: 1.5, potencia: 3, shiny: true }, null);
    expect(pokemonNota({ ivTotal: 100, qualidade: 1.5, potencia: 3, shiny: true }, null)).toBe(viaIvs);
    expect(pokemonNota({ ivs: MIX, quality: 9, potencia: 99 }, sp(1))).toBe(pokemonNota({ ivs: MIX, quality: 1.8, potencia: 5 }, sp(1)));
  });

  it('sem IVs não há nota', () => {
    expect(pokemonNota({ quality: 1.7, potencia: 5, shiny: true }, sp(1))).toBeNull();
    expect(pokemonNota({ ivs: {}, quality: 1.7 }, sp(1))).toBeNull();
    expect(pokemonNota({ iv: 'x' }, sp(1))).toBeNull();
  });

  it('ancestrais: a evolução nunca fica abaixo do ancestral + 0,1 por passo', () => {
    const args = { iv: 120, ivs: MIX, qualidade: 1.2, potencia: 2, bases: sp(10).base };
    const own = officialNota(args).nota;
    const anc = officialNota({ ...args, bases: sp(1).base }).nota;
    expect(anc).toBeGreaterThan(own);
    expect(officialNota({ ...args, basesAncestrais: [{ bases: sp(1).base, passos: 2 }] }).nota).toBeCloseTo(anc + 0.2, 9);
    expect(officialNota({ ...args, basesAncestrais: [{ bases: sp(10).base }] }).nota).toBe(Math.max(own, Math.round((own + 0.1) * 1000) / 1000));
  });
});

describe('nota oficial: peças da fórmula', () => {
  it('soma de nascimento, potência e IVs espalhados', () => {
    expect(birthStatSum({ iv: 6, qualidade: 0.8, potencia: 1, bases: REF_BASE })).toBe(408);
    expect(birthStatSum({ iv: 192, qualidade: 1.8, potencia: 5, shiny: true, bases: REF_BASE })).toBe(8552);
    expect([1, 2, 3, 4, 5].map(multPotencia)).toEqual([1, 1.05, 1.1, 1.25, 2]);
    expect(ivsDeSoma(100)).toEqual({ hp: 17, atk: 17, def: 17, spAtk: 17, spDef: 16, speed: 16 });
    expect(ivsDeSoma(999)).toEqual(all(32));
  });

  it('refino: inteiros até 9999, texto JSON aceito, Speed fica de fora', () => {
    expect(normalizeRefino('{"hp":2.9,"atk":-3,"speed":40}')).toEqual({ hp: 2, atk: 0, def: 0, spAtk: 0, spDef: 0 });
    expect(normalizeRefino('lixo')).toEqual({ hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0 });
    expect(basesWithRefino(REF_BASE, { def: 1e9, speed: 5 })).toEqual({ ...REF_BASE, def: 80 + 9999 });
  });

  it('faixas da Calculadora: nota no limite fica na faixa de baixo', () => {
    expect(faixaDaNota(0)).toBe('extremamente-fraco');
    expect(faixaDaNota(1)).toBe('extremamente-fraco');
    expect(faixaDaNota(1.001)).toBe('fraco');
    expect(faixaDaNota(7)).toBe('poderoso');
    expect(faixaDaNota(10)).toBe('divino');
    expect(faixaDaNota(NaN)).toBe('extremamente-fraco');
  });

  it('Mercado aceita nota 3,5 com folga de arredondamento', () => {
    expect(atendeNotaMercado(3.5)).toBe(true);
    expect(atendeNotaMercado(3.4999999999)).toBe(true);
    expect(atendeNotaMercado(3.499)).toBe(false);
    expect(atendeNotaMercado(null)).toBe(false);
  });
});
