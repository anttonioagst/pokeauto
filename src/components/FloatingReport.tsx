import { cn } from '@/lib/utils';
import { fmt, fmtCompact, useSnapshotSelector } from '../lib/store';
import { accountDot, accountLine, fmtMem, fmtPct } from './shellData';

import type { Snapshot } from '../../shared/types';

function selectReport(snap: Snapshot) {
  const m = snap.systemMetrics;
  const sum = (k: 'shinies' | 'captures' | 'wipes') => snap.accounts.reduce((s, a) => s + a.metrics[k], 0);
  return {
    cpu: m.updatedAt ? fmtPct(m.totalCpuPercent) : '—',
    ram: m.updatedAt ? fmtMem(m.totalRamMb) : '—',
    xp: snap.accounts.reduce((s, a) => s + (a.mode === 'light' ? a.metrics.xpPerHour : 0), 0),
    shinies: sum('shinies'), captures: sum('captures'), wipes: sum('wipes'),
    accounts: snap.accounts.map(a => ({
      id: a.id, label: a.label, dot: accountDot(a),
      line: accountLine(snap, a) + (a.mode === 'light' ? ` · ${fmt(a.metrics.xpPerHour)} xp/h` : ''),
    })),
  };
}

type Report = ReturnType<typeof selectReport>;
const sameReport = (a: Report, b: Report) => a.cpu === b.cpu && a.ram === b.ram && a.xp === b.xp
  && a.shinies === b.shinies && a.captures === b.captures && a.wipes === b.wipes
  && a.accounts.length === b.accounts.length && a.accounts.every((row, i) => {
    const other = b.accounts[i];
    return row.id === other.id && row.label === other.label && row.dot === other.dot && row.line === other.line;
  });

export function FloatingReport() {
  const snap = useSnapshotSelector(selectReport, sameReport);
  if (!snap) return <div className="p-4 text-xs text-mute">Carregando…</div>;
  const cell = (label: string, value: string) => (
    <div className="min-w-0"><div className="truncate text-micro text-mute">{label}</div><div className="pa-num truncate text-sm font-semibold text-ink">{value}</div></div>
  );
  return (
    <div className="relative flex h-full flex-col bg-bg px-3 pb-3 pt-8">
      <div className="drag absolute inset-x-0 top-0 h-8" aria-hidden />
      <div className="grid gap-2 rounded-lg border border-line bg-card p-2.5 [grid-template-columns:repeat(auto-fit,minmax(4.25rem,1fr))]">
        {cell('CPU', snap.cpu)}
        {cell('RAM', snap.ram)}
        {cell('XP/h', fmtCompact(snap.xp))}
        {cell('Shinies', fmt(snap.shinies))}
      </div>
      <ul className="mt-2 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {snap.accounts.length === 0 && <li className="py-3 text-xs text-mute">Nenhuma conta.</li>}
        {snap.accounts.map((a) => (
          <li key={a.id} className="flex items-center gap-2 text-xs">
            <span className={cn('size-1.5 shrink-0 rounded-full', a.dot)} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-ink-2" title={a.label}>{a.label}</span>
            <span className="pa-num min-w-0 shrink truncate text-mute">{a.line}</span>
          </li>
        ))}
      </ul>
      <div className="pa-num mt-2 flex justify-between gap-3 border-t border-line pt-2 text-micro text-mute">
        <span>Capturas {fmt(snap.captures)}</span><span>Wipes {fmt(snap.wipes)}</span>
      </div>
    </div>
  );
}
