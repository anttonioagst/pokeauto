import type { SpeciesInfo } from '../autopilot/species';
import type { Dict } from '../pokeidle/protocol';
import { pokemonNota, pokemonNotaInfo } from './nota';

export const DEFAULT_MIN_GRADE = 7;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Nota que o servidor mandou, quando válida (0–10). */
export const serverGradeOf = (pk: Dict): number | null => (finite(pk.nota) && pk.nota >= 0 && pk.nota <= 10 ? pk.nota : null);

/**
 * Nota da captura na escala da Calculadora do jogo: a do servidor, senão a fórmula oficial (nota.ts) com os
 * IVs, qualidade, potência, shiny e stats-base da espécie. null = sem nota do servidor e sem IVs.
 */
export function captureGrade(pk: Dict, species?: SpeciesInfo | null): number | null {
  return serverGradeOf(pk) ?? pokemonNota(pk, species);
}

/** Igual a captureGrade, dizendo se a nota é aproximada (sem espécie ou sem a linhagem dela no catálogo). */
export function captureGradeInfo(pk: Dict, species?: SpeciesInfo | null): { grade: number | null; approximate: boolean } {
  const server = serverGradeOf(pk);
  if (server !== null) return { grade: server, approximate: false };
  const info = pokemonNotaInfo(pk, species);
  return { grade: info?.nota ?? null, approximate: info?.approximate ?? false };
}

export function meetsGrade(grade: number | null, minimum = DEFAULT_MIN_GRADE): grade is number {
  return grade !== null && grade >= (finite(minimum) ? Math.max(0, Math.min(10, minimum)) : DEFAULT_MIN_GRADE);
}
