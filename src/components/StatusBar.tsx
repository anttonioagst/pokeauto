import { PictureInPicture2 } from 'lucide-react';
import type { Snapshot } from '../../shared/types';
import { buttonVariants } from '@/components/shadcn/button';
import { cn } from '@/lib/utils';
import { fmtMem, fmtPct, isAccountOpen } from './shellData';

/** Mantido por compatibilidade: outras telas importam daqui. */
export const isOpen = isAccountOpen;

export function StatusBar({ snap }: { snap: Snapshot }) {
  const m = snap.systemMetrics;
  const open = snap.accounts.filter(isAccountOpen).length;
  const ready = m.updatedAt > 0;
  const on = snap.floatingReportOpen;
  return (
    <footer className="@container flex h-8 shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap px-4 text-xs text-mute">
      <span className="pa-num">CPU {ready ? fmtPct(m.totalCpuPercent) : '—'}</span>
      <span aria-hidden>·</span>
      <span className="pa-num">RAM {ready ? fmtMem(m.totalRamMb) : '—'}</span>
      <span aria-hidden>·</span>
      <span className="pa-num">{open} <span className="hidden @min-[34rem]:inline">{open === 1 ? 'conta aberta' : 'contas abertas'}</span><span className="@min-[34rem]:hidden">{open === 1 ? 'conta' : 'contas'}</span></span>
      <span className="min-w-0 flex-1" />
      <button
        type="button"
        aria-pressed={on}
        onClick={() => window.pokeauto.ui.setFloatingReport(!on)}
        title="Relatório flutuante"
        className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }), 'shrink-0 font-normal', on ? 'text-brand' : 'text-mute')}
      >
        <PictureInPicture2 size={13} aria-hidden /><span className="hidden @min-[40rem]:inline">Relatório flutuante</span><span className="sr-only @min-[40rem]:hidden">Relatório flutuante</span>
      </button>
      <span className="pa-num shrink-0">PokeAuto {snap.appVersion}</span>
    </footer>
  );
}
