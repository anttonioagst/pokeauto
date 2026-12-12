import { nextDailyReset } from '../components/ObjectivesPanel';

/** Evento disparado depois de marcar um objetivo fora do painel; o painel recarrega a conta citada. */
export const OBJECTIVE_CHANGED_EVENT = 'pokeauto:objective-changed';

const DAY = 24 * 3_600_000;

/**
 * Marca o objetivo "Votar no IdleHub" como feito hoje para a conta, no mesmo armazenamento do ObjectivesPanel
 * (`pokeauto:objectives:v1:<conta>`, período = início do dia sazonal). Funciona com o painel fechado.
 * Com ele aberto, o painel precisa ouvir `OBJECTIVE_CHANGED_EVENT` (ver o resumo da entrega).
 */
export function markVoteObjective(accountId: string, now: number = Date.now()): void {
  const key = `pokeauto:objectives:v1:${accountId}`;
  const period = String(nextDailyReset(now) - DAY);
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null;
    const base = raw && typeof raw === 'object' ? raw : {};
    const cur = (base.daily ?? {}) as { period?: string; done?: unknown };
    const done = cur.period === period && Array.isArray(cur.done) ? cur.done.filter((x): x is string => typeof x === 'string') : [];
    if (!done.includes('vote')) done.push('vote');
    localStorage.setItem(key, JSON.stringify({ ...base, daily: { period, done } }));
  } catch { /* armazenamento indisponível: o voto segue contado na tela Votar */ }
  window.dispatchEvent(new CustomEvent(OBJECTIVE_CHANGED_EVENT, { detail: { accountId, taskId: 'vote' } }));
}
