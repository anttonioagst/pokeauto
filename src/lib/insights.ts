import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { BoostInfo, InsightsView } from '../../shared/insights';

export interface Reading<T> {
  data: T | null;
  at: number | null;
  failed: boolean;
}

export function useReading<T>(read: () => Promise<T>, everyMs: number, enabled = true) {
  const [result, setResult] = useState<Reading<T>>({ data: null, at: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: number;
    let deadline: number;
    async function pull() {
      try {
        const data = await Promise.race([Promise.resolve().then(read), new Promise<never>((_, reject) => {
          deadline = window.setTimeout(reject, 10_000);
        })]);
        if (alive) setResult({ data, at: Date.now(), failed: false });
      } catch {
        if (alive) setResult(last => ({ ...last, failed: true }));
      } finally {
        window.clearTimeout(deadline);
        if (alive) timer = window.setTimeout(pull, everyMs);
      }
    }
    void pull();
    return () => { alive = false; window.clearTimeout(timer); window.clearTimeout(deadline); };
  }, [read, everyMs, attempt, enabled]);
  return { ...result, retry };
}

const readInsights = async () => {
  const view = await window.pokeauto.insights.get();
  if (!view?.accounts) throw new Error('Missing account insights');
  return view;
};

export function currentInsights(view: InsightsView | null, accounts: { id: string }[], now = Date.now()) {
  const today = new Date(now).toDateString();
  return view && accounts.every(({ id }) => {
    const day = view.accounts[id]?.today;
    return day && new Date(day.since).toDateString() === today;
  }) ? view : null;
}

export const useInsightsReading = (enabled = true) => useReading(readInsights, 5_000, enabled);

// CatalogView gates the totals and supplies its exact reading to PokeIdleDetails.
export const InsightsContext = createContext<InsightsView | null>(null);
export function useInsights(): InsightsView | null {
  return useContext(InsightsContext);
}

/** "2 h 10 min", "45 min", "3 d 4 h". */
export function fmtLeft(ms: number): string {
  const min = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min`;
  return `${m} min`;
}

/** Quanto falta do bônus que acaba primeiro entre os da mesma chave (o que o jogador sente é o fim do último). */
export function boostEnd(boosts: BoostInfo[], key: BoostInfo['key']): number | null {
  const list = boosts.filter((b) => b.key === key);
  return list.length ? Math.max(...list.map((b) => b.until)) : null;
}

export const fmtGold = (n: number) => n.toLocaleString('pt-BR');
