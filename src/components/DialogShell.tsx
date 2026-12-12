import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/shadcn/dialog';
import { cn } from '@/lib/utils';

const WIDTH: Record<string, string> = {
  'max-w-md': 'sm:max-w-md',
  'max-w-lg': 'sm:max-w-lg',
  'max-w-xl': 'sm:max-w-xl',
};

/**
 * Modal centrado sobre o Dialog do shadcn (Radix): Esc fecha, Tab fica preso dentro e o foco volta
 * ao elemento que abriu. Quem chama monta e desmonta; o elemento com data-autofocus recebe o foco.
 */
export function DialogShell({ title, onClose, children, width = 'max-w-md' }: { title: string; onClose: () => void; children: ReactNode; width?: string }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => {
          const target = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-autofocus]');
          if (target) { e.preventDefault(); target.focus(); }
        }}
        className={cn('flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden border border-line bg-card p-0 shadow-2xl shadow-black/50', WIDTH[width] ?? 'sm:max-w-md')}
      >
        <DialogHeader className="shrink-0 px-6 pb-1 pt-5 pr-12">
          <DialogTitle className="text-balance text-base font-semibold text-ink">{title}</DialogTitle>
        </DialogHeader>
        {/* em janela baixa só o corpo rola; o título e o X ficam */}
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
