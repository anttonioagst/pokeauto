// Helpers puros do Monitor ao vivo (main guarda o histórico, renderer desenha).
import type { MetricsPoint, ProcessCategory, SystemMetricsSnapshot } from './types';

export const MONITOR_POINTS = 24;
export const CATEGORIES: ProcessCategory[] = ['accounts', 'twitch', 'kick', 'app'];

/** Acrescenta a leitura atual e mantém só as `max` mais recentes. */
export function pushMetricsHistory(history: MetricsPoint[], snap: Pick<SystemMetricsSnapshot, 'updatedAt' | 'totalCpuPercent' | 'totalRamMb'>, max = MONITOR_POINTS): MetricsPoint[] {
  const next = [...history, { t: snap.updatedAt, cpu: snap.totalCpuPercent, ramMb: snap.totalRamMb }];
  return next.slice(Math.max(0, next.length - max));
}

export type CategoryTotals = Record<ProcessCategory, { ramMb: number; cpuPercent: number; count: number }>;

/** Soma RAM/CPU por categoria; processo sem categoria conta como app. */
export function categoryBreakdown(processes: SystemMetricsSnapshot['processes']): CategoryTotals {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c, { ramMb: 0, cpuPercent: 0, count: 0 }])) as CategoryTotals;
  for (const p of processes) {
    const b = out[p.category ?? 'app'];
    b.ramMb += p.ramMb;
    b.cpuPercent += p.cpuPercent;
    b.count += 1;
  }
  return out;
}

export interface OwnerTotal { owner: string; category: ProcessCategory; ramMb: number; cpuPercent: number; count: number }

/** Nome do processo sem dono, pelo tipo que o Electron informa (`app.getAppMetrics().type`). */
export function appProcessLabel(type: string): string {
  switch (type) {
    case 'Browser': return 'App · processo principal';
    case 'GPU': return 'App · GPU (vídeo e desenho)';
    case 'Utility': return 'App · serviços (rede, áudio)';
    case 'Tab': return 'App · páginas sem dono';
    default: return `App · ${type || 'outros'}`;
  }
}

/** Soma RAM/CPU por dono (cada live, cada conta, a interface, as partes do app), maior primeiro. */
export function ownerBreakdown(processes: SystemMetricsSnapshot['processes']): OwnerTotal[] {
  const map = new Map<string, OwnerTotal>();
  for (const p of processes) {
    const owner = p.owner ?? appProcessLabel(p.type);
    const b = map.get(owner) ?? { owner, category: p.category ?? 'app', ramMb: 0, cpuPercent: 0, count: 0 };
    b.ramMb += p.ramMb;
    b.cpuPercent += p.cpuPercent;
    b.count += 1;
    map.set(owner, b);
  }
  return [...map.values()].sort((a, b) => b.ramMb - a.ramMb || a.owner.localeCompare(b.owner));
}
