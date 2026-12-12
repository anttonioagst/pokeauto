// Medição por visita (F2): eventos locais que o contrato de F1 ainda não tem e constantes da medição.
//
// O contrato (shared/farm.ts) é congelado. Dois fatos que a medição precisa não cabem em FarmEvent:
//  - uso de bola/cura/revive (o custo sai deles, pelo callback de F3, sem cobrar duas vezes);
//  - contadores do estado (sv/sc da Pokédex e XP do treinador), lidos só para delta e reancoragem.
// Ficam aqui como extensão local. Proposta de mudança no contrato: ver o relatório de F2.
import type { FarmEvent, FarmEventBase, ItemId } from '../../../shared/farm';

export type UseFamily = 'ball' | 'heal' | 'revive';

/** Um uso de consumível em combate (`{k:'bola'|'cura'|'revive'}`). */
export type FarmUseEvent = FarmEventBase & {
  kind: 'use';
  family: UseFamily;
  itemId: ItemId | null;
  qty: number;
  /** Bola comprovadamente lançada num alvo shiny. Só um adaptador com prova liga isso; o normalizador não infere. */
  shinyTarget?: boolean;
};

/** Total de um contador do estado. A medição usa o delta, nunca soma com o evento do mesmo fato. */
export type FarmCounterEvent = FarmEventBase & {
  kind: 'counter';
  counter: 'shiny-seen' | 'shiny-caught' | 'trainer-xp';
  total: number;
};

export type MeasurementEvent = FarmEvent | FarmUseEvent | FarmCounterEvent;

/** Mesmo valor de engine.ts (WIPE_DEDUP_MS): morte com wipe, evento wipe e Centro do mesmo nocaute contam uma vez. */
export const WIPE_DEDUP_MS = 20_000;
/** Sem evidência de combate por mais que isso, a leitura suspende (mesmo buraco de 60 s do engine). */
export const IDLE_GAP_MS = 60_000;
/** Abaixo disso a leitura é amostra curta: a taxa aparece rotulada, nunca extrapolada para 30/60 min. */
export const SHORT_SAMPLE_MS = 10 * 60_000;
/** `shiny.captura` e `capturado` shiny dentro disso são a mesma captura (dois sinais do mesmo fato). */
export const SHINY_PAIR_MS = 5_000;
/** Identidades lembradas para rejeitar replay (por conta). */
export const REPLAY_MEMORY = 4096;
/** Eventos sem visita compatível guardados só como contagem de diagnóstico. */
export const MAX_UNATTRIBUTED_NOTES = 32;

export const isMeasurementEvent = (e: unknown): e is MeasurementEvent =>
  typeof e === 'object' && e !== null && typeof (e as { kind?: unknown }).kind === 'string';
