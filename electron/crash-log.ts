// Erros não tratados do processo principal. Sem ouvinte, o Electron abre uma caixa modal "A JavaScript error
// occurred in the main process" e a automação fica parada atrás dela até alguém clicar. Aqui o erro vai para o
// events.ndjson (tipo `main_error`) e o app segue; a caixa nunca aparece.

export type ErrorKind = 'uncaughtException' | 'unhandledRejection';

const MAX_PER_MINUTE = 20;

export function redact(text: string): string {
  return text
    .replace(/https?:\/\/[^\s"']+\/(?:api\/(?:v\d+\/)?)?webhooks\/[^\s"']+/gi, '[webhook]')
    .replace(/\bBearer\s+[^\s"',]+/gi, 'Bearer [redacted]')
    .replace(/(["']?(?:[\w-]*token|authorization|cookie|password|secret|webhookUrl|sessionKey)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s&,;]+)/gi, '$1[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jwt]');
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return redact(err.stack ?? `${err.name}: ${err.message}`).slice(0, 1500);
  try { return redact(String(typeof err === 'object' ? JSON.stringify(err) : err)).slice(0, 1500); } catch { return 'erro sem descrição'; }
}

/**
 * Registrador com teto: no máximo 20 erros por minuto (um laço de erro não enche o disco) e o mesmo erro
 * repetido vira um contador em vez de uma linha nova a cada vez.
 */
export function createErrorLogger(log: (type: string, data: Record<string, unknown>) => void, now: () => number = Date.now): (kind: ErrorKind, err: unknown) => void {
  let windowStart = 0;
  let count = 0;
  let suppressed = 0;
  let last = '';
  let repeats = 0;
  return (kind, err) => {
    const t = now();
    if (t - windowStart >= 60_000) {
      if (suppressed > 0) log('main_error', { kind: 'suppressed', count: suppressed });
      windowStart = t; count = 0; suppressed = 0;
    }
    const error = describeError(err);
    const key = `${kind}|${error}`;
    if (key === last) { repeats++; if (repeats % 50 !== 0) return; }
    else { last = key; repeats = 0; }
    if (count >= MAX_PER_MINUTE) { suppressed++; return; }
    count++;
    try { log('main_error', { kind, error, ...(repeats ? { repeats } : {}) }); } catch { /* log nunca derruba o app */ }
  };
}
