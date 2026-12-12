// Eventos do events.ndjson que a tela Atividade mostra (histórico que sobrevive a reinícios).

export type ActivityFileType =
  | 'alert' | 'decision' | 'levelup'
  | 'lives_redeem' | 'lives_redeem_fail' | 'lives_note' | 'lives_officials'
  | 'automation_pause';

export const ACTIVITY_FILE_TYPES: readonly ActivityFileType[] = [
  'alert', 'decision', 'levelup', 'lives_redeem', 'lives_redeem_fail', 'lives_note', 'lives_officials', 'automation_pause',
];

/** Uma linha do log, já filtrada; os campos extras dependem do tipo (ver electron/main.ts e lives/manager.ts). */
export interface ActivityFileEvent {
  ts: number;
  type: ActivityFileType;
  account?: string;
  kind?: string;
  message?: string;
  platform?: string;
  channel?: string;
  reward?: string;
  rewardType?: string;
  manual?: boolean;
  cost?: number;
  text?: string;
  error?: string;
  count?: number;
  from?: number;
  to?: number;
  paused?: boolean;
  scope?: string;
  /** Porquê do resgate automático inteligente (lives_redeem). */
  why?: string;
}

/** Converte linhas NDJSON em eventos conhecidos, do mais antigo ao mais novo; ignora o resto. */
export function parseActivityLines(raw: string, since: number, limit: number): ActivityFileEvent[] {
  const out: ActivityFileEvent[] = [];
  const allowed = new Set<string>(ACTIVITY_FILE_TYPES);
  for (const line of raw.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (typeof o.ts !== 'number' || o.ts < since || typeof o.type !== 'string') continue;
    // Older payloads overwrote the event type with the bonus name.
    if (['xp', 'captura', 'shiny'].includes(o.type)
      && (o.platform === 'twitch' || o.platform === 'kick')
      && typeof o.channel === 'string' && o.channel.trim()
      && typeof o.reward === 'string' && o.reward.trim()
      && typeof o.cost === 'number' && Number.isSafeInteger(o.cost) && o.cost > 0) {
      o.rewardType = o.type;
      o.type = 'lives_redeem';
    }
    if (typeof o.type !== 'string' || !allowed.has(o.type)) continue;
    const ev: ActivityFileEvent = { ts: o.ts, type: o.type as ActivityFileType };
    for (const k of ['account', 'kind', 'message', 'platform', 'channel', 'reward', 'rewardType', 'text', 'error', 'scope', 'why'] as const) {
      if (typeof o[k] === 'string') ev[k] = (o[k] as string).slice(0, 500);
    }
    for (const k of ['cost', 'count', 'from', 'to'] as const) if (typeof o[k] === 'number') ev[k] = o[k] as number;
    if (typeof o.paused === 'boolean') ev.paused = o.paused;
    if (ev.type === 'lives_redeem') ev.manual = o.manual === true;
    out.push(ev);
  }
  return out.slice(-limit);
}
