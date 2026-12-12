// Utilidades de espera das janelas de live, sem dependência do Electron (testáveis no Node).

/** Rejeita com "tempo esgotado" se `p` não terminar em `ms`; o timer é cancelado assim que `p` termina. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('tempo esgotado')), ms); });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

interface OnceEmitter {
  once(event: string, fn: (...args: unknown[]) => void): unknown;
  removeListener(event: string, fn: (...args: unknown[]) => void): unknown;
}

/**
 * Resolve no primeiro dos eventos e tira o ouvinte dos demais. Com `once` solto para cada evento, o que não
 * disparou ficava pendurado no webContents e se acumulava a cada recarga.
 */
export function firstOf(emitter: OnceEmitter, events: string[]): Promise<string> {
  return new Promise((resolve) => {
    const handlers = events.map((ev) => {
      const fn = () => { for (const [e, h] of handlers) if (e !== ev) emitter.removeListener(e, h); resolve(ev); };
      return [ev, fn] as const;
    });
    for (const [ev, fn] of handlers) emitter.once(ev, fn);
  });
}
