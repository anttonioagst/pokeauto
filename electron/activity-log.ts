import fs from 'node:fs';
import { parseActivityLines, type ActivityFileEvent } from '../shared/activity';

// Lê o fim do events.ndjson para a tela Atividade e registra subidas de nível (o jogo não manda evento próprio
// que chegue ao renderer; comparar o nível a cada 30 s basta e custa nada).

const TAIL_BYTES = 1024 * 1024;
const WINDOW_MS = 7 * 86_400_000;
const MAX_EVENTS = 800;

export async function readActivity(file: string, now = Date.now()): Promise<ActivityFileEvent[]> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const { size } = await fh.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    if (bytesRead !== buf.length) throw new Error('Short read');
    let text = buf.toString('utf8');
    if (start > 0) {
      const first = text.indexOf('\n');
      if (first < 0) throw new Error('Truncated activity');
      text = text.slice(first + 1);
    }
    if (text.trim() && !text.split('\n').some(line => {
      try { return typeof JSON.parse(line)?.type === 'string'; } catch { return false; }
    })) throw new Error('Invalid activity');
    return parseActivityLines(text, now - WINDOW_MS, MAX_EVENTS);
  } catch (err) {
    // No file yet (fresh install, nothing logged) is an empty history, not a read failure.
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw new Error('Não foi possível ler o histórico de atividade.');
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/** Devolve uma função que, chamada com o nível atual de cada conta, registra só as subidas. */
export function createLevelWatch(log: (type: string, data: Record<string, unknown>) => void): (levels: { id: string; level: number }[]) => void {
  const last = new Map<string, number>();
  return (levels) => {
    for (const { id, level } of levels) {
      if (!Number.isFinite(level) || level <= 0) continue;
      const prev = last.get(id);
      last.set(id, level);
      if (prev !== undefined && level > prev) log('levelup', { account: id, from: prev, to: level });
    }
  };
}

export interface ActivityDeps {
  handle: (channel: string, fn: () => unknown) => void;
  file: string;
  log: (type: string, data: Record<string, unknown>) => void;
  levels: () => { id: string; level: number }[];
}

export function installActivity(deps: ActivityDeps): void {
  deps.handle('activity:events', () => readActivity(deps.file));
  const watch = createLevelWatch(deps.log);
  const tick = () => { try { watch(deps.levels()); } catch { /* estado ainda vazio */ } };
  tick();
  setInterval(tick, 30_000).unref();
}
