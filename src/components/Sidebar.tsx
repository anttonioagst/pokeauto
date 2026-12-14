import { Backpack, Archive, Bell, ChevronDown, Home, LayoutGrid, PanelLeft, Plus, Power, Puzzle, RotateCcw, Settings, ThumbsUp } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { LivePlatform, NavSection, Snapshot } from '../../shared/types';
import { AccountAvatar } from './AccountAvatar';
import { PlatformIcon, PokeAutoLogo, PokeIdleIcon } from './BrandIcons';
import { accountDot, accountLine, isAccountOpen } from './shellData';
import { toast } from './kit';
import { BrandMark } from './ui';
import { Badge } from '@/components/shadcn/badge';
import { Separator } from '@/components/shadcn/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/shadcn/tooltip';
import { cn } from '@/lib/utils';

const COLLAPSED_KEY = 'pokeauto.sidebarCollapsed';
/** Abaixo disso a sidebar recolhe sozinha (só ícones) para dar espaço ao conteúdo. */
const AUTO_COLLAPSE_BELOW = 1100;

/** Janela estreita (px CSS, acompanha o zoom da página). */
function useNarrowWindow(): boolean {
  const query = `(max-width: ${AUTO_COLLAPSE_BELOW - 1}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return narrow;
}

/** Ícones cheios, como nos itens principais do print. */
const filled = { size: 16, fill: 'currentColor', strokeWidth: 1.5 } as const;

function NavButton({ icon, label, active, onClick, trailing, collapsed }: {
  icon: ReactNode; label: string; active: boolean; onClick: () => void; trailing?: ReactNode; collapsed: boolean;
}) {
  const button = (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      onClick={onClick}
      className={cn(
        'relative flex h-8 w-full items-center gap-2.5 rounded-md border border-transparent text-left text-body text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        collapsed ? 'justify-center px-0' : 'px-2.5',
        active && 'border-line bg-sidebar-accent font-medium text-sidebar-accent-foreground',
      )}
    >
      {active && <span aria-hidden className="absolute -left-3 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-sidebar-primary" />}
      <span className="flex w-5 shrink-0 justify-center" aria-hidden>{icon}</span>
      {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {trailing}
    </button>
  );
  if (!collapsed) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
    </Tooltip>
  );
}

const SectionLabel = ({ children, right }: { children: ReactNode; right?: ReactNode }) => (
  <div className="flex h-8 items-center justify-between pl-2.5 pr-1 text-xs font-medium text-mute">{children}{right}</div>
);

/** Ponto cheio = farmando agora; contorno = conta conectada parada. Estado também vai em texto. */
function FarmState({ platform, snap }: { platform: LivePlatform; snap: Snapshot }) {
  const farming = snap.lives.today[platform].activeSessions > 0;
  const connected = snap.lives.auth[platform].connected;
  if (!farming && !connected) return null;
  const text = farming ? `farmando agora${connected ? ', conta conectada' : ''}` : 'conta conectada';
  return (
    <span className="flex items-center" title={text[0].toUpperCase() + text.slice(1)}>
      <span className={`h-2 w-2 rounded-full ${farming ? 'bg-ok' : 'border border-ok'}`} aria-hidden />
      <span className="sr-only">{text}</span>
    </span>
  );
}

/** Contas arquivadas ("remover mantendo dados"): lista recolhida embaixo de "Nova conta", com Restaurar. */
function ArchivedList({ snap }: { snap: Snapshot }) {
  const list = snap.archivedAccounts ?? [];
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  if (!list.length) return null;
  const full = snap.accounts.length >= snap.maxAccounts;
  const restore = async (id: string) => {
    setError('');
    const r = await window.pokeauto.accounts.restore(id);
    if (!r.ok) setError(r.error ?? 'Não deu para restaurar');
  };
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-body text-ink-2 transition-colors hover:bg-raised hover:text-ink"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center" aria-hidden><Archive size={14} /></span>
        <span className="min-w-0 flex-1 truncate">Arquivadas</span>
        <span className="pa-num text-xs text-mute">{list.length}</span>
        <ChevronDown size={15} aria-hidden className={`text-mute transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && (
        <ul className="flex flex-col gap-0.5 pb-1">
          {list.map((a) => (
            <li key={a.id} className="flex h-9 items-center gap-2 pl-11 pr-1">
              <span className="min-w-0 flex-1 truncate text-body text-ink-2" title={a.nick ? `${a.label} · ${a.nick}` : a.label}>{a.label}</span>
              <button
                type="button"
                onClick={() => void restore(a.id)}
                disabled={full}
                title={full ? `Limite de ${snap.maxAccounts} contas atingido` : `Restaurar ${a.label}`}
                aria-label={`Restaurar ${a.label}`}
                className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-ink-2 transition-colors hover:bg-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
              ><RotateCcw size={13} aria-hidden />Restaurar</button>
            </li>
          ))}
          {error && <li role="alert" className="pl-11 pr-1 text-xs text-danger">{error}</li>}
        </ul>
      )}
    </li>
  );
}

function CountBadge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <Badge className="min-w-5 px-1.5 pa-mono font-semibold">
      {n > 99 ? '99+' : n}<span className="sr-only"> novidades</span>
    </Badge>
  );
}

export function Sidebar({ snap, section, onNavigate, onAdd, unread }: {
  snap: Snapshot; section: NavSection; onNavigate: (s: NavSection) => void; onAdd: () => void; unread: number;
}) {
  const narrow = useNarrowWindow();
  // Preferência salva vale em janela larga. Em janela estreita ela recolhe sozinha; o botão abre só até a janela mudar de faixa.
  const [pref, setPref] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1');
  const [peek, setPeek] = useState(false);
  useEffect(() => setPeek(false), [narrow]);
  const collapsed = narrow ? !peek : pref;
  const [gameOpen, setGameOpen] = useState(true);
  const full = snap.accounts.length >= snap.maxAccounts;
  const open = snap.accounts.filter(isAccountOpen).length;
  const toggleCollapsed = () => {
    if (narrow) { setPeek((p) => !p); return; }
    setPref((c) => { localStorage.setItem(COLLAPSED_KEY, c ? '0' : '1'); return !c; });
  };
  const nav = (s: NavSection) => () => onNavigate(s);
  const addTitle = full ? `Limite de ${snap.maxAccounts} contas atingido` : 'Nova conta';

  return (
    <aside className={cn('m-2 mr-0 flex shrink-0 flex-col rounded-xl border border-sidebar-border bg-sidebar transition-[width]', collapsed ? 'w-[60px]' : 'w-[clamp(208px,15vw,248px)]')}>
      {/* faixa de arrasto: os botões de janela do macOS ficam aqui */}
      <div className="drag h-7 shrink-0 rounded-t-xl" aria-hidden />
      <div className={`flex h-11 shrink-0 items-center ${collapsed ? 'flex-col justify-center gap-2 px-2' : 'justify-between pl-4 pr-2'}`}>
        {!collapsed && <PokeAutoLogo />}
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expandir menu' : 'Recolher menu'}
          className="no-drag flex h-8 w-8 items-center justify-center rounded-md text-mute transition-colors hover:bg-raised hover:text-ink"
        ><PanelLeft size={17} aria-hidden /></button>
      </div>

      <nav aria-label="Principal" className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-3">
        <div className="flex shrink-0 flex-col gap-0.5">
          <NavButton collapsed={collapsed} icon={<Home {...filled} />} label="Início" active={section === 'home'} onClick={nav('home')} />
          <NavButton collapsed={collapsed} icon={<Backpack size={18} />} label="Drops e mochila" active={section === 'inventory'} onClick={nav('inventory')} />
          <NavButton collapsed={collapsed} icon={<Bell {...filled} />} label="Atividade" active={section === 'activity'} onClick={nav('activity')} trailing={!collapsed && <CountBadge n={unread} />} />
          <NavButton collapsed={collapsed} icon={<LayoutGrid {...filled} />} label="Catálogo" active={section === 'catalog'} onClick={nav('catalog')} />
          <NavButton collapsed={collapsed} icon={<ThumbsUp {...filled} />} label="Votar" active={section === 'vote'} onClick={nav('vote')} />
        </div>

        {/* só a lista de contas rola; Farming, Extensões e Configurações ficam sempre à vista, mesmo em janela baixa */}
        <div className="-mx-1 mt-4 min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1">
          {!collapsed && (
            <SectionLabel right={
              <button
                type="button" onClick={onAdd} disabled={full} title={addTitle} aria-label="Adicionar conta"
                className="flex h-7 w-7 items-center justify-center rounded-md text-ink-2 transition-colors hover:bg-raised hover:text-ink disabled:opacity-40"
              ><Plus size={16} aria-hidden /></button>
            }>Meus jogos</SectionLabel>
          )}

          <div className={`rounded-lg ${collapsed ? '' : 'mt-1 bg-raised/50 p-1'}`}>
            {collapsed ? (
              <NavButton collapsed icon={<PokeIdleIcon size={20} />} label={`PokeIdle, ${open} de ${snap.accounts.length} contas abertas`} active={section === 'accounts'} onClick={nav('accounts')} />
            ) : (
              <button
                type="button"
                onClick={() => setGameOpen((o) => !o)}
                aria-expanded={gameOpen}
                className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-body font-medium text-ink transition-colors hover:bg-sidebar-accent"
              >
                <PokeIdleIcon size={22} />
                <span className="min-w-0 flex-1 truncate">PokeIdle</span>
                <span className="pa-num text-xs text-mute" aria-label={`${open} de ${snap.accounts.length} contas abertas`}>{open}/{snap.accounts.length}</span>
                <ChevronDown size={15} aria-hidden className={`text-mute transition-transform ${gameOpen ? '' : '-rotate-90'}`} />
              </button>
            )}

            {(gameOpen || collapsed) && (
              <ul className="flex flex-col gap-0.5">
                {snap.accounts.map((a) => {
                  const active = section === 'accounts' && a.id === snap.selectedId;
                  const select = () => { void window.pokeauto.accounts.select(a.id); onNavigate('accounts'); };
                  const line = accountLine(snap, a);
                  const off = !a.active;
                  const power = () => void window.pokeauto.accounts.setActive(a.id, off);
                  // Arquivar é reversível: faz na hora e oferece Desfazer no toast (no lugar de um confirm).
                  const archive = async () => {
                    await window.pokeauto.accounts.remove(a.id, { keepData: true });
                    toast({ title: `${a.label} arquivada`, detail: 'Login e configurações guardados', action: { label: 'Desfazer', onClick: () => void window.pokeauto.accounts.restore(a.id) } });
                  };
                  const action = 'flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-strong';
                  return (
                    <li key={a.id} className="group relative">
                      <button
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        aria-label={collapsed ? `${a.label}, ${line}` : undefined}
                        title={collapsed ? `${a.label} · ${line}` : undefined}
                        onClick={select}
                        className={`flex w-full items-center gap-2.5 rounded-md text-left transition-colors ${collapsed ? 'h-10 justify-center' : `h-10 px-2 ${off ? 'pr-10' : 'pr-8'}`} ${active ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/60'}`}
                      >
                        <AccountAvatar account={a} size={collapsed ? 28 : 26} dot={accountDot(a)} ring={active ? 'border-strong' : 'border-sidebar'} />
                        {!collapsed && (
                          <span className="min-w-0 flex-1 leading-tight">
                            <span className="block truncate text-body text-ink">{a.label}</span>
                            <span className="block truncate text-micro text-mute">{line}</span>
                          </span>
                        )}
                      </button>
                      {!collapsed && (
                        // Desligada: "Ligar" fica sempre à vista. Ligada: desligar e arquivar aparecem no hover ou no foco.
                        <div className={`absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-md ${active ? 'bg-sidebar-accent' : 'group-focus-within:bg-sidebar-accent group-hover:bg-sidebar-accent'}`}>
                          <button
                            type="button"
                            title={off ? 'Ligar a conta' : 'Desligar sem apagar nada'}
                            aria-label={off ? `Ligar ${a.label}` : `Desligar ${a.label}`}
                            onClick={power}
                            className={`${action} ${off ? 'text-brand hover:text-brand-hover' : 'text-ink-2 opacity-0 hover:text-ink group-focus-within:opacity-100 group-hover:opacity-100'}`}
                          ><Power size={14} aria-hidden /></button>
                          <button
                            type="button"
                            title="Arquivar conta (mantém login e configurações)"
                            aria-label={`Arquivar ${a.label}`}
                            onClick={() => void archive()}
                            className={`${action} hidden text-ink-2 hover:text-ink group-focus-within:flex group-hover:flex`}
                          ><Archive size={14} aria-hidden /></button>
                        </div>
                      )}
                    </li>
                  );
                })}
                <li>
                  <button
                    type="button"
                    onClick={onAdd}
                    disabled={full}
                    title={addTitle}
                    aria-label={collapsed ? 'Nova conta' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-md text-left text-body text-ink-2 transition-colors hover:bg-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent ${collapsed ? 'h-10 justify-center' : 'h-10 px-2'}`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong" aria-hidden><Plus size={14} /></span>
                    {!collapsed && 'Nova conta'}
                  </button>
                </li>
                {!collapsed && <ArchivedList snap={snap} />}
              </ul>
            )}
          </div>
        </div>

        <div className="shrink-0 pt-4">
          {!collapsed && <SectionLabel>Farming</SectionLabel>}
          <div className="flex flex-col gap-0.5">
            <NavButton collapsed={collapsed} icon={<PlatformIcon platform="twitch" size={17} mono />} label="Twitch" active={section === 'farming-twitch'} onClick={nav('farming-twitch')} trailing={!collapsed && <FarmState platform="twitch" snap={snap} />} />
            <NavButton collapsed={collapsed} icon={<PlatformIcon platform="kick" size={15} mono />} label="Kick" active={section === 'farming-kick'} onClick={nav('farming-kick')} trailing={!collapsed && <FarmState platform="kick" snap={snap} />} />
          </div>
        </div>

        <Separator className="-mx-3 mt-3 w-auto! bg-line-subtle" />
        <div className="flex shrink-0 flex-col gap-0.5 pt-3">
          <NavButton collapsed={collapsed} icon={<Puzzle {...filled} />} label="Extensões" active={section === 'extensions'} onClick={nav('extensions')} />
          <NavButton collapsed={collapsed} icon={<Settings size={18} strokeWidth={2} />} label="Configurações" active={section === 'settings'} onClick={nav('settings')} />
        </div>
      </nav>

      {/* Rodapé de uma linha: a explicação da sessão local fica no title, não em duas linhas fixas */}
      <div
        className={`flex h-12 shrink-0 items-center gap-2.5 border-t border-line-subtle ${collapsed ? 'justify-center px-2' : 'px-4'}`}
        title="Sessão local · dados só neste computador"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-strong" aria-hidden><BrandMark size={15} /></span>
        {collapsed ? <span className="sr-only">Sessão local, dados só neste computador</span> : (
          <span className="min-w-0 truncate text-xs text-mute">Sessão local</span>
        )}
      </div>
    </aside>
  );
}
