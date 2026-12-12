import { Cpu, Monitor, Power, RefreshCw, Skull, Swords, Volume2, VolumeX } from 'lucide-react';
import { AccountAvatar } from './AccountAvatar';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AccountView, AccountsLayout, Bounds, NavSection, Snapshot } from '../../shared/types';
import { fmt, fmtCompact, fmtDur } from '../lib/store';
import { accountDot, automationStop } from './shellData';
import { boostIcon } from '../lib/gameIcons';
import { BallImage, GameImg } from './GameIcon';
import { Banner, Details, Metric } from './kit';
import { Badge } from '@/components/shadcn/badge';
import { buttonVariants } from '@/components/shadcn/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/shadcn/sheet';
import { cn } from '@/lib/utils';
import { AutopilotTab } from './AutopilotTab';
import { GameChannelsTab } from './GameChannelsTab';
import { AccountTabs, Badges, GameTopBar, NavBar, type GameTab } from './GameHeader';
import { GameExtensionsTab, GameHoursTab } from './GameInfoTabs';
import { Block, LightBag } from './LightBag';
import { WalletSlots } from './TrainerCard';
import { ObjectivesPanel } from './ObjectivesPanel';
import { Button, Empty, ModeBadge, PageHeader, StatusBadge } from './ui';

function HuntBar({ account }: { account: AccountView }) {
  const [slug, setSlug] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [, tick] = useState(0);
  const light = account.mode === 'light';
  // Modo Leve: hunt.select pelo WebSocket. Visual: abre o atalho oficial /app?hunt=<slug> na janela do jogo.
  const ready = account.active && account.status !== 'terminal' && (!light || account.status === 'online');
  const listId = `hunts-${account.id}`;
  const sw = light ? account.huntSwitch : null;
  const pending = !!sw && (sw.state === 'waiting' || sw.state === 'sent');
  // Contagem viva enquanto o pedido espera a trava do jogo.
  useEffect(() => {
    if (!pending || !sw?.retryAt) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [pending, sw?.retryAt]);
  // Só as hunts liberadas no nível da conta (nível desconhecido: mostra todas).
  const hunts = useMemo(
    () => account.hunts.filter((h) => !account.level || h.minLevel <= account.level),
    [account.hunts, account.level],
  );
  const send = async () => {
    const value = slug.trim().toLowerCase();
    if (!ready || !value) return;
    const r = await window.pokeauto.accounts.selectHunt(account.id, value);
    setMsg(r.ok ? { ok: true, text: r.message ?? `Hunt pedida: ${value}` } : { ok: false, text: r.error ?? 'Falhou' });
  };
  // Pedido em andamento no Modo Leve: o texto vivo vem do main (aguardando trava, enviado, confirmado, recusado).
  const live = sw && (pending || (msg?.ok && sw.slug === slug.trim().toLowerCase()))
    ? { ok: sw.state !== 'failed', text: sw.message }
    : msg;
  const wait = pending && sw?.retryAt ? Math.max(0, Math.ceil((sw.retryAt - Date.now()) / 1000)) : 0;
  if (!ready) return null;
  return (
    <div className="flex flex-col gap-1 border-b border-line-subtle px-2 py-2 @min-[32rem]:flex-row @min-[32rem]:flex-wrap @min-[32rem]:items-center @min-[32rem]:gap-x-3 @min-[32rem]:px-4">
      {light && account.huntSlug && <span className="min-w-0 text-xs text-ink-2 [overflow-wrap:anywhere] @min-[32rem]:max-w-1/2">Agora · {account.huntSlug}</span>}
      <form className="flex min-w-0 flex-1 items-center gap-1 @min-[20rem]:gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <span className="hidden font-mono text-xs text-ink-2 @min-[16rem]:inline" aria-hidden>/hunt</span>
        <input
          list={listId}
          aria-label={`Hunt para ${account.label}`}
          className="min-w-0 flex-1 py-1 text-xs"
          placeholder={light ? 'Hunt' : 'Hunt visual'}
          value={slug}
          disabled={!ready}
          onChange={(e) => { setSlug(e.target.value); setMsg(null); }}
        />
        <datalist id={listId}>{hunts.map((h) => <option key={h.slug} value={h.slug}>{h.name} · nv {h.minLevel}</option>)}</datalist>
        {pending
          ? <Button small onClick={() => { void window.pokeauto.accounts.cancelHunt(account.id); setMsg(null); }} title="Desistir da troca pendente">Cancelar</Button>
          : <Button small type="submit" disabled={!ready || !slug.trim()}>Ir</Button>}
      </form>
      {live && (
        <p role="status" className={`mt-1 w-full text-micro [overflow-wrap:anywhere] ${live.ok ? (sw?.state === 'confirmed' || !light ? 'text-ok' : 'text-warn') : 'text-danger'}`}>
          {live.text}{wait > 0 && <span className="tabular-nums"> · tento de novo em {wait >= 60 ? `${Math.floor(wait / 60)} min ${String(wait % 60).padStart(2, '0')} s` : `${wait} s`}</span>}
        </p>
      )}
    </div>
  );
}

function LightPanel({ account }: { account: AccountView }) {
  const m = account.metrics;
  return (
    <div className="@container flex h-full flex-col gap-3 overflow-y-auto p-3">
      <WalletSlots a={account} cols="grid-cols-2 @min-[20rem]:grid-cols-3 @min-[30rem]:grid-cols-5" />
      <Block title="Nesta sessão" aside={<span className="pa-num">{fmtDur(Date.now() - m.startedAt)}{!account.extensions.huntBar && account.huntSlug ? ` · /hunt ${account.huntSlug}` : ''}</span>}>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <Metric size="sm" tone="xp" icon={<GameImg src={boostIcon('pokexp')} size={14} />} label="XP/h" value={fmtCompact(m.xpPerHour)} />
          <Metric size="sm" tone={m.wipes > 0 ? 'danger' : undefined} icon={<Skull size={12} />} label="Wipes" value={m.wipes} />
        </div>
        <Details summary="Mais números" className="mt-3">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3 @min-[22rem]:grid-cols-3">
            <Metric size="sm" icon={<GameImg src={boostIcon('xp')} size={14} />} label="Nível" value={account.level || '—'} />
            <Metric size="sm" icon={<Swords size={12} />} label="Abates/h" value={fmtCompact(m.killsPerHour)} />
            <Metric size="sm" icon={<BallImage id={1} size={14} />} label="Capturas" value={fmt(m.captures)} />
            <Metric size="sm" tone={m.shinies > 0 ? 'gold' : undefined} icon={<GameImg src={boostIcon('shiny')} size={14} />} label="Shinies" value={m.shinies} />
            <Metric size="sm" label="Vendas" value={fmt(m.sales)} />
          </div>
        </Details>
      </Block>
      {account.bag && <LightBag bag={account.bag} />}
    </div>
  );
}

/** Conta bloqueada ou reconectando: a faixa diz o que houve e traz o botão que resolve. */
function ConnBanner({ account, onReview }: { account: AccountView; onReview?: () => void }) {
  const visual = account.mode === 'visual';
  const retry = () => void (visual ? window.pokeauto.accounts.reload(account.id) : window.pokeauto.accounts.reconnect(account.id));
  if (account.status === 'terminal') {
    return <Banner className="m-2 mb-0" tone="danger" title="Sessão bloqueada pelo jogo." action={<Button small onClick={retry}><RefreshCw size={12} aria-hidden />Reconectar</Button>}>{account.statusDetail ?? 'Outra aba ou aparelho pode ter entrado nesta conta.'}</Banner>;
  }
  const stop = automationStop(account);
  if (stop && account.status === 'online') {
    return (
      <Banner className="m-2 mb-0" tone={account.automation.halted ? 'danger' : 'warn'}
        title={`Conectada · ${stop}`} action={onReview && <Button small onClick={onReview}>Revisar</Button>}>
        {account.automation.halted ?? account.statusDetail}
      </Banner>
    );
  }
  if (account.status === 'reconnecting' || account.statusDetail) {
    return <Banner className="m-2 mb-0" tone="warn" title={account.status === 'reconnecting' ? 'Reconectando…' : 'Atenção'}>{account.statusDetail}</Banner>;
  }
  if (!visual && account.status !== 'online') {
    return <p role="status" className="px-3 py-2 text-xs text-ink-2">{account.status === 'connecting' ? 'Conectando…' : 'Sem conexão'}</p>;
  }
  return null;
}

/** Conta desligada: nada roda, mas login e configurações continuam guardados. */
function OffPanel({ account }: { account: AccountView }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <span className="grid h-10 w-10 place-items-center rounded-full border border-line bg-strong text-ink-2" aria-hidden><Power size={16} /></span>
      <div>
        <p className="text-sm font-medium text-ink">{account.label} está desligada</p>
        <p className="mt-1 max-w-[30ch] text-pretty text-xs text-mute">Sem janela do jogo e sem conexão. O login e as configurações continuam guardados.</p>
      </div>
      <Button small variant="primary" onClick={() => void window.pokeauto.accounts.setActive(account.id, true)} title="Liga a conta no modo em que ela estava">
        <Power size={12} aria-hidden />Ligar
      </Button>
    </div>
  );
}

const iconBtn = cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'text-ink-2');

/** Uma conta na grade/colunas (com cabeçalho) ou em Foco (sem cabeçalho: os controles ficam na barra de navegação). */
function Cell({ account, selected, focus, wide, setRef, onSelect, onReview }: {
  account: AccountView; selected: boolean; focus: boolean; wide: boolean; onReview?: () => void; setRef: (id: string, el: HTMLDivElement | null) => void; onSelect: () => void;
}) {
  const off = !account.active;
  const visual = account.mode === 'visual' && !off;
  const [error, setError] = useState('');
  const toggle = async () => {
    setError('');
    const r = await window.pokeauto.accounts.setMode(account.id, visual ? 'light' : 'visual');
    if (!r.ok) setError(r.error ?? 'Falha ao trocar de modo');
  };
  return (
    <section
      aria-label={account.label}
      onMouseDown={onSelect}
      className={cn('@container flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-card', wide && 'col-span-2', selected && !focus ? 'border-line-active' : 'border-line-subtle')}
    >
      {!focus && (
        // Nome e estado ocupam o que sobra; com o cartão estreito (4 contas em Colunas) os controles descem para a linha de
        // baixo em vez de espremer o nome.
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line-subtle px-3 py-1.5">
          <AccountAvatar account={account} size={24} dot={accountDot(account)} ring="border-card" />
          <div className="flex min-w-[8.5rem] flex-1 items-center gap-2">
            <span className="min-w-0 truncate text-body font-semibold text-ink" title={account.nick ? `${account.label} · ${account.nick}` : account.label}>{account.label}</span>
            {off ? <Badge variant="neutral">Desligada</Badge> : <span className="hidden shrink-0 @min-[20rem]:inline-flex"><StatusBadge status={account.status} /></span>}
            <span className="hidden shrink-0 items-center gap-1.5 @min-[30rem]:flex"><ModeBadge mode={account.autopilot.mode} /><Badges account={account} /></span>
          </div>
          {/* Desligada: o "Ligar" fica no corpo do cartão (OffPanel), que também aparece em Foco. */}
          {!off && (
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              {visual && (
                <button
                  type="button"
                  aria-pressed={account.muted}
                  aria-label={account.muted ? `Ativar o som de ${account.label}` : `Silenciar ${account.label}`}
                  title={account.muted ? 'Ativar o som' : 'Silenciar esta conta'}
                  onClick={() => void window.pokeauto.accounts.setMuted(account.id, !account.muted)}
                  className={iconBtn}
                >{account.muted ? <VolumeX size={14} aria-hidden /> : <Volume2 size={14} aria-hidden />}</button>
              )}
              <button
                type="button"
                aria-label={visual ? `Recarregar o jogo de ${account.label}` : `Reconectar ${account.label}`}
                title={visual ? 'Recarregar o jogo' : 'Reconectar o WebSocket'}
                onClick={() => void (visual ? window.pokeauto.accounts.reload(account.id) : window.pokeauto.accounts.reconnect(account.id))}
                className={iconBtn}
              ><RefreshCw size={14} aria-hidden /></button>
              <button
                type="button"
                aria-label={`Desligar ${account.label}`}
                title="Desligar sem apagar nada (fecha a janela e a conexão)"
                onClick={() => void window.pokeauto.accounts.setActive(account.id, false)}
                className={iconBtn}
              ><Power size={14} aria-hidden /></button>
              <Button small onClick={() => void toggle()} title={visual ? 'Fecha a janela do jogo e libera RAM/CPU' : 'Reabre a janela do jogo'}>
                {visual
                  ? <><Cpu size={12} aria-hidden /><span className="hidden @min-[26rem]:inline">Modo leve</span><span className="sr-only @min-[26rem]:hidden">Modo leve</span></>
                  : <><Monitor size={12} aria-hidden /><span className="hidden @min-[26rem]:inline">Modo visual</span><span className="sr-only @min-[26rem]:hidden">Modo visual</span></>}
              </Button>
            </div>
          )}
        </header>
      )}
      {!focus && !off && account.extensions.huntBar && <HuntBar account={account} />}
      {error && <p role="alert" className="border-b border-line-subtle bg-danger-bg px-3 py-1.5 text-xs text-danger">{error}</p>}
      {!off && <ConnBanner account={account} onReview={onReview} />}
      {off
        ? <div className="min-h-0 flex-1"><OffPanel account={account} /></div>
        : visual
          ? <div ref={(el) => setRef(account.id, el)} className="min-h-0 flex-1 bg-recess" aria-label={`Janela do jogo de ${account.label}`} />
          : <div className="min-h-0 flex-1"><LightPanel account={account} /></div>}
    </section>
  );
}

let pendingTab: GameTab | null = null;
/** Pede que a tela Contas abra numa aba (ex.: Extensões > "Abrir o Autopilot"). Vale para a próxima montagem. */
export function openGameTab(t: GameTab) { pendingTab = t; }

/** Abaixo desta largura útil (px CSS) o painel de Objetivos deixa de dividir a tela com o jogo e vira gaveta. */
const DRAWER_BELOW = 1000;

/**
 * Linhas e colunas da grade pelo número de contas: uma conta ocupa tudo, duas lado a lado, três ou quatro em 2x2.
 * Com três, a terceira ocupa a linha de baixo inteira (col-span-2 no Cell): a grade fica sem buraco.
 */
function gridShape(layout: AccountsLayout, count: number): string {
  if (layout === 'focus' || count <= 1) return 'grid-cols-1 grid-rows-1';
  if (layout === 'columns') return 'grid-flow-col auto-cols-fr grid-rows-1';
  return count === 2 ? 'grid-cols-2 grid-rows-1' : 'grid-cols-2 grid-rows-2';
}

export function AccountsView({ snap, layout, onLayout, suspended, onNavigate }: {
  snap: Snapshot; layout: AccountsLayout; onLayout: (l: AccountsLayout) => void; suspended: boolean;
  /** Navegação do app (Votar, Extensões). Sem ela, os atalhos que dependem dela somem. */
  onNavigate?: (s: NavSection) => void;
}) {
  const [tab, setTab] = useState<GameTab>(() => { const t = pendingTab ?? 'accounts'; pendingTab = null; return t; });
  // Largura >= DRAWER_BELOW: painel de Objetivos encaixado ao lado. Abaixo, vira gaveta por cima (aberta só sob demanda).
  const [docked, setDocked] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [navError, setNavError] = useState('');
  // ref por estado: a linha só existe depois que há contas, e o observer precisa ligar nesse momento.
  const [rowEl, setRowEl] = useState<HTMLDivElement | null>(null);
  const [rowWidth, setRowWidth] = useState(0);
  useLayoutEffect(() => {
    if (!rowEl) return;
    const ro = new ResizeObserver(() => setRowWidth(rowEl.getBoundingClientRect().width));
    ro.observe(rowEl);
    setRowWidth(rowEl.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, [rowEl]);
  const narrow = rowWidth > 0 && rowWidth < DRAWER_BELOW;
  const objectivesOpen = narrow ? drawer : docked;
  const toggleObjectives = () => (narrow ? setDrawer((o) => !o) : setDocked((o) => !o));
  const closeObjectives = () => (narrow ? setDrawer(false) : setDocked(false));
  const refs = useRef(new Map<string, HTMLDivElement>());
  const setRef = (id: string, el: HTMLDivElement | null) => { if (el) refs.current.set(id, el); else refs.current.delete(id); };

  const selected = snap.accounts.find((a) => a.id === snap.selectedId) ?? snap.accounts[0];
  const visible = useMemo(() => {
    if (layout === 'focus') return selected ? [selected] : [];
    return snap.accounts;
  }, [layout, snap.accounts, selected]);

  // As views nativas ficam por cima do HTML: só existem com a aba Contas aberta, sem folha de Autopilot/Alertas e sem modal.
  // A gaveta de Objetivos fica por cima do HTML, mas as views nativas ficam por cima de tudo: com a gaveta aberta elas saem de cena.
  const drawerOpen = narrow && drawer;
  const showGame = tab === 'accounts' && !suspended && !drawerOpen;

  // Quem está na aba Contas (mesmo em Modo Leve, sem view): o main usa isso para trazer de volta o Leve automático.
  const visibleKey = showGame ? visible.map((a) => a.id).join(',') : '';
  useEffect(() => {
    window.pokeauto.ui.setVisibleAccounts(visibleKey ? visibleKey.split(',') : []);
    return () => window.pokeauto.ui.setVisibleAccounts([]);
  }, [visibleKey]);

  // Chave estável: só reexecuta quando muda quem tem janela visual na tela.
  const key = visible.map((a) => `${a.id}:${a.mode}:${a.active}:${a.extensions.huntBar}`).join('|') + `|${layout}|${showGame}|${narrow ? 'n' : docked ? 'd' : 'c'}`;

  /*
   * A view nativa tem que ocupar exatamente o retângulo do placeholder. O retângulo é reportado de novo quando:
   * o placeholder ou qualquer ancestral muda de tamanho (janela, sidebar recolhida, painel Objetivos abrindo), a janela
   * redimensiona, algo rola ou uma transição termina. Reportamos também após o layout assentar (rAF duplo e 150 ms),
   * pois a primeira medição pode vir antes de fontes e flex terminarem. A conversão CSS -> DIP (zoom da página) é do main.
   */
  useEffect(() => {
    if (!showGame) { window.pokeauto.ui.setViewBounds({}); return; }
    let raf = 0;
    let timer = 0;
    let last = '';
    const report = () => {
      const out: Record<string, Bounds> = {};
      for (const [id, el] of refs.current) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) out[id] = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
      const sig = JSON.stringify(out);
      if (sig === last) return;
      last = sig;
      window.pokeauto.ui.setViewBounds(out);
    };
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(report); };
    const settle = () => { schedule(); window.clearTimeout(timer); timer = window.setTimeout(report, 150); };
    report();
    settle();
    const ro = new ResizeObserver(schedule);
    const seen = new Set<Element>();
    for (const el of refs.current.values()) {
      for (let n: Element | null = el; n && !seen.has(n); n = n.parentElement) { seen.add(n); ro.observe(n); }
    }
    window.addEventListener('resize', settle);
    document.addEventListener('scroll', schedule, true);
    document.addEventListener('transitionend', schedule, true);
    void document.fonts?.ready.then(schedule);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      ro.disconnect();
      window.removeEventListener('resize', settle);
      document.removeEventListener('scroll', schedule, true);
      document.removeEventListener('transitionend', schedule, true);
    };
  }, [key, showGame]);
  useEffect(() => () => window.pokeauto.ui.setViewBounds({}), []);

  if (!snap.accounts.length) {
    return <div className="p-6"><PageHeader title="Contas" /><Empty>Nenhuma conta ainda. Adicione a primeira pelo + em “Meus jogos”.</Empty></div>;
  }

  const goTab = (t: GameTab) => setTab(t);
  const select = (id: string) => { if (id !== snap.selectedId) void window.pokeauto.accounts.select(id); };
  let content;
  if (tab === 'autopilot') {
    content = (
      <div className="flex min-h-0 flex-1 flex-col">
        <AccountTabs snap={snap} selectedId={selected.id} onSelect={select} />
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-2"><AutopilotTab account={selected} /></div>
      </div>
    );
  } else if (tab === 'hours') content = <GameHoursTab snap={snap} />;
  else if (tab === 'channels') content = <GameChannelsTab snap={snap} />;
  else if (tab === 'extensions') content = <GameExtensionsTab snap={snap} onOpenExtensions={onNavigate ? () => onNavigate('extensions') : undefined} />;
  else {
    const focus = layout === 'focus';
    content = (
      <div className="@container flex min-h-0 flex-1 flex-col">
        <AccountTabs snap={snap} selectedId={selected.id} onSelect={select} />
        {focus && <NavBar account={selected} onError={setNavError} />}
        {focus && selected.extensions.huntBar && <HuntBar key={selected.id} account={selected} />}
        {navError && <p role="alert" className="mx-4 mb-2 rounded-md bg-danger-bg px-3 py-1.5 text-xs text-danger">{navError}</p>}
        <div className={`grid min-h-0 flex-1 gap-3 px-4 pb-4 pt-1 ${gridShape(layout, visible.length)}`}>
          {visible.map((a, i) => (
            <Cell
              key={a.id} account={a} selected={a.id === selected.id} focus={focus}
              wide={layout === 'grid' && visible.length === 3 && i === 2}
              setRef={setRef} onSelect={() => select(a.id)}
              onReview={onNavigate && (async () => {
                await window.pokeauto.accounts.select(a.id);
                onNavigate('extensions');
              })}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <GameTopBar
        snap={snap}
        tab={tab}
        onTab={goTab}
        layout={layout}
        onLayout={onLayout}
        objectivesOpen={objectivesOpen}
        onObjectives={toggleObjectives}
      />
      <div ref={setRowEl} className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{content}</div>
        {objectivesOpen && !narrow && (
          <div className="flex shrink-0 py-3 pr-3">
            <ObjectivesPanel accountId={selected.id} routines={selected.automation?.routines} onClose={closeObjectives} onOpenVote={onNavigate ? () => onNavigate('vote') : undefined} />
          </div>
        )}
        <Sheet open={drawerOpen} onOpenChange={(o) => { if (!o) closeObjectives(); }}>
          <SheetContent side="right" showCloseButton={false} aria-describedby={undefined} className="w-[min(23.5rem,92%)] border-none bg-transparent p-3 shadow-none sm:max-w-none">
            <SheetTitle className="sr-only">Objetivos</SheetTitle>
            <ObjectivesPanel drawer accountId={selected.id} routines={selected.automation?.routines} onClose={closeObjectives} onOpenVote={onNavigate ? () => { closeObjectives(); onNavigate('vote'); } : undefined} />
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}
