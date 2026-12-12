import fs from 'node:fs';
import path from 'node:path';

// O Chromium deixa o cache HTTP e o cache de código (V8) de cada partição crescer até uma fração do disco livre.
// Os players de live da Twitch e da Kick passaram de 1,8 GB cada. Limpar o cache não mexe em cookies nem em
// login: só faz a próxima carga baixar e compilar de novo os arquivos do site.

export const HTTP_CACHE_LIMIT = 512 * 1024 * 1024;
export const CODE_CACHE_LIMIT = 256 * 1024 * 1024;
export const CACHE_CHECK_MS = 6 * 3_600_000;

export interface CacheSizes { http: number; code: number }

export function cacheTrimPlan(sizes: CacheSizes, limits = { http: HTTP_CACHE_LIMIT, code: CODE_CACHE_LIMIT }): { http: boolean; code: boolean } {
  return { http: sizes.http > limits.http, code: sizes.code > limits.code };
}

/** Tamanho em bytes de uma pasta (recursivo, sem seguir links); 0 se não existe. */
export async function dirSize(dir: string): Promise<number> {
  let total = 0;
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) { try { total += (await fs.promises.stat(p)).size; } catch { /* sumiu no meio */ } }
  }
  return total;
}

/** A parte da Session do Electron que a limpeza usa (injetável nos testes). */
export interface CacheSession {
  getCacheSize(): Promise<number>;
  clearCache(): Promise<void>;
  clearCodeCaches(options: { urls?: string[] }): Promise<void>;
  storagePath: string | null;
}

export interface TrimResult { partition: string; http: number; code: number; clearedHttp: boolean; clearedCode: boolean }

/** Mede e limpa o que passou do limite. Nunca lança: erro numa partição não impede as outras. */
export async function trimCaches(sessions: { partition: string; session: CacheSession }[], limits?: { http: number; code: number }): Promise<TrimResult[]> {
  const out: TrimResult[] = [];
  for (const { partition, session } of sessions) {
    try {
      const http = await session.getCacheSize();
      const code = session.storagePath ? await dirSize(path.join(session.storagePath, 'Code Cache')) : 0;
      const plan = cacheTrimPlan({ http, code }, limits);
      if (plan.http) await session.clearCache();
      if (plan.code) await session.clearCodeCaches({});
      out.push({ partition, http, code, clearedHttp: plan.http, clearedCode: plan.code });
    } catch { /* partição indisponível: tenta na próxima rodada */ }
  }
  return out;
}
