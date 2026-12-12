import { AlertTriangle, CheckCircle2, ChevronDown, CircleHelp, Info, MoreHorizontal, XCircle } from 'lucide-react';
import { Fragment, type ReactNode, useId, useRef } from 'react';
import { toast as sonner } from 'sonner';
import { Badge } from '@/components/shadcn/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/shadcn/alert';
import { Button as ShButton } from '@/components/shadcn/button';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/shadcn/alert-dialog';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/shadcn/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/shadcn/empty';
import { NativeSelect, NativeSelectOption } from '@/components/shadcn/native-select';
import { Progress } from '@/components/shadcn/progress';
import { Skeleton as ShSkeleton } from '@/components/shadcn/skeleton';
import { Switch as ShSwitch } from '@/components/shadcn/switch';
import { Toaster as ShToaster } from '@/components/shadcn/sonner';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/shadcn/tooltip';
import { cn } from '@/lib/utils';

/*
 * Kit de interface do PokeAuto (ver DESIGN.md §7). Tudo aqui mostra estado com forma e cor de token:
 * chip, ponto, barra, mini-gráfico, número grande. Texto explicativo vai para Tip ou Details.
 */

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'info' | 'xp' | 'gold';

const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-ink-2', accent: 'text-brand', ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', info: 'text-info', xp: 'text-xp', gold: 'text-gold',
};
const TONE_FILL: Record<Tone, string> = {
  neutral: 'bg-mute', accent: 'bg-primary', ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', info: 'bg-info', xp: 'bg-xp', gold: 'bg-gold',
};
const TONE_STROKE: Record<Tone, string> = {
  neutral: 'var(--color-mute)', accent: 'var(--color-brand)', ok: 'var(--color-ok)', warn: 'var(--color-warn)', danger: 'var(--color-danger)', info: 'var(--color-info)', xp: 'var(--color-xp)', gold: 'var(--color-gold)',
};

export const toneText = (t: Tone) => TONE_TEXT[t];

/* ---------- Ponto e chip de estado ---------- */

/** Ponto de estado. O texto do estado sempre vem junto (nunca só cor). `ring` = contorno (conectado mas parado). */
export function Dot({ tone = 'neutral', ring, pulse, className = '' }: { tone?: Tone | 'off'; ring?: boolean; pulse?: boolean; className?: string }) {
  const fill = tone === 'off' ? 'bg-off' : TONE_FILL[tone];
  const border = tone === 'off' ? 'border-off' : `border-current ${TONE_TEXT[tone]}`;
  return <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${ring ? `border ${border}` : fill} ${pulse ? 'motion-safe:animate-pulse' : ''} ${className}`} />;
}

/** Selo curto de estado ou valor (Badge do shadcn): "Modo Leve", "Sem crédito até 18:40", "+15% XP". */
export function Chip({ tone = 'neutral', icon, children, title, className = '' }: { tone?: Tone; icon?: ReactNode; children: ReactNode; title?: string; className?: string }) {
  return (
    <Badge variant={tone === 'accent' ? 'brand' : tone} title={title} className={cn('max-w-full', className)}>
      {icon && <span className="-ml-0.5 flex shrink-0 items-center" aria-hidden>{icon}</span>}
      <span className="truncate">{children}</span>
    </Badge>
  );
}

/* ---------- Barra, mini-gráfico e número ---------- */

/** Barra de progresso (Progress do shadcn). `label` vira aria-label; o texto do valor fica a cargo de quem chama. */
export function Meter({ value, max = 1, tone = 'accent', label, size = 'md', className = '' }: { value: number; max?: number; tone?: Tone; label: string; size?: 'sm' | 'md'; className?: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <Progress
      aria-label={label} value={pct * 100}
      className={cn('bg-strong', size === 'sm' ? 'h-1' : 'h-1.5', className)}
      indicatorClassName={cn('rounded-full duration-300', TONE_FILL[tone])}
    />
  );
}

/** Mini-gráfico de linha (sem eixos). Com menos de 2 pontos não desenha nada. */
export function Sparkline({ values, tone = 'accent', width = 96, height = 24, label, area = true }: { values: number[]; tone?: Tone; width?: number; height?: number; label?: string; area?: boolean }) {
  const gid = useId();
  const pts = values.filter((v) => Number.isFinite(v));
  if (pts.length < 2) return <span style={{ width, height }} className="inline-block" aria-hidden />;
  const min = Math.min(...pts);
  const span = Math.max(...pts) - min || 1;
  const step = width / (pts.length - 1);
  const xy = pts.map((v, i) => [i * step, height - 2 - ((v - min) / span) * (height - 4)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="shrink-0 overflow-visible">
      {area && (
        <>
          <defs>
            <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={TONE_STROKE[tone]} stopOpacity="0.22" />
              <stop offset="1" stopColor={TONE_STROKE[tone]} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line} L${width} ${height} L0 ${height} Z`} fill={`url(#${gid})`} />
        </>
      )}
      <path d={line} fill="none" stroke={TONE_STROKE[tone]} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Número grande com rótulo curto e ícone (sprite do jogo ou lucide). `sub` é a linha de apoio. */
export function Metric({ icon, label, value, sub, tone, size = 'md' }: { icon?: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; size?: 'sm' | 'md' | 'lg' }) {
  const v = size === 'lg' ? 'text-3xl' : size === 'md' ? 'text-2xl' : 'text-lg';
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5 text-micro text-mute">
        {icon && <span className="flex shrink-0 items-center" aria-hidden>{icon}</span>}
        <span className="truncate">{label}</span>
      </div>
      {/* número nunca corta: quem usa o Metric dá coluna suficiente (ou abrevia com fmtCompact) */}
      <div className={`pa-stat mt-1 whitespace-nowrap ${v} ${tone ? TONE_TEXT[tone] : 'text-ink'}`}>{value}</div>
      {sub != null && <div className="mt-0.5 truncate text-micro text-mute">{sub}</div>}
    </div>
  );
}

/* ---------- Texto escondido: dica e detalhes ---------- */

/** Ícone "?" com a explicação em balão (Tooltip do shadcn: hover, foco e Esc). Substitui parágrafo de ajuda. */
export function Tip({ children, label = 'Mais informações', side = 'top', icon }: { children: ReactNode; label?: string; side?: 'top' | 'bottom'; icon?: ReactNode }) {
  const id = useId();
  return (
    <span className="inline-flex align-middle">
      {/* provider próprio: o Tip também funciona fora do App (render estático, testes) */}
      <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label={label} aria-describedby={id}
            className="inline-flex size-5 items-center justify-center rounded-full text-mute transition-colors hover:text-ink">
            {icon ?? <CircleHelp size={14} aria-hidden />}
          </button>
        </TooltipTrigger>
        <TooltipContent side={side} sideOffset={6} className="max-w-[min(18rem,100vw-1rem)] [overflow-wrap:anywhere]">{children}</TooltipContent>
      </Tooltip>
      </TooltipProvider>
      {/* texto também no DOM para o leitor de tela (aria-describedby) mesmo com o balão fechado */}
      <span hidden id={id}>{children}</span>
    </span>
  );
}

/** Bloco recolhido ("Detalhes", "Ver mais"): Collapsible do shadcn. O conteúdo fica no DOM (oculto) quando fechado. */
export function Details({ summary, children, defaultOpen, className = '' }: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className={cn('group/det', className)}>
      <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs text-mute transition-colors hover:text-ink">
        <ChevronDown size={13} aria-hidden className="-rotate-90 transition-transform group-data-[state=open]/det:rotate-0" />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className="pt-2 data-[state=closed]:hidden">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/* ---------- Faixa, vazio e esqueleto ---------- */

const BANNER_ICON: Record<'ok' | 'warn' | 'danger' | 'info', ReactNode> = {
  ok: <CheckCircle2 size={15} aria-hidden />, warn: <AlertTriangle size={15} aria-hidden />, danger: <XCircle size={15} aria-hidden />, info: <Info size={15} aria-hidden />,
};

/** Faixa de estado com uma ação (Alert do shadcn). danger usa role=alert; o resto, role=status. */
export function Banner({ tone = 'info', title, children, action, className = '' }: { tone?: 'ok' | 'warn' | 'danger' | 'info'; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <Alert variant={tone} role={tone === 'danger' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2', className)}>
      <span className="flex shrink-0 items-center">{BANNER_ICON[tone]}</span>
      <div className="min-w-[min(11rem,100%)] flex-1 text-body [overflow-wrap:anywhere]">
        <AlertTitle className="inline font-medium">{title}</AlertTitle>
        {children && <AlertDescription className="ml-1.5 inline text-body text-ink-2">{children}</AlertDescription>}
      </div>
      {action && <div className="flex max-w-full flex-wrap items-center gap-2">{action}</div>}
    </Alert>
  );
}

/** Estado vazio (Empty do shadcn): o que falta e um botão para resolver. */
export function EmptyState({ icon, title, children, action, compact }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <Empty className={cn('rounded-lg border border-line-strong', compact ? 'gap-2 px-4 py-6' : 'min-h-48 gap-3 px-6 py-10')}>
      <EmptyHeader>
        {icon && <EmptyMedia className="mb-0 text-mute" aria-hidden>{icon}</EmptyMedia>}
        <EmptyTitle className="text-sm font-medium text-ink">{title}</EmptyTitle>
        {children && <EmptyDescription className="text-pretty text-body text-mute">{children}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** Bloco cinza de carregamento com a forma do conteúdo que vem. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <ShSkeleton aria-hidden className={cn('block rounded-sm bg-strong', className)} />;
}

/* ---------- Controles ---------- */

/** Interruptor (Switch do shadcn) com rótulo ao lado; o rótulo inteiro é o alvo. Para linha com explicação use Toggle (ui.tsx). */
export function Switch({ checked, onChange, label, disabled, title, hideLabel }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; title?: string; hideLabel?: boolean }) {
  return (
    <label title={title} className={cn('inline-flex h-8 items-center gap-2.5 whitespace-nowrap text-body text-ink-2 transition-colors hover:text-ink', disabled ? 'opacity-50' : 'cursor-pointer')}>
      <ShSwitch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={hideLabel ? label : undefined} />
      {!hideLabel && label}
    </label>
  );
}

/** <select> nativo (NativeSelect do shadcn). Nativo de propósito: na tela Contas o menu do sistema fica por cima do jogo. */
export function Select<T extends string>({ value, onChange, options, label, disabled, className = '' }: {
  value: T; onChange: (v: T) => void; options: { id: T; label: string; disabled?: boolean }[]; label: string; disabled?: boolean; className?: string;
}) {
  return (
    <NativeSelect aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)} className={cn('min-w-0', className)}>
      {options.map((o) => <NativeSelectOption key={o.id} value={o.id} disabled={o.disabled}>{o.label}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/* ---------- Menu de linha (⋯) ---------- */

export interface MenuItem { id: string; label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; separatorBefore?: boolean }

/**
 * Menu "⋯" (DropdownMenu do shadcn). NÃO use na tela Contas com o jogo visível: a view nativa fica por cima.
 * Lá, onOpenChange recolhe as views enquanto ele está aberto.
 */
export function RowMenu({ items, label, onOpenChange, align = 'end' }: { items: MenuItem[]; label: string; onOpenChange?: (open: boolean) => void; align?: 'start' | 'end' }) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <ShButton variant="ghost" size="icon" aria-label={label} className="text-ink-2"><MoreHorizontal aria-hidden /></ShButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} aria-label={label} className="w-auto min-w-44">
        <DropdownMenuGroup>
          {items.map((it) => (
            <Fragment key={it.id}>
              {it.separatorBefore && <DropdownMenuSeparator />}
              <DropdownMenuItem variant={it.danger ? 'destructive' : 'default'} disabled={it.disabled} onSelect={() => it.onSelect()} className="h-8 text-body">
                {it.icon && <span className="flex w-4 shrink-0 justify-center" aria-hidden>{it.icon}</span>}
                {it.label}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ---------- Toast (sonner, via o Toaster do shadcn) ---------- */

export interface ToastInput { title: string; tone?: 'ok' | 'warn' | 'danger' | 'info'; detail?: string; action?: { label: string; onClick: () => void }; durationMs?: number }

let nextId = 1;

export function dismissToast(id: number) {
  sonner.dismiss(id);
}

/**
 * Mostra o resultado final de uma ação (regra do Geist: um toast por fluxo, nunca narrar etapas).
 * Erro fica até ser fechado; o resto some em 4 s (6 s com ação, para dar tempo do Desfazer).
 */
export function toast(input: ToastInput): number {
  const id = nextId++;
  const ms = input.durationMs ?? (input.tone === 'danger' ? 0 : input.action ? 6000 : 4000);
  const show = input.tone === 'ok' ? sonner.success : input.tone === 'warn' ? sonner.warning : input.tone === 'danger' ? sonner.error : sonner.info;
  show(input.title, {
    id,
    description: input.detail,
    duration: ms > 0 ? ms : Infinity,
    closeButton: true,
    action: input.action ? { label: input.action.label, onClick: () => input.action!.onClick() } : undefined,
  });
  for (const l of toastHooks) l(input);
  return id;
}

/** Ganchos para efeitos colaterais de toast (som de resultado). */
const toastHooks = new Set<(t: ToastInput) => void>();
export function onToast(fn: (t: ToastInput) => void): () => void { toastHooks.add(fn); return () => { toastHooks.delete(fn); }; }

/** Pilha de avisos no canto, acima da barra de status. Máximo de 3 visíveis. */
export function Toaster() {
  return <ShToaster position="bottom-right" offset={{ bottom: 40, right: 16 }} visibleToasts={3} />;
}

/** Confirmação de ação sem volta (AlertDialog). O foco começa em Cancelar. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirm, onConfirm }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description: string; confirm: string; onConfirm: () => void;
}) {
  // Sem AlertDialogTrigger, o Radix não sabe para onde devolver o foco: guarda o elemento que abriu e volta para ele.
  const opener = useRef<HTMLElement | null>(null);
  if (open && opener.current === null && typeof document !== 'undefined') opener.current = document.activeElement as HTMLElement | null;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent onCloseAutoFocus={(e) => { e.preventDefault(); opener.current?.focus(); opener.current = null; }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>Cancelar</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
