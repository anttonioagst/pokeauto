import { Bell, ChevronRight, PictureInPicture2, Plus, Puzzle } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { LivePlatform, NavSection, ProcessCategory, Snapshot } from '../../shared/types';
import { CATEGORIES, categoryBreakdown, ownerBreakdown } from '../../shared/monitor';
import { livesPhase } from '../../shared/livesPhase';
import { fmt, fmtDur } from '../lib/store';
import { PlatformIcon, PokeIdleIcon } from './BrandIcons';
import { AccountAvatar } from './AccountAvatar';
import { AccountFarmCard } from './AccountFarmCard';
import { LootFeed } from './LootFeed';
import { FarmGoalGroups } from './farm/HomeGoals';
import { openGameTab } from './AccountsView';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { Details, EmptyState } from './kit';
import { Button } from './ui';
import { activeExtensions, automationStop, isAutomating, fmtMem, fmtPct, isAccountOpen, systemExtras } from './shellData';

const PLATFORM_NAME: Record<LivePlatform, string> = { twitch: 'Twitch', kick: 'Kick' };

const CAT: Record<ProcessCategory, { label: string; color: string }> = {
  accounts: { label: 'Contas', color: 'bg-ink' },
  twitch: { label: 'Twitch', color: 'bg-twitch' },
  kick: { label: 'Kick', color: 'bg-kick' },
  app: { label: 'PokeAuto', color: 'bg-mute' },
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Pontos de hoje numa plataforma: mostra número quando há login ou pontos; senão o traço "—". */
function platformToday(snap: Snapshot, p: LivePlatform) {
  const t = snap.lives.today[p];
  const auth = snap.lives.auth[p];
  const has = auth.connected || t.points > 0;
  // Antes da primeira checagem do login não dá para dizer "sem login".
  const checking = !auth.connected && auth.checkedAt == null && snap.config.lives.platforms[p]?.enabled;
  const noLogin = checking ? 'checando login…' : 'sem login';
  return {
    value: has ? fmt(t.points) : null,
    sub: auth.connected ? (t.watchedMs > 0 ? `pontos · ${fmtDur(t.watchedMs)}` : 'pontos hoje') : t.points > 0 ? `pontos · ${noLogin}` : noLogin,
    noLogin,
    checking,
  };
}

const Dash = () => <span aria-hidden className="mb-2.5 mt-4 block h-[3px] w-6 rounded-full bg-mute" />;

/* ---------- Topo ---------- */

function StatCard({ icon, label, value, sub, onClick }: { icon: ReactNode; label: string; value: string | null; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 flex-col rounded-lg border border-line bg-card px-3.5 py-3 text-left transition-colors hover:border-line-strong hover:bg-raised"
    >
      <span className="flex min-w-0 items-center gap-2 text-body text-ink-2"><span className="flex w-4 shrink-0 justify-center text-ink-2" aria-hidden>{icon}</span><span className="truncate">{label}</span></span>
      {value == null ? <Dash /> : <span className="pa-stat mt-1.5 truncate text-2xl text-ink" title={value}>{value}</span>}
      <span className="mt-1 truncate text-xs text-mute" title={sub}>{sub}</span>
    </button>
  );
}

function heroTitle(snap: Snapshot, running: number): string {
  if (!snap.accounts.length) return 'Nenhuma conta ainda';
  const blocked = snap.accounts.filter((a) => a.active && (a.status === 'terminal' || a.automation.halted)).length;
  if (blocked) return `Atenção em ${plural(blocked, 'conta', 'contas')}`;
  if (snap.config.automationPaused) return 'Pausa global';
  if (snap.accounts.some((a) => a.active && automationStop(a))) return 'Há automações pausadas';
  if (snap.accounts.some((a) => a.active && (a.status === 'connecting' || a.status === 'reconnecting'))) return 'Conectando…';
  return running ? 'Automação em andamento' : 'Nenhuma conta automatizando';
}

interface Pending { id: string; tone: 'danger' | 'warn' | 'info'; icon: ReactNode; text: string; action: string; onClick: () => void }

/** O que precisa de você agora, do mais grave ao mais leve. Cada item leva à tela que resolve. */
function pendingItems(snap: Snapshot, onOpen: (s: NavSection) => void): Pending[] {
  const out: Pending[] = [];
  const openAccount = (id: string, target: 'accounts' | 'extensions' | 'autopilot' = 'accounts') => async () => {
    await window.pokeauto.accounts.select(id);
    if (target === 'autopilot') openGameTab('autopilot');
    onOpen(target === 'extensions' ? target : 'accounts');
  };
  for (const a of snap.accounts) {
    if (!a.active) continue;
    const stop = automationStop(a);
    if (a.status === 'terminal') out.push({ id: `t-${a.id}`, tone: 'danger', icon: <AccountAvatar account={a} size={20} />, text: `${a.label} bloqueada`, action: 'Ver conta', onClick: openAccount(a.id) });
    else if (stop) out.push({ id: `p-${a.id}`, tone: a.automation.halted ? 'danger' : 'warn', icon: <AccountAvatar account={a} size={20} />, text: `${a.label} · ${stop}`, action: 'Revisar', onClick: openAccount(a.id, 'extensions') });
    else if (a.status === 'reconnecting') out.push({ id: `r-${a.id}`, tone: 'warn', icon: <AccountAvatar account={a} size={20} />, text: `${a.label} reconectando`, action: 'Ver conta', onClick: openAccount(a.id) });
    else if (a.automation.economy?.team?.level === 'struggling') out.push({ id: `s-${a.id}`, tone: 'warn', icon: <AccountAvatar account={a} size={20} />, text: `Time de ${a.label} não aguenta a hunt`, action: 'Autopilot', onClick: openAccount(a.id, 'autopilot') });
  }
  for (const p of ['twitch', 'kick'] as const) {
    const t = platformToday(snap, p);
    if (snap.config.lives.enabled && snap.config.lives.platforms[p]?.enabled && !snap.lives.auth[p].connected && !t.checking) {
      out.push({ id: `l-${p}`, tone: 'info', icon: <PlatformIcon platform={p} size={p === 'kick' ? 11 : 13} />, text: `${PLATFORM_NAME[p]} sem login`, action: 'Entrar', onClick: () => onOpen(p === 'twitch' ? 'farming-twitch' : 'farming-kick') });
    }
  }
  return out.sort((a, b) => Number(b.tone === 'danger') - Number(a.tone === 'danger'));
}

const PENDING_TONE: Record<Pending['tone'], string> = {
  danger: 'border-danger/30 bg-danger-bg text-danger',
  warn: 'border-warn/30 bg-warn-bg text-warn',
  info: 'border-line bg-raised text-ink-2',
};

function PendingStrip({ items }: { items: Pending[] }) {
  if (!items.length) {
    return null;
  }
  return (
    <ul aria-label="Pendências" className="mt-4 flex flex-wrap gap-2">
      {items.map((p) => (
        <li key={p.id}>
          <button type="button" onClick={p.onClick} className={`group inline-flex min-h-9 items-center gap-2 rounded-md border pl-2 pr-2.5 text-body transition-colors hover:brightness-125 ${PENDING_TONE[p.tone]}`}>
            <span className="flex shrink-0 items-center" aria-hidden>{p.icon}</span>
            <span className="font-medium">{p.text}</span>
            <span className="flex items-center gap-0.5 text-ink-2 group-hover:text-ink">· {p.action}<ChevronRight size={14} aria-hidden /></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Hero({ snap, unread, onOpen, onAdd }: { snap: Snapshot; unread: number; onOpen: (s: NavSection) => void; onAdd: () => void }) {
  const open = snap.accounts.filter(isAccountOpen).length;
  const connected = snap.accounts.filter((a) => a.active && a.status === 'online').length;
  const running = snap.config.automationPaused ? 0 : snap.accounts.filter(isAutomating).length;
  const lives = snap.lives.sessions.length;
  const starting = !lives && livesPhase(snap.lives, snap.config.lives) === 'starting';
  const ext = activeExtensions(snap);
  const tw = platformToday(snap, 'twitch');
  const kk = platformToday(snap, 'kick');
  const pending = pendingItems(snap, onOpen);
  return (
    <section className="@container rounded-xl border border-line bg-panel/60 p-5 @min-[40rem]:p-6">
      <h1 className="pa-h2 text-ink">{heroTitle(snap, running)}</h1>
      {snap.accounts.length > 0 && <p className="mt-1 text-body text-mute">
        {plural(connected, 'conta conectada', 'contas conectadas')} · {running} automatizando · {lives ? plural(lives, 'live tocando', 'lives tocando') : starting ? 'farming de lives iniciando…' : 'nenhuma live tocando'}
      </p>}
      {snap.accounts.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={<PokeIdleIcon size={40} />} title="Adicione a primeira conta do PokeIdle" action={<Button variant="primary" onClick={onAdd}><Plus size={14} aria-hidden />Nova conta</Button>}>
            Você faz login no jogo uma vez; depois o PokeAuto farma, captura e junta os bônus de live.
          </EmptyState>
        </div>
      ) : <PendingStrip items={pending} />}
      <div className="mt-5 grid grid-cols-2 gap-3 @min-[34rem]:grid-cols-3 @min-[48rem]:grid-cols-5">
        <StatCard icon={<PokeIdleIcon size={16} />} label="Contas" value={fmt(open)} sub={`de ${snap.accounts.length} ${open === 1 ? 'aberta' : 'abertas'}`} onClick={() => onOpen('accounts')} />
        <StatCard icon={<PlatformIcon platform="twitch" size={14} />} label="Twitch" value={tw.value} sub={tw.sub} onClick={() => onOpen('farming-twitch')} />
        <StatCard icon={<PlatformIcon platform="kick" size={12} />} label="Kick" value={kk.value} sub={kk.sub} onClick={() => onOpen('farming-kick')} />
        <StatCard icon={<Puzzle size={14} fill="currentColor" />} label="Extensões" value={fmt(ext)} sub={ext === 1 ? 'ativa' : 'ativas'} onClick={() => onOpen('extensions')} />
        <StatCard icon={<Bell size={15} fill="currentColor" />} label="Atividade" value={fmt(unread)} sub={unread === 1 ? 'novidade' : 'novidades'} onClick={() => onOpen('activity')} />
      </div>
    </section>
  );
}

/* ---------- Colunas ---------- */

function Column({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <header className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="text-md font-semibold text-ink">{title}</h2>
        {right}
      </header>
      {children}
    </section>
  );
}

function AccountsSummary({ snap, onOpen, onAdd }: { snap: Snapshot; onOpen: (s: NavSection) => void; onAdd: () => void }) {
  const on = snap.floatingReportOpen;
  return (
    <Column
      title="Resumo das contas"
      right={
        <button
          type="button"
          aria-pressed={on}
          onClick={() => window.pokeauto.ui.setFloatingReport(!on)}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border px-2.5 text-xs transition-colors ${on ? 'border-primary/60 bg-primary/10 text-brand' : 'border-line bg-strong text-ink-2 hover:bg-hover hover:text-ink'}`}
        ><PictureInPicture2 size={13} aria-hidden />Relatório flutuante</button>
      }
    >
      {snap.accounts.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-line-strong p-5 text-body text-ink-2">
          Nenhuma conta ainda. Adicione a primeira para ver o farm dela aqui.
          <button type="button" onClick={onAdd} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 font-medium text-primary-foreground transition-colors hover:bg-brand">
            <Plus size={14} aria-hidden />Nova conta
          </button>
        </div>
      ) : (
        <FarmGoalGroups accounts={snap.accounts}>
          {(members) => (
            <div className="grid items-start gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,21rem),1fr))]">
              {members.map((a) => (
                <AccountFarmCard key={a.id} snap={snap} a={a} onOpen={() => { void window.pokeauto.accounts.select(a.id); onOpen('accounts'); }} />
              ))}
            </div>
          )}
        </FarmGoalGroups>
      )}
    </Column>
  );
}

/** Medidor em arco de 270°. `fraction` null desenha só o trilho (falta a referência total). */
function Gauge({ fraction, value, label }: { fraction: number | null; value: string; label: string }) {
  const r = 42, c = 2 * Math.PI * r, arc = c * 0.75;
  const f = fraction == null ? 0 : Math.min(1, Math.max(0, fraction));
  const a = (135 + 270 * f) * (Math.PI / 180);
  return (
    <div className="relative mx-auto h-[116px] w-[116px]">
      <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--bg-surface-hover)" strokeWidth="6" strokeLinecap="round" strokeDasharray={`${arc} ${c}`} transform="rotate(135 50 50)" />
        {fraction != null && (
          <>
            <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-primary)" strokeWidth="6" strokeLinecap="round" strokeDasharray={`${arc * f} ${c}`} transform="rotate(135 50 50)" />
            <circle cx={50 + r * Math.cos(a)} cy={50 + r * Math.sin(a)} r="4" fill="var(--text-primary)" />
          </>
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="pa-stat text-xl leading-none text-ink">{value}</span>
        <span className="mt-1 text-xs font-medium text-ink-2">{label}</span>
      </div>
    </div>
  );
}

function GaugeTile({ children, sub, trend }: { children: ReactNode; sub: string; trend: string }) {
  return (
    <div className="flex min-w-0 flex-col items-center rounded-lg bg-recess px-3 py-4 text-center">
      {children}
      <div className="mt-2 text-xs pa-mono text-ink-2">{sub}</div>
      <div className="mt-1 text-micro pa-mono text-mute">{trend}</div>
    </div>
  );
}

function Monitor({ snap }: { snap: Snapshot }) {
  const m = snap.systemMetrics;
  const ready = m.updatedAt > 0;
  const { cpuCores, systemRamMb } = systemExtras(snap);
  const hist = m.history ?? [];
  const by = categoryBreakdown(m.processes);
  const total = Math.max(1, m.totalRamMb);
  const used = CATEGORIES.filter((c) => by[c].ramMb > 0);
  const trend = (vals: number[], f: (n: number) => string) =>
    vals.length < 2 ? 'medindo…' : `pico ${f(Math.max(...vals))} em ${Math.max(1, Math.round((hist[hist.length - 1].t - hist[0].t) / 60000))} min`;

  return (
    <Column
      title="Monitor"
      right={<span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-mute"><span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden />ao vivo · a cada 5 s</span>}
    >
      <div className="rounded-xl border border-line bg-card p-4">
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr))]">
          <GaugeTile sub={cpuCores ? `dos ${cpuCores} núcleos` : 'processos do app'} trend={trend(hist.map((p) => p.cpu), fmtPct)}>
            <Gauge fraction={ready ? m.totalCpuPercent / (cpuCores ? cpuCores * 100 : 100) : null} value={ready ? fmtPct(m.totalCpuPercent) : '—'} label="CPU" />
          </GaugeTile>
          <GaugeTile
            sub={ready && systemRamMb ? `${fmtPct((m.totalRamMb / systemRamMb) * 100)} de ${fmtMem(systemRamMb)}` : 'usados pelo app'}
            trend={trend(hist.map((p) => p.ramMb), fmtMem)}
          >
            <Gauge fraction={ready && systemRamMb ? m.totalRamMb / systemRamMb : null} value={ready ? fmtMem(m.totalRamMb) : '—'} label="RAM" />
          </GaugeTile>
        </div>

        <div className="mt-4 px-1">
          <div className="mb-2 text-xs font-medium text-ink-2">Para onde vai a memória</div>
          {!ready ? <p className="text-xs text-mute">Aguardando a primeira leitura.</p> : (
            <>
              <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-hover" role="img" aria-label={used.map((c) => `${CAT[c].label} ${fmtMem(by[c].ramMb)}`).join(', ')}>
                {used.map((c) => <span key={c} className={`h-full ${CAT[c].color}`} style={{ width: `${(by[c].ramMb / total) * 100}%` }} />)}
              </div>
              <ul className="mt-3 grid gap-x-6 gap-y-1.5 text-body [grid-template-columns:repeat(auto-fit,minmax(8.5rem,1fr))]">
                {used.map((c) => (
                  <li key={c} className="flex items-center gap-2">
                    <span className={`h-2 w-2 shrink-0 rounded-[2px] ${CAT[c].color}`} aria-hidden />
                    <span className="text-ink-2">{CAT[c].label}</span>
                    <span className="pa-num ml-auto text-ink">{fmtMem(by[c].ramMb)}</span>
                  </li>
                ))}
              </ul>
              <Details summary="Por dono" className="mt-4"><OwnerList processes={m.processes} /></Details>
            </>
          )}
        </div>
      </div>
    </Column>
  );
}

const OWNERS_COLLAPSED = 6;

/** RAM por dono: cada live, cada conta, a interface e as partes do app (GPU, rede). */
function OwnerList({ processes }: { processes: Snapshot['systemMetrics']['processes'] }) {
  const [all, setAll] = useState(false);
  const owners = ownerBreakdown(processes);
  const shown = all ? owners : owners.slice(0, OWNERS_COLLAPSED);
  return (
    <div>
      <ul className="flex flex-col gap-1.5 text-body">
        {shown.map((o) => (
          <li key={o.owner} className="flex items-center gap-2">
            <span className={`h-2 w-2 shrink-0 rounded-[2px] ${CAT[o.category].color}`} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-ink-2">
              {o.owner}
              {o.count > 1 && <span className="text-mute"> · {o.count} processos</span>}
            </span>
            <span className="pa-num text-mute">{fmtPct(o.cpuPercent)}</span>
            <span className="pa-num w-16 text-right text-ink">{fmtMem(o.ramMb)}</span>
          </li>
        ))}
      </ul>
      {owners.length > OWNERS_COLLAPSED && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 rounded-sm text-xs text-ink-2 underline underline-offset-2 transition-colors hover:text-brand">
          {all ? 'Mostrar menos' : `Mostrar todos (${owners.length})`}
        </button>
      )}
    </div>
  );
}

/** Canais seguidos nas duas plataformas (página por plataforma; cai na lista legada se faltar). */
const channelCount = (snap: Snapshot) => {
  const p = snap.lives.platforms;
  return p ? p.twitch.channels.length + p.kick.channels.length : snap.lives.channels.length;
};

const LinkButton = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <button type="button" onClick={onClick} className="rounded-sm text-ink underline underline-offset-2 transition-colors hover:text-brand">{children}</button>
);

function Farming({ snap, onOpen }: { snap: Snapshot; onOpen: (s: NavSection) => void }) {
  const label = (id: string) => (id === 'twitch' ? 'Twitch' : id === 'kick' ? 'Kick' : snap.accounts.find((a) => a.id === id)?.label ?? id);
  const sessions = snap.lives.sessions;
  const go = (p: LivePlatform) => () => onOpen(p === 'twitch' ? 'farming-twitch' : 'farming-kick');
  const links = <><LinkButton onClick={go('twitch')}>Twitch</LinkButton> ou na <LinkButton onClick={go('kick')}>Kick</LinkButton></>;
  return (
    <Column title="Farming">
      <div className="rounded-xl border border-line bg-card p-4">
        <h3 className="text-xs font-medium text-ink-2">Hoje</h3>
        <div className="mt-3 grid grid-cols-2 gap-4">
          {(['twitch', 'kick'] as const).map((p) => {
            const t = platformToday(snap, p);
            return (
              <button key={p} type="button" onClick={go(p)} aria-label={`${PLATFORM_NAME[p]}: ${t.value ? `${t.value} ${t.sub}` : t.sub}`} className="-m-1.5 flex flex-col items-start rounded-md p-1.5 text-left transition-colors hover:bg-raised">
                <span className="flex items-center gap-2 text-body text-ink-2"><PlatformIcon platform={p} size={p === 'kick' ? 11 : 13} />{PLATFORM_NAME[p]}</span>
                {t.value == null ? <span aria-hidden className="mb-2 mt-3 block h-[2px] w-5 rounded-full bg-mute" /> : <span className="pa-stat mt-1 text-xl text-ink">{t.value}</span>}
                <span className="text-xs text-mute">{t.sub}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-5 border-t border-line-subtle pt-4">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-ink-2">Lives agora{sessions.length > 0 && <span className="pa-num text-mute">{sessions.length}</span>}</h3>
          {sessions.length === 0 ? (
            <p className="mt-2 text-pretty text-xs text-mute">
              {!channelCount(snap) ? <>Nenhum canal na lista. Adicione na {links}.</>
                : !snap.config.lives.enabled ? <>Farming desligado. Ligue na {links}.</>
                : livesPhase(snap.lives, snap.config.lives) === 'starting' ? 'Iniciando o farming…'
                : 'Nenhuma live tocando agora.'}
            </p>
          ) : (
            <ul className="mt-2 max-h-56 flex flex-col gap-1 overflow-y-auto overscroll-contain">
              {sessions.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={go(s.platform)} className="flex h-9 w-full items-center gap-2.5 rounded-md px-1.5 text-left text-body transition-colors hover:bg-raised">
                    <PlatformIcon platform={s.platform} size={s.platform === 'kick' ? 11 : 13} />
                    <span className="min-w-0 flex-1 truncate text-ink">{s.slug} <span className="text-mute">· {label(s.accountId)}</span></span>
                    <span className="pa-num shrink-0 text-xs text-ink-2">{fmtDur(s.watchedMs)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Column>
  );
}

export function HomeView({ snap, unread, onOpen, onAdd }: {
  snap: Snapshot; unread: number; onOpen: (s: NavSection) => void; onAdd: () => void;
}) {
  return (
    <div className="pa-page pb-10 pt-2">
      <Hero snap={snap} unread={unread} onOpen={onOpen} onAdd={onAdd} />
      {/* como no design antigo: contas à esquerda, Monitor e Farming ao lado em janela larga; empilha quando estreita */}
      <div className="@container mt-8">
        <div className="grid items-start gap-x-6 gap-y-8 @min-[52rem]:grid-cols-2 @min-[88rem]:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-8 @min-[52rem]:col-span-2 @min-[88rem]:col-span-1">
            {snap.accounts.length > 0 && <AccountsSummary snap={snap} onOpen={onOpen} onAdd={onAdd} />}
            {snap.accounts.length > 0 && (
              <Collapsible className="group/loot">
                <CollapsibleTrigger className="flex items-center gap-1.5 rounded-sm text-md font-semibold text-ink">
                  <ChevronDown size={15} aria-hidden className="-rotate-90 text-mute transition-transform group-data-[state=open]/loot:rotate-0" />
                  Capturas e drops
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-3"><LootFeed snap={snap} multi={snap.accounts.length > 1} onOpenAutopilot={() => { openGameTab('autopilot'); onOpen('accounts'); }} /></CollapsibleContent>
              </Collapsible>
            )}
          </div>
          <Monitor snap={snap} />
          <Farming snap={snap} onOpen={onOpen} />
        </div>
      </div>
    </div>
  );
}
