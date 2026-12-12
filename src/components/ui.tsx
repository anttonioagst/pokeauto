import type { ReactNode } from 'react';
import type { AutopilotMode, ConnStatus } from '../../shared/types';
import { Badge } from '@/components/shadcn/badge';
import { Button as ShButton } from '@/components/shadcn/button';
import { Card as ShCard, CardAction, CardContent, CardHeader, CardTitle } from '@/components/shadcn/card';
import { Empty as ShEmpty, EmptyDescription } from '@/components/shadcn/empty';
import { Switch as ShSwitch } from '@/components/shadcn/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/shadcn/toggle-group';
import { cn } from '@/lib/utils';
import { Tip } from './kit';

/*
 * Adaptadores do kit antigo sobre o shadcn/ui (src/components/shadcn). A API de cada um ficou igual,
 * então as telas trocam de base sem reescrever; telas novas podem usar os componentes shadcn direto.
 */

export function Card({ title, icon, right, children, className = '', flush }: {
  title?: ReactNode; icon?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; flush?: boolean;
}) {
  return (
    <ShCard className={cn('gap-0 py-0', className)}>
      {title && (
        <CardHeader className="flex min-h-10 items-center gap-3 border-b border-line-subtle py-2">
          <CardTitle className="flex min-w-0 flex-1 items-center gap-2 text-body font-semibold text-ink">{icon}<span className="truncate">{title}</span></CardTitle>
          {right && <CardAction className="row-span-1 self-center">{right}</CardAction>}
        </CardHeader>
      )}
      <CardContent className={flush ? 'px-0' : 'p-4'}>{children}</CardContent>
    </ShCard>
  );
}

/** Título de tela. A descrição é uma linha curta; explicação longa vai para um Tip. */
export function PageHeader({ title, description, right }: { title: string; description?: string; right?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="pa-h2 text-ink">{title}</h1>
        {description && <p className="mt-1 max-w-2xl truncate text-body text-mute" title={description}>{description}</p>}
      </div>
      {right}
    </div>
  );
}

const STATUS: Record<ConnStatus, { label: string; tone: 'neutral' | 'warn' | 'ok' | 'danger' }> = {
  idle: { label: 'Visual', tone: 'neutral' },
  connecting: { label: 'Conectando', tone: 'warn' },
  online: { label: 'Online', tone: 'ok' },
  reconnecting: { label: 'Reconectando', tone: 'warn' },
  terminal: { label: 'Bloqueada', tone: 'danger' },
  offline: { label: 'Offline', tone: 'neutral' },
};

export const STATUS_DOT: Record<ConnStatus, string> = {
  idle: 'bg-dim', connecting: 'bg-warn', online: 'bg-ok', reconnecting: 'bg-warn', terminal: 'bg-danger', offline: 'bg-off',
};

export function StatusBadge({ status }: { status: ConnStatus }) {
  const s = STATUS[status];
  return <Badge variant={s.tone} className={status === 'offline' ? 'text-mute' : undefined}>{s.label}</Badge>;
}

const MODE: Record<AutopilotMode, { label: string; tone: 'neutral' | 'brand' | 'warn' }> = {
  manual: { label: 'Manual', tone: 'neutral' },
  'meta-rush': { label: 'Meta Rush', tone: 'brand' },
  'outland-farm': { label: 'Outland', tone: 'warn' },
  full: { label: 'Completo', tone: 'brand' },
};

export function ModeBadge({ mode }: { mode: AutopilotMode }) {
  const m = MODE[mode];
  return <Badge variant={m.tone}>{m.label}</Badge>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div>
      <div className="text-micro text-mute">{label}</div>
      <div className="pa-num mt-1 truncate text-xl font-medium text-ink">{value}</div>
      {hint && <div className="text-micro text-mute">{hint}</div>}
    </div>
  );
}

/** Linha de ajuste: rótulo, interruptor e, se houver, a explicação num Tip (não em parágrafo). */
export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  return (
    <div className={cn('flex min-h-10 items-center justify-between gap-4 py-1.5 text-body', disabled && 'opacity-50')}>
      <span className="flex min-w-0 items-center gap-1 text-ink">
        <span className="min-w-0">{label}</span>
        {description && <Tip label={`Sobre: ${label}`}>{description}</Tip>}
      </span>
      <ShSwitch checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled} />
    </div>
  );
}

const BUTTON_VARIANT = { default: 'outline', primary: 'default', danger: 'destructive', ghost: 'ghost' } as const;

export function Button({ children, onClick, variant = 'default', disabled, title, small, type = 'button', busy }: {
  children: ReactNode; onClick?: () => void; variant?: 'default' | 'primary' | 'danger' | 'ghost'; disabled?: boolean; title?: string; small?: boolean; type?: 'button' | 'submit';
  /** Ocupado: segue focável (aria-disabled), ao contrário de `disabled`, que joga o foco no body. O clique é do chamador ignorar. */
  busy?: boolean;
}) {
  return (
    <ShButton type={type} disabled={disabled} aria-disabled={busy || undefined} className={busy ? 'opacity-70' : undefined} title={title} onClick={onClick} variant={BUTTON_VARIANT[variant]} size={small ? 'sm' : 'default'}>
      {children}
    </ShButton>
  );
}

/** Escolha entre 2 a 5 opções (ToggleGroup do shadcn). Sempre tem um valor: clicar no ativo não desmarca. */
export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: { id: T; label: string; icon?: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <ToggleGroup
      type="single" size="sm" spacing={0.5} aria-label={label} value={String(value)}
      onValueChange={(v) => { const o = options.find((x) => String(x.id) === v); if (o) onChange(o.id); }}
      className="rounded-md border border-line bg-recess p-0.5"
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={String(o.id)} value={String(o.id)} aria-label={o.label}
          className="h-6 gap-1.5 px-2.5 text-xs text-mute hover:bg-transparent hover:text-ink data-[state=on]:bg-strong data-[state=on]:text-ink"
        >{o.icon}{o.label}</ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Vazio só com texto (legado). Tela nova usa EmptyState (kit.tsx), com título e ação. */
export const Empty = ({ children }: { children: ReactNode }) => (
  <ShEmpty className="min-h-40 border border-line-strong">
    <EmptyDescription className="text-body text-mute">{children}</EmptyDescription>
  </ShEmpty>
);

/** Marca do PokeAuto: anel com corte horizontal e núcleo, no violeta do acento. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3 12a9 9 0 0 1 18 0H3Z" fill="var(--color-primary)" />
      <path d="M21 12a9 9 0 0 1-18 0h18Z" fill="var(--bg-surface)" />
      <circle cx="12" cy="12" r="9" stroke="var(--color-primary)" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="3" fill="var(--bg-main)" stroke="var(--color-primary)" strokeWidth="1.5" />
    </svg>
  );
}
