// Dados derivados do snapshot para a casca (sidebar, barra de status, Início). Só leitura, sem inventar número.
import { useEffect, useState } from 'react';
import type { AccountView, ConnStatus, NavSection, Snapshot } from '../../shared/types';

export const isAccountOpen = (a: AccountView): boolean =>
  a.active && (a.mode === 'visual' || a.status === 'online' || a.status === 'connecting' || a.status === 'reconnecting');

const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
/** "0,9%" com vírgula decimal. */
export const fmtPct = (n: number) => `${nf1.format(n)}%`;
/** "640 MB" ou "24,0 GB" com vírgula decimal. */
export const fmtMem = (mb: number) => (mb >= 1024 ? `${nf1.format(mb / 1024)} GB` : `${Math.round(mb)} MB`);

// Campos que a Frente B pode acrescentar ao snapshot; lidos de forma opcional para não quebrar sem eles.
type ExtraMetrics = { cpuCores?: number; systemRamMb?: number };
type ExtraProcess = { accountId?: string };

export function systemExtras(snap: Snapshot): ExtraMetrics {
  const m = snap.systemMetrics as Snapshot['systemMetrics'] & ExtraMetrics;
  return { cpuCores: m.cpuCores, systemRamMb: m.systemRamMb };
}

/**
 * RAM real de uma conta: soma dos processos marcados com `accountId`. Sem essa marca,
 * só dá para afirmar quando há uma única conta aberta (todo o grupo "accounts" é dela).
 */
export function accountRamMb(snap: Snapshot, id: string): number | null {
  const procs = snap.systemMetrics.processes as (Snapshot['systemMetrics']['processes'][number] & ExtraProcess)[];
  if (!snap.systemMetrics.updatedAt) return null;
  if (procs.some((p) => p.accountId)) {
    const mine = procs.filter((p) => p.accountId === id);
    return mine.length ? mine.reduce((s, p) => s + p.ramMb, 0) : null;
  }
  const open = snap.accounts.filter(isAccountOpen);
  if (open.length !== 1 || open[0].id !== id) return null;
  const total = procs.filter((p) => p.category === 'accounts').reduce((s, p) => s + p.ramMb, 0);
  return total > 0 ? total : null;
}

const STATE_LABEL: Record<ConnStatus, string> = {
  idle: 'Parada', connecting: 'Conectando', online: 'Conectada', reconnecting: 'Reconectando', terminal: 'Bloqueada', offline: 'Parada',
};

export function automationStop(a: AccountView): string | null {
  const gate = a.automation;
  if (gate.halted) return 'Parada por segurança';
  if (gate.globalPaused) return 'Pausa global';
  if (gate.paused) return 'Automação pausada';
  if (gate.backoffUntil && gate.backoffUntil > Date.now()) return 'Pausa por recusas';
  return null;
}

export function isAutomating(a: AccountView): boolean {
  return a.active && a.mode === 'light' && a.status === 'online' && a.automation.online && !automationStop(a);
}

export function accountStateLabel(a: AccountView): string {
  if (!a.active) return 'Desligada';
  if (a.status === 'terminal') return STATE_LABEL.terminal;
  const stop = automationStop(a);
  if (stop) return stop;
  if (a.mode === 'visual') return 'Janela aberta';
  if (isAutomating(a)) return 'Automatizando';
  return STATE_LABEL[a.status];
}

/** "Rodando · 137 MB" (a RAM só entra quando é medida de verdade). */
export function accountLine(snap: Snapshot, a: AccountView): string {
  const ram = accountRamMb(snap, a.id);
  return ram != null ? `${accountStateLabel(a)} · ${fmtMem(ram)}` : accountStateLabel(a);
}

export const accountDot = (a: AccountView): string =>
  !a.active ? 'bg-dim'
    : a.status === 'terminal' || a.automation.halted ? 'bg-danger'
    : automationStop(a) ? 'bg-warn'
    : a.status === 'online' || (a.status === 'idle' && a.mode === 'visual') ? 'bg-ok'
    : a.status === 'connecting' || a.status === 'reconnecting' ? 'bg-warn'
    : 'bg-dim';

/** Extensões ligadas em pelo menos uma conta. */
export function activeExtensions(snap: Snapshot): number {
  const on = new Set<string>();
  for (const a of snap.accounts) for (const [k, v] of Object.entries(a.extensions)) if (v) on.add(k);
  return on.size;
}

const SEEN_KEY = 'pokeauto.activitySeenAt';

/** Avisos novos desde a última visita à Atividade (marca guardada neste computador). */
export function useUnreadActivity(snap: Snapshot | null, section: NavSection): number {
  const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem(SEEN_KEY)) || 0);
  const newest = snap?.alerts.reduce((m, a) => Math.max(m, a.ts), 0) ?? 0;
  useEffect(() => {
    if (section !== 'activity') return;
    const now = Math.max(Date.now(), newest);
    localStorage.setItem(SEEN_KEY, String(now));
    setSeenAt(now);
  }, [section, newest]);
  if (!snap || section === 'activity') return 0;
  return snap.alerts.filter((a) => a.ts > seenAt).length;
}

/** "agora", "há 5 min", "há 2 h", "há 3 dias". */
export function fmtAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  const d = Math.floor(s / 86400);
  return `há ${d} ${d === 1 ? 'dia' : 'dias'}`;
}
