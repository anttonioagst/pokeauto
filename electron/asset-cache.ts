import fs from 'node:fs';
import path from 'node:path';

// Limite do cache de imagens/JSON do jogo (userData/asset-cache). Cada entrada é `<sha1>.bin` + `<sha1>.json`.
// Sem limite, ele só crescia. Acima do teto, apaga as menos usadas (LRU) até ficar em 80% do teto.

export const ASSET_CACHE_MAX_BYTES = 150 * 1024 * 1024;
export const ASSET_CACHE_MAX_ENTRIES = 5_000;
/** Depois de passar do teto, limpa até esta fração (folga para não limpar a cada gravação). */
export const ASSET_CACHE_TARGET = 0.8;
/** Restos de gravação interrompida (`.bin.tmp`) mais velhos que isso são apagados. */
const TMP_MAX_AGE_MS = 10 * 60_000;

export interface PruneResult { entries: number; bytes: number; removed: number; freedBytes: number }

/**
 * Último uso de cada entrada nesta sessão (ms). Entre sessões vale o mtime do `.bin`, que é tocado no primeiro
 * uso de cada entrada (uma vez por sessão, sem custo por requisição).
 */
export class AssetUsage {
  private used = new Map<string, number>();

  constructor(private now: () => number = Date.now) {}

  /** Marca uso; devolve true na primeira vez da sessão (hora de tocar o mtime do arquivo). */
  touch(key: string): boolean {
    const first = !this.used.has(key);
    this.used.set(key, this.now());
    return first;
  }

  lastUse(key: string): number | undefined { return this.used.get(key); }
  forget(key: string): void { this.used.delete(key); }
}

/** Apaga as entradas menos usadas se o cache passou de `maxBytes` ou `maxEntries`. */
export function pruneAssetCache(
  dir: string,
  usage: AssetUsage | null,
  opts: { maxBytes?: number; maxEntries?: number; target?: number; now?: number } = {},
): PruneResult {
  const maxBytes = opts.maxBytes ?? ASSET_CACHE_MAX_BYTES;
  const maxEntries = opts.maxEntries ?? ASSET_CACHE_MAX_ENTRIES;
  const target = opts.target ?? ASSET_CACHE_TARGET;
  const now = opts.now ?? Date.now();
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return { entries: 0, bytes: 0, removed: 0, freedBytes: 0 }; }

  const entries = new Map<string, { bytes: number; last: number }>();
  const rm = (f: string) => { try { fs.unlinkSync(path.join(dir, f)); } catch { /* já foi */ } };
  for (const name of names) {
    const full = path.join(dir, name);
    let st: fs.Stats;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    if (name.endsWith('.tmp')) { if (now - st.mtimeMs > TMP_MAX_AGE_MS) rm(name); continue; }
    const m = /^([0-9a-f]{40})\.(bin|json)$/.exec(name);
    if (!m) continue;
    const e = entries.get(m[1]) ?? { bytes: 0, last: 0 };
    e.bytes += st.size;
    if (m[2] === 'bin') e.last = Math.max(e.last, st.mtimeMs);
    entries.set(m[1], e);
  }
  for (const [key, e] of entries) {
    const u = usage?.lastUse(key);
    if (u !== undefined) e.last = Math.max(e.last, u);
  }

  let bytes = 0;
  for (const e of entries.values()) bytes += e.bytes;
  const total = { entries: entries.size, bytes };
  if (bytes <= maxBytes && entries.size <= maxEntries) return { ...total, removed: 0, freedBytes: 0 };

  const goalBytes = maxBytes * target;
  const goalEntries = Math.floor(maxEntries * target);
  let count = entries.size;
  let removed = 0; let freed = 0;
  const oldest = [...entries].sort((a, b) => a[1].last - b[1].last);
  for (const [key, e] of oldest) {
    if (bytes <= goalBytes && count <= goalEntries) break;
    rm(`${key}.bin`); rm(`${key}.json`);
    usage?.forget(key);
    bytes -= e.bytes; freed += e.bytes; count--; removed++;
  }
  return { entries: count, bytes, removed, freedBytes: freed };
}
