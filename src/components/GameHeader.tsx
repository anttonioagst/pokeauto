import { Columns2, Cpu, FileText, ListChecks, LayoutGrid, Maximize2, Monitor, RefreshCw, Volume2, VolumeX } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { AccountView, AccountsLayout, Snapshot } from '../../shared/types';
import { AccountAvatar } from './AccountAvatar';
import { PokeIdleIcon } from './BrandIcons';
import { Chip, Dot, type Tone } from './kit';
import { STATUS_DOT } from './ui';
import { Badge } from '@/components/shadcn/badge';
import { Button as ShButton, buttonVariants } from '@/components/shadcn/button';
import { cn } from '@/lib/utils';
import { Tabs, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/shadcn/toggle-group';

export type GameTab = 'accounts' | 'autopilot' | 'hours' | 'channels' | 'extensions';

/** Ícone do jogo: o logo oficial do PokeIdle. */
export const GameIcon = ({ size = 24 }: { size?: number }) => <PokeIdleIcon size={size} />;

const LAYOUT_OPTIONS: { id: AccountsLayout; label: string; icon: ReactNode }[] = [
  { id: 'grid', label: 'Grid', icon: <LayoutGrid size={14} aria-hidden /> },
  { id: 'columns', label: 'Colunas', icon: <Columns2 size={14} aria-hidden /> },
  { id: 'focus', label: 'Foco', icon: <Maximize2 size={14} aria-hidden /> },
];

function Count({ n }: { n: number }) {
  return <Badge variant="neutral" className="h-[18px] px-1.5 pa-mono">{n}</Badge>;
}

export function GameTopBar({ snap, tab, onTab, layout, onLayout, objectivesOpen, onObjectives }: {
  snap: Snapshot; tab: GameTab; onTab: (t: GameTab) => void; layout: AccountsLayout; onLayout: (l: AccountsLayout) => void;
  objectivesOpen: boolean; onObjectives: () => void;
}) {
  const tabs: { id: GameTab; label: string; count?: number }[] = [
    { id: 'accounts', label: 'Contas', count: snap.accounts.length },
    { id: 'autopilot', label: 'Autopilot' },
    { id: 'hours', label: 'Horas' },
    { id: 'channels', label: 'Canais', count: snap.lives.channels.length },
    { id: 'extensions', label: 'Extensões' },
  ];
  return (
    <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line-subtle px-4">
      <div className="flex shrink-0 items-center gap-2">
        <GameIcon size={22} />
        <span className="text-body font-semibold text-ink">PokeIdle</span>
      </div>
      <Tabs value={tab} onValueChange={(v) => onTab(v as GameTab)} className="h-full min-w-0">
        <TabsList variant="line" aria-label="Seções do jogo" className="h-full gap-0 p-0">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className="h-full flex-none px-2.5 text-body after:bg-brand group-data-horizontal/tabs:after:bottom-0">
              {t.label}
              {t.count !== undefined && <Count n={t.count} />}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === 'accounts' && (
        <ToggleGroup
          type="single" size="sm" spacing={0.5} value={layout} aria-label="Visualização das contas"
          onValueChange={(v) => { if (v) onLayout(v as AccountsLayout); }}
          className="shrink-0 rounded-md border border-line bg-recess p-0.5"
        >
          {LAYOUT_OPTIONS.map((o) => (
            <ToggleGroupItem key={o.id} value={o.id} aria-label={o.label} title={o.label}
              className="h-6 gap-1.5 px-2 text-xs text-ink-2 hover:bg-transparent hover:text-ink data-[state=on]:bg-strong data-[state=on]:text-ink @min-[64rem]:px-2.5">
              {o.icon}<span className="hidden @min-[64rem]:inline">{o.label}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <ShButton variant="outline" size="sm" aria-pressed={snap.floatingReportOpen} aria-label="Relatório" onClick={() => window.pokeauto.ui.setFloatingReport(!snap.floatingReportOpen)} className={snap.floatingReportOpen ? 'bg-strong text-ink' : 'text-ink-2'} title="Abre ou fecha o relatório flutuante">
          <FileText data-icon="inline-start" aria-hidden /><span className="hidden @min-[64rem]:inline">Relatório</span>
        </ShButton>
        <ShButton variant="outline" size="sm" aria-pressed={objectivesOpen} aria-expanded={objectivesOpen} onClick={onObjectives} className={objectivesOpen ? 'bg-strong text-ink' : 'text-ink-2'}>
          <ListChecks data-icon="inline-start" aria-hidden />Objetivos
        </ShButton>
      </div>
    </div>
  );
}

/** RAM só é atribuída a uma conta quando ela é a única com janela do jogo (o app mede por processo, não por conta). */
export function accountRamMb(snap: Snapshot, account: AccountView): number | null {
  const visual = snap.accounts.filter((a) => a.mode === 'visual');
  if (visual.length !== 1 || visual[0].id !== account.id) return null;
  const mb = snap.systemMetrics.processes.filter((p) => p.category === 'accounts').reduce((s, p) => s + p.ramMb, 0);
  return mb > 0 ? Math.round(mb) : null;
}

export function AccountTabs({ snap, selectedId, onSelect }: { snap: Snapshot; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <div role="tablist" aria-label="Contas abertas" className="pa-ring-in flex h-11 shrink-0 items-center gap-2 overflow-x-auto px-4">
      {snap.accounts.map((a) => {
        const on = a.id === selectedId;
        const ram = accountRamMb(snap, a);
        return (
          <button
            key={a.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onSelect(a.id)}
            className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-md border pl-1.5 pr-3 text-body transition-colors ${on ? 'border-line bg-raised text-ink' : 'border-transparent text-ink-2 hover:bg-raised hover:text-ink'}`}
          >
            <AccountAvatar account={a} size={22} dot={STATUS_DOT[a.status]} ring={on ? 'border-raised' : 'border-bg'} />
            <span className="max-w-[12rem] truncate font-medium" title={ram !== null ? `${a.label} · ${ram} MB` : a.label}>{a.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function Badges({ account }: { account: AccountView }) {
  return (
    <>
      {account.autoLight && <Chip tone="info" title="Entrou no Modo Leve sozinha por ficar fora da tela; volta ao visual quando você abrir a conta">Leve auto</Chip>}
      {account.ecoMode && !account.autoLight && <Chip tone="warn" title="Economia máxima: FPS mínimo enquanto está fora da tela">Economia</Chip>}
    </>
  );
}

const CONN: Record<AccountView['status'], { label: string; tone: Tone | 'off' }> = {
  idle: { label: 'Janela do jogo', tone: 'off' },
  connecting: { label: 'Conectando', tone: 'warn' },
  online: { label: 'Online', tone: 'ok' },
  reconnecting: { label: 'Reconectando', tone: 'warn' },
  terminal: { label: 'Bloqueada', tone: 'danger' },
  offline: { label: 'Offline', tone: 'off' },
};

/** Uma célula de estado: ponto + palavra + como está ligada. Substitui a barra de endereço falsa. */
export function ConnCell({ account }: { account: AccountView }) {
  const c = CONN[account.status];
  const visual = account.mode === 'visual';
  return (
    <div className="flex min-w-0 items-center gap-2 text-body">
      <Dot tone={c.tone} ring={c.tone === 'off'} />
      <span className="shrink-0 font-medium text-ink">{c.label}</span>
      <span className="min-w-0 truncate text-mute" title={visual ? 'Janela do jogo aberta' : 'WebSocket, sem janela'}>{visual ? 'Modo visual' : 'Modo Leve'}</span>
    </div>
  );
}

/** Controles de uma conta: recarregar/reconectar, estado da conexão, alternar Modo Leve/Visual. Todos com IPC real. */
export function NavBar({ account, onError }: { account: AccountView; onError: (msg: string) => void }) {
  const visual = account.mode === 'visual';
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    onError('');
    const r = await window.pokeauto.accounts.setMode(account.id, visual ? 'light' : 'visual');
    setBusy(false);
    if (!r.ok) onError(r.error ?? 'Falha ao trocar de modo');
  };
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 px-4">
      <button
        type="button"
        aria-label={visual ? 'Recarregar o jogo' : 'Reconectar o WebSocket'}
        title={visual ? 'Recarregar o jogo' : 'Reconectar o WebSocket'}
        onClick={() => void (visual ? window.pokeauto.accounts.reload(account.id) : window.pokeauto.accounts.reconnect(account.id))}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-ink-2 transition-colors hover:bg-raised hover:text-ink"
      >
        <RefreshCw size={15} aria-hidden />
      </button>
      {visual && (
        <button
          type="button"
          aria-pressed={account.muted}
          aria-label={account.muted ? `Ativar o som de ${account.label}` : `Silenciar ${account.label}`}
          title={account.muted ? 'Ativar o som' : 'Silenciar esta conta'}
          onClick={() => void window.pokeauto.accounts.setMuted(account.id, !account.muted)}
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-md transition-colors hover:bg-raised hover:text-ink ${account.muted ? 'text-warn' : 'text-ink-2'}`}
        >
          {account.muted ? <VolumeX size={15} aria-hidden /> : <Volume2 size={15} aria-hidden />}
        </button>
      )}
      <div className="min-w-0 flex-1"><ConnCell account={account} /></div>
      <Badges account={account} />
      <button
        type="button"
        disabled={busy}
        aria-pressed={!visual}
        title={visual ? 'Fecha a janela do jogo e libera RAM e CPU' : 'Reabre a janela do jogo'}
        onClick={() => void toggle()}
        aria-label={visual ? 'Modo leve' : 'Modo visual'}
        className={cn(buttonVariants({ variant: visual ? 'outline' : 'default', size: 'sm' }), visual && 'text-ink-2')}
      >
        {visual ? <><Cpu size={14} aria-hidden /><span className="hidden @min-[44rem]:inline">Modo leve</span></> : <><Monitor size={14} aria-hidden /><span className="hidden @min-[44rem]:inline">Modo visual</span></>}
      </button>
    </div>
  );
}
