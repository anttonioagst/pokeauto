import type { ProcessCategory, SystemMetricsSnapshot } from '../shared/types';

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Converte `app.getAppMetrics()` num resumo serializável (workingSetSize vem em KB). Puro.
 * `categorize` recebe o pid e diz se o processo é janela do jogo, player de farming ou app.
 */
export function summarizeAppMetrics(
  metrics: Electron.ProcessMetric[],
  now: number = Date.now(),
  categorize?: (pid: number) => ProcessCategory | undefined,
): SystemMetricsSnapshot {
  const processes = metrics
    .map((m) => {
      const category = categorize?.(m.pid);
      return {
        pid: m.pid,
        type: m.type,
        name: m.name ?? m.serviceName,
        cpuPercent: round1(m.cpu?.percentCPUUsage ?? 0),
        ramMb: round1((m.memory?.workingSetSize ?? 0) / 1024),
        ...(category ? { category } : {}),
      };
    })
    .sort((a, b) => b.ramMb - a.ramMb);
  return {
    updatedAt: now,
    totalCpuPercent: round1(processes.reduce((s, p) => s + p.cpuPercent, 0)),
    totalRamMb: round1(processes.reduce((s, p) => s + p.ramMb, 0)),
    processes,
  };
}
