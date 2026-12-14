import type { ActivityFileEvent } from '../../shared/activity';
import type { AlertKind, DecisionLog, Snapshot } from '../../shared/types';

// Junta alertas e decisões ao vivo (snapshot) com o histórico do events.ndjson e classifica cada acontecimento.

export type Cat = 'shiny' | 'drop' | 'level' | 'sale' | 'buy' | 'routine' | 'hunt' | 'lives' | 'message' | 'alert' | 'system';

/** Momentos bons: ganham destaque na lista. */
export const GOOD: ReadonlySet<Cat> = new Set<Cat>(['shiny', 'drop', 'level']);

export interface FeedRow {
  id: string;
  ts: number;
  cat: Cat;
  accountId: string | null;
  account: string | null;
  /** Texto principal, já sem prefixos técnicos. */
  text: string;
  /** Pokémon (shiny) ou item (drop) para buscar a imagem. */
  subject?: string;
  value?: number | null;
  detail?: string;
  delivered?: boolean | null;
  platform?: string;
  /** Quantos eventos iguais seguidos esta linha representa. */
  count: number;
  routineDone?: boolean;
  levels?: { from: number; to: number };
}

const ALERT_CAT: Record<AlertKind, Cat> = {
  no_items: 'alert', outbid: 'alert', high_grade: 'alert', disconnected: 'alert',
  shiny: 'shiny', shiny_seen: 'shiny', drop_raro: 'drop', sale: 'sale', pm: 'message', wipe: 'alert', stalled: 'alert', session_taken: 'alert',
};

function decisionCat(kind: DecisionLog['kind'] | string, message: string): Cat {
  switch (kind) {
    case 'switch': case 'benchmark': case 'lock': case 'outland': return 'hunt';
    case 'quarantine': case 'warn': return 'alert';
    case 'restock': return 'buy';
    case 'auto': return /^(Rotina|Feito):/.test(message) ? 'routine' : 'system';
    default: return /^(Rotina|Feito):/.test(message) ? 'routine' : 'system';
  }
}

/** `sale` chega como "descrição (+valor)": separa o valor para mostrar como moeda. */
export function splitSale(message: string): { text: string; value: number | null } {
  const m = /^(.*?)\s*\(\+(\d[\d.,]*)\)\s*$/.exec(message);
  if (!m) return { text: message, value: null };
  const value = Number(m[2].replace(/[.,]/g, ''));
  return { text: m[1] || message, value: Number.isFinite(value) ? value : null };
}

/** Linguagem técnica do log ("hunt.select → x") vira frase curta. */
export function tidy(text: string): string {
  return text
    .replace(/^hunt\.select → /, 'Hunt: ')
    .replace(/^outland\.tier → /, 'Outland, degrau ')
    .replace(/^shop\.buy /, 'Comprou na loja ')
    .replace(/^Sniper: market\.comprarLote /, 'Sniper comprando ')
    .replace(/\*\*(.+?)\*\*/g, '$1');
}

function alertRow(kind: AlertKind, ts: number, accountId: string | null, account: string | null, message: string, delivered?: boolean | null): FeedRow {
  const cat = ALERT_CAT[kind] ?? 'alert';
  const row: FeedRow = { id: '', ts, cat, accountId, account, text: tidy(message), delivered, count: 1 };
  if (cat === 'sale') { const s = splitSale(message); row.text = s.text; row.value = s.value; }
  if (cat === 'shiny') { row.subject = message.trim(); row.text = `${message.trim()} shiny capturado`; }
  if (cat === 'drop') { row.subject = message.trim(); row.text = message.trim(); }
  if (kind === 'wipe') row.text = `Time caiu: ${message}`;
  return row;
}

function decisionRow(kind: string, ts: number, accountId: string | null, account: string | null, message: string): FeedRow {
  const cat = decisionCat(kind, message);
  const row: FeedRow = { id: '', ts, cat, accountId, account, text: tidy(message), count: 1 };
  if (cat === 'routine') {
    row.routineDone = message.startsWith('Feito:');
    row.text = message.replace(/^(Rotina|Feito):\s*/, '');
    if (row.routineDone) row.detail = 'feita';
  }
  return row;
}

const PLATFORM: Record<string, string> = { twitch: 'Twitch', kick: 'Kick' };

function fileRow(e: ActivityFileEvent, labels: Record<string, string>): FeedRow | null {
  const accountId = e.account ?? null;
  const account = accountId ? (labels[accountId] ?? 'Conta removida') : null;
  const plat = e.platform ? (PLATFORM[e.platform] ?? e.platform) : '';
  switch (e.type) {
    case 'alert': return e.kind && e.message != null ? alertRow(e.kind as AlertKind, e.ts, accountId, account, e.message) : null;
    case 'decision': return e.kind && e.message != null ? decisionRow(e.kind, e.ts, accountId, account, e.message) : null;
    case 'levelup':
      if (e.from == null || e.to == null) return null;
      return { id: '', ts: e.ts, cat: 'level', accountId, account, text: `Nível ${e.to.toLocaleString('pt-BR')}`, levels: { from: e.from, to: e.to }, count: 1 };
    case 'lives_redeem':
      return { id: '', ts: e.ts, cat: 'lives', accountId: null, account: null, platform: e.platform, text: `Resgatou ${e.reward ?? 'bônus'}${e.channel ? ` no canal ${e.channel}` : ''}${e.why ? `: ${e.why}` : ''}`, detail: e.cost ? `${e.cost.toLocaleString('pt-BR')} pontos` : plat, count: 1 };
    case 'lives_redeem_fail':
      return { id: '', ts: e.ts, cat: 'alert', accountId: null, account: null, platform: e.platform, text: `Resgate falhou${e.channel ? ` no canal ${e.channel}` : ''}${e.error ? `: ${e.error}` : ''}`, detail: plat, count: 1 };
    case 'lives_note':
      return e.text ? { id: '', ts: e.ts, cat: 'lives', accountId: null, account: null, platform: e.platform, text: e.text, detail: plat, count: 1 } : null;
    case 'lives_officials':
      return { id: '', ts: e.ts, cat: 'lives', accountId: null, account: null, platform: e.platform, text: `Lista de canais oficiais da ${plat || 'live'} atualizada${e.count != null ? `: ${e.count}` : ''}`, count: 1 };
    case 'automation_pause':
      return { id: '', ts: e.ts, cat: 'system', accountId: null, account: null, text: e.paused ? 'Automação pausada em todas as contas' : 'Automação retomada', count: 1 };
    default: return null;
  }
}

/** Monta a lista do mais novo ao mais antigo; o que veio do arquivo e já está no snapshot entra uma vez só. */
export function buildFeed(snap: Pick<Snapshot, 'alerts' | 'accounts'>, fileEvents: ActivityFileEvent[]): FeedRow[] {
  const labels = Object.fromEntries(snap.accounts.map((a) => [a.id, a.label]));
  const live: FeedRow[] = [];
  const seen = new Map<string, number[]>();
  const mark = (key: string, ts: number) => { const l = seen.get(key); if (l) l.push(ts); else seen.set(key, [ts]); };

  for (const a of snap.alerts) {
    live.push(alertRow(a.kind, a.ts, a.accountId, a.label, a.message, a.delivered));
    mark(`alert|${a.accountId}|${a.kind}|${a.message}`, a.ts);
  }
  for (const acc of snap.accounts) for (const d of acc.decisions) {
    live.push(decisionRow(d.kind, d.ts, acc.id, acc.label, d.message));
    mark(`decision|${acc.id}|${d.kind}|${d.message}`, d.ts);
  }

  const out = [...live];
  for (const e of fileEvents) {
    if (e.type === 'alert' || e.type === 'decision') {
      const tss = seen.get(`${e.type}|${e.account}|${e.kind}|${e.message}`);
      if (tss?.some((t) => Math.abs(t - e.ts) < 2000)) continue;
    }
    const r = fileRow(e, labels);
    if (r) out.push(r);
  }
  out.sort((a, b) => b.ts - a.ts);
  out.forEach((r, i) => { r.id = `${r.ts}-${r.cat}-${i}`; });
  return out;
}

/**
 * Junta repetições seguidas da mesma conta: subidas de nível viram uma faixa ("120 → 125")
 * e mensagens idênticas viram uma linha com contagem.
 */
export function collapse(rows: FeedRow[], windowMs = 3_600_000): FeedRow[] {
  const out: FeedRow[] = [];
  for (const r of rows) {
    const prev = out[out.length - 1];
    const near = prev && prev.accountId === r.accountId && prev.cat === r.cat && prev.ts - r.ts < windowMs;
    if (near && r.cat === 'level' && prev.levels && r.levels) {
      prev.levels = { from: Math.min(prev.levels.from, r.levels.from), to: Math.max(prev.levels.to, r.levels.to) };
      prev.count += r.count;
      continue;
    }
    if (near && prev.text === r.text && !GOOD.has(r.cat)) { prev.count += r.count; continue; }
    out.push({ ...r, levels: r.levels ? { ...r.levels } : undefined });
  }
  return out;
}

export type Bucket = { key: string; label: string };

/** Faixa de tempo do evento: agora, última hora, hoje mais cedo, ontem ou a data. */
export function bucketOf(ts: number, now: number): Bucket {
  const age = now - ts;
  if (age < 10 * 60_000) return { key: 'now', label: 'Agora' };
  if (age < 60 * 60_000) return { key: 'hour', label: 'Na última hora' };
  const d = new Date(ts);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return { key: 'today', label: 'Hoje, mais cedo' };
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return { key: 'yesterday', label: 'Ontem' };
  const label = d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
  return { key: d.toDateString(), label: label.charAt(0).toUpperCase() + label.slice(1) };
}

/** "agora", "há 5 min" na última hora; depois a hora do relógio. */
export function rowTime(ts: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export const isToday = (ts: number, now: number) => new Date(ts).toDateString() === new Date(now).toDateString();
