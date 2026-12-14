import { ArrowRight, Pause, Play, Plus, Puzzle, X } from 'lucide-react';
import { AccountAvatar } from './AccountAvatar';
import { DialogShell } from './DialogShell';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { MAX_SNIPER_TARGETS, type AccountView, type MarketConfig, type RoutineView, type RoutinesConfig, type SniperConfig, type Snapshot } from '../../shared/types';
import { fmt } from '../lib/store';
import { Badge } from '@/components/shadcn/badge';
import { Button as ShButton } from '@/components/shadcn/button';
import { Input } from '@/components/shadcn/input';
import { Switch as ShSwitch } from '@/components/shadcn/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { cn } from '@/lib/utils';
import { Banner, Details, Dot, Meter as Bar, Select, Switch, Tip } from './kit';
import { EXTENSIONS, type ExtensionMeta } from './ExtensionCovers';
import { PokeIdleIcon } from './BrandIcons';
import { MarketFarmPanel } from './farm-market';
import { Button, Card, Empty, Toggle } from './ui';

type Change =
  | { kind: 'Mercado'; patch: Partial<MarketConfig> }
  | { kind: 'Rotom Sniper'; patch: Partial<SniperConfig> }
  | { kind: 'Raid'; patch: Partial<RoutinesConfig> };

export function spendingWarning(account: AccountView, change: Change): string | null {
  if (change.kind === 'Raid') {
    const current = account.automation.routinesConfig;
    const next = { ...current, ...change.patch };
    if (next.raidSpendToken && (!current.raidSpendToken || (next.enabled && next.raid && !(current.enabled && current.raid)))) {
      return 'A inscrição automática pode consumir 1 Boss Token por edição do Raid.';
    }
  } else {
    if (change.kind === 'Rotom Sniper') {
      const before = account.automation.sniper;
      const after = { ...before, ...change.patch };
      if (after.autoUpgrades && !after.dryRun && after.enabled && (!before.autoUpgrades || before.dryRun || !before.enabled ||
          before.dailyGoldCap < after.dailyGoldCap || before.minGoldReserve > after.minGoldReserve)) {
        return 'O Sniper pode comprar fragmentos de bicicleta e chave mesmo com o Mercado em simulação. Até ' +
          fmt(Math.min(200000, after.dailyGoldCap, account.market.maxSpendPerDay)) + ' Gold por dia para melhorias. Reserva mínima de ' +
          fmt(Math.max(100000, after.minGoldReserve, account.market.minGoldReserve)) + ' Gold. Os alvos manuais do Sniper também usam dinheiro do jogo.';
      }
    }
    const current = change.kind === 'Mercado' ? account.market : account.automation.sniper;
    const next = { ...current, ...change.patch };
    if (!next.dryRun && (current.dryRun || (next.enabled && !current.enabled))) {
      if (change.kind === 'Mercado') {
        const m = account.market;
        return `Até ${fmt(m.maxListingsPerDay)} anúncios de itens por dia e compras de até ${fmt(m.maxSpendPerRun)} de ouro por rodada e ${fmt(m.maxSpendPerDay)} por dia. Reserva de ${fmt(m.minGoldReserve)} de ouro.`;
      }
      const c = account.automation.sniper;
      return `Compras de até ${fmt(c.dailyGoldCap)} de ouro por dia. Reserva de ${fmt(c.minGoldReserve)} de ouro.`;
    }
  }
  return null;
}

const ChangeContext = createContext<(change: Change) => void>(() => {});
const GuardContext = createContext<(accountId: string, change: Change) => void>(() => {});

/** Every spending change goes through here: a change that enables real orders asks for confirmation first. */
function SpendingGuard({ accounts, children }: { accounts: AccountView[]; children: ReactNode }) {
  const [pending, setPending] = useState<{ accountId: string; change: Change; warning: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const account = pending ? accounts.find((a) => a.id === pending.accountId) : undefined;
  const close = () => { if (!saving) { setPending(null); setFailed(false); } };
  async function save(accountId: string, change: Change) {
    setSaving(true);
    setFailed(false);
    try {
      const api = window.pokeauto;
      if (change.kind === 'Mercado') await api.market.set(accountId, change.patch);
      else if (change.kind === 'Rotom Sniper') await api.automation.setSniper(accountId, change.patch);
      else await api.automation.setRoutines(accountId, change.patch);
      setPending(null);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  const request = (accountId: string, change: Change) => {
    const target = accounts.find((a) => a.id === accountId);
    if (!target) return;
    setFailed(false);
    const warning = spendingWarning(target, change);
    if (warning) setPending({ accountId, change, warning });
    else void save(accountId, change);
  };
  const changed = pending && account && spendingWarning(account, pending.change) !== pending.warning;
  return (
    <GuardContext.Provider value={request}>
      {children}
      {pending && account ? (
        <DialogShell title={`Autorizar ações reais · ${pending.change.kind}`} onClose={close}>
          <div className="flex flex-col gap-3 px-6 py-5 text-sm text-ink-2">
            <p>Conta <strong className="text-ink">{account.label}</strong></p>
            <p>{pending.warning}</p>
            <Banner tone="warn" title="A próxima rodada já pode executar ações irreversíveis." />
            {(failed || changed) && <p role="alert" className="text-danger">{failed ? 'Falha ao salvar. Confira o modo antes de tentar de novo.' : 'Os limites ou o modo mudaram. Revise a configuração.'}</p>}
            <div className="flex justify-end gap-2">
              <ShButton variant="ghost" data-autofocus disabled={saving} onClick={close}>Cancelar</ShButton>
              <Button variant="danger" disabled={saving || failed || !!changed} onClick={() => void save(pending.accountId, pending.change)}>{saving ? 'Salvando…' : 'Autorizar ações reais'}</Button>
            </div>
          </div>
        </DialogShell>
      ) : failed && (
        <div className="fixed bottom-10 right-4 z-[60] w-[min(24rem,calc(100vw-2rem))]">
          <Banner tone="danger" title="Falha ao salvar. Confira a configuração." action={<ShButton variant="ghost" size="icon-sm" aria-label="Fechar aviso" onClick={() => setFailed(false)}><X aria-hidden /></ShButton>} />
        </div>
      )}
    </GuardContext.Provider>
  );
}

/** Binds the config cards below to the selected account. */
function AccountChanges({ accountId, children }: { accountId: string; children: ReactNode }) {
  const guard = useContext(GuardContext);
  return <ChangeContext.Provider value={(c) => guard(accountId, c)}>{children}</ChangeContext.Provider>;
}

function NumField({ label, value, suffix, onCommit, min = 0, max }: { label: string; value: number; suffix?: string; onCommit: (v: number) => void; min?: number; max?: number }) {
  return (
    <label className="block min-w-0 text-xs text-mute">
      {label}
      <span className="mt-1 flex items-center gap-1.5">
        <Input
          key={value}
          type="number"
          min={min}
          max={max}
          defaultValue={value}
          onBlur={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n !== value) onCommit(n); }}
          className="h-8 min-w-0 pa-num"
        />
        {suffix && <span className="shrink-0">{suffix}</span>}
      </span>
    </label>
  );
}

/** "12.000 de 200.000" com barra: contador de gasto do dia. */
function Meter({ label, used, cap, unit = '' }: { label: string; used: number; cap: number; unit?: string }) {
  const full = used >= cap;
  return (
    <div className="text-xs">
      <div className="flex justify-between gap-2 text-mute"><span className="min-w-0">{label}</span><span className={cn('pa-num', full ? 'text-warn' : 'text-ink-2')}>{fmt(used)} de {fmt(cap)}{unit}</span></div>
      <Bar className="mt-1" size="sm" label={label} value={cap > 0 ? Math.min(used, cap) : 1} max={cap > 0 ? cap : 1} tone={full ? 'warn' : 'accent'} />
    </div>
  );
}

const Warn = ({ children }: { children: React.ReactNode }) => <Banner tone="warn" className="mb-2" title={children} />;

function SafetyBar({ account }: { account: AccountView }) {
  const a = account.automation;
  const state = a.halted ? { cls: 'bg-danger-bg text-danger', text: `Parada por segurança: ${a.halted}` }
    : a.globalPaused ? { cls: 'bg-warn-bg text-warn', text: 'Pausado: "Pausar tudo" está ligado.' }
    : a.paused ? { cls: 'bg-warn-bg text-warn', text: 'Automação pausada nesta conta.' }
    : !a.online ? { cls: 'bg-raised text-mute', text: account.mode === 'light' ? 'Aguardando a conexão com o jogo.' : 'Modo visual: as automações rodam só no Modo Leve.' }
    : a.backoffUntil ? { cls: 'bg-warn-bg text-warn', text: `Muitas recusas seguidas do jogo; volto em ${Math.max(1, Math.ceil((a.backoffUntil - Date.now()) / 60_000))} min.` }
    : { cls: 'bg-ok/10 text-ok', text: 'Automação ativa nesta conta.' };
  const tone = a.halted ? 'danger' : state.cls.includes('warn') ? 'warn' : state.cls.includes('ok') ? 'ok' : 'info';
  return (
    <Banner
      className="mb-8"
      tone={tone}
      title={state.text}
      action={(
        <>
          <span className="pa-num text-xs text-mute" title="Mensagens automáticas no último minuto">{a.rate.lastMinute}/{a.rate.limit} msg/min</span>
          {a.halted
            ? <Button small onClick={() => void window.pokeauto.automation.resume(account.id)}>Retomar</Button>
            : <Button small onClick={() => void window.pokeauto.automation.pause(account.id, !a.paused)}>{a.paused ? <><Play size={12} aria-hidden />Retomar conta</> : <><Pause size={12} aria-hidden />Pausar conta</>}</Button>}
        </>
      )}
    />
  );
}

const STATE_VARIANT: Record<RoutineView['state'], 'ok' | 'brand' | 'warn' | 'danger' | 'neutral'> = {
  done: 'ok', running: 'brand', waiting: 'warn', blocked: 'danger', pending: 'neutral', unknown: 'neutral',
};
const STATE_LABEL: Record<RoutineView['state'], string> = {
  done: 'Feito', running: 'Fazendo', waiting: 'Aguardando', blocked: 'Parado', pending: 'Pendente', unknown: 'Sem dados',
};

function RoutineRow({ r, toggle, on, onToggle }: { r: RoutineView; toggle?: boolean; on?: boolean; onToggle?: (v: boolean) => void }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-body text-ink">{r.label}</span>
          <Badge variant={STATE_VARIANT[r.state]}>{r.state === 'done' && r.origin === 'game' ? 'Feito no jogo' : STATE_LABEL[r.state]}</Badge>
          {r.mode === 'manual' && <Badge variant="neutral">Manual</Badge>}
        </div>
        <p className="mt-0.5 truncate text-xs text-mute" title={r.message}>{r.message}</p>
      </div>
      {toggle && onToggle && <ShSwitch checked={!!on} aria-label={`Automatizar: ${r.label}`} onCheckedChange={onToggle} />}
    </li>
  );
}

const ROUTINE_TOGGLE: Partial<Record<RoutineView['id'], keyof RoutinesConfig>> = { passe: 'passe', prey: 'prey', potions: 'potions', raid: 'raid', showdown: 'showdown' };

function RoutinesCard({ account }: { account: AccountView }) {
  const a = account.automation;
  const c = a.routinesConfig;
  const request = useContext(ChangeContext);
  const set = (patch: Partial<RoutinesConfig>) => request({ kind: 'Raid', patch });
  return (
    <Card title="Rotinas diárias e semanais">
      <Toggle label="Fazer as rotinas sozinho" description="Uma ação por vez, com intervalo de pessoa. Confere no jogo se deu certo antes de marcar." checked={c.enabled} onChange={(v) => set({ enabled: v })} />
      <ul className="mt-1 divide-y divide-line-subtle border-t border-line">
        {a.routines.map((r) => {
          const key = ROUTINE_TOGGLE[r.id];
          return <RoutineRow key={r.id} r={r} toggle={!!key} on={key ? c[key] as boolean : undefined} onToggle={key ? (v) => set({ [key]: v }) : undefined} />;
        })}
      </ul>
      <div className="mt-2 border-t border-line pt-2">
        <Toggle
          label="Religar Poções, Revive e Voltar à hunt"
          description="Se estiverem desligados no jogo, liga de novo. Essas automações gastam poções e revives."
          checked={c.fixAutomations} onChange={(v) => set({ fixAutomations: v })}
        />
        <Toggle
          label="Gastar Boss Token na inscrição do Raid"
          description={`Desligado = só simula. Teto: 1 token por edição. Gastos nesta edição: ${a.spend.raidTokens}.`}
          checked={c.raidSpendToken} onChange={(v) => set({ raidSpendToken: v })}
        />
        {c.raidSpendToken && <Warn>A inscrição do Raid gasta 1 Boss Token e não tem volta.</Warn>}
      </div>
    </Card>
  );
}

function MarketCard({ account }: { account: AccountView }) {
  const m = account.market;
  const s = account.automation.spend;
  const request = useContext(ChangeContext);
  const set = (patch: Partial<MarketConfig>) => request({ kind: 'Mercado', patch });
  return (
    <Card title={`Mercado inteligente de ${account.label}`} right={<Tip label="Taxas e travas do mercado">Taxas: 15% em ouro e em itens; em gemas, pokémon paga 13% até 500, 10% de 500 a 5.000 e 7,5% acima. Stone comprada no mercado fica presa à conta. Se a conta pedir 2FA para anunciar, a automação para na primeira tentativa.</Tip>}>
      <p className="mb-2 text-xs text-ink-2">{account.automation.status.market}</p>
      <div className="divide-y divide-line">
        <Toggle label="Ativar mercado inteligente" description="Vende drops pelo preço das vendas reais (Tabela de preços e média vendida do jogo) e repõe suprimentos, sempre com trava anti-prejuízo." checked={m.enabled} onChange={(v) => set({ enabled: v })} />
        <div>
          <Toggle label="Simular anúncios e reposição" description="Esta opção vale para o Mercado. O Rotom Sniper tem controle próprio de compras." checked={m.dryRun} onChange={(v) => set({ dryRun: v })} />
          {!m.dryRun && <Warn>Simulação desligada: anúncios e compras reais vão para o jogo e não podem ser desfeitos.</Warn>}
        </div>
        <Toggle label="Vender drops pelo preço das vendas reais" checked={m.autoSellDrops} onChange={(v) => set({ autoSellDrops: v })} />
        <Toggle label="Repor suprimentos com trava de caixa" checked={m.autoRestockSupplies} onChange={(v) => set({ autoRestockSupplies: v })} />
      </div>
      <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(14rem,1fr))]">
        <Meter label="Anúncios hoje" used={s.listings} cap={s.listingsCap} />
        <Meter label="Ouro em reposição hoje" used={s.marketGold} cap={s.marketCap} />
      </div>
      <Details className="mt-3" summary={<>Limites · teto {fmt(m.maxSpendPerDay)}/dia · reserva {fmt(m.minGoldReserve)}</>}>
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr))]">
          <NumField label="Desconto sobre o preço de venda" suffix="%" value={m.discountPct} max={25} onCommit={(v) => set({ discountPct: v })} />
          <NumField label="Vendas mínimas para confiar" value={m.minSamples} min={1} onCommit={(v) => set({ minSamples: v })} />
          <NumField label="Margem mínima sobre o NPC" suffix="%" value={m.minProfitPct} onCommit={(v) => set({ minProfitPct: v })} />
          <NumField label="Reserva mínima de ouro" value={m.minGoldReserve} onCommit={(v) => set({ minGoldReserve: v })} />
          <NumField label="Teto de gasto por rodada" value={m.maxSpendPerRun} onCommit={(v) => set({ maxSpendPerRun: v })} />
          <NumField label="Teto de gasto por dia" value={m.maxSpendPerDay} onCommit={(v) => set({ maxSpendPerDay: v })} />
          <NumField label="Anúncios por dia" value={m.maxListingsPerDay} max={20} onCommit={(v) => set({ maxListingsPerDay: v })} />
        </div>
      </Details>
    </Card>
  );
}

function SniperCard({ account }: { account: AccountView }) {
  const a = account.automation;
  const c = a.sniper;
  const request = useContext(ChangeContext);
  const set = (patch: Partial<SniperConfig>) => request({ kind: 'Rotom Sniper', patch });
  const names = new Map(a.marketItems.map((i) => [i.id, i.name]));
  const [pick, setPick] = useState('');
  const free = a.marketItems.filter((i) => !c.targets.some((t) => t.itemId === i.id));
  const setTarget = (i: number, patch: Partial<SniperConfig['targets'][number]>) => set({ targets: c.targets.map((t, k) => (k === i ? { ...t, ...patch } : t)) });
  return (
    <Card title={`Rotom Sniper de ${account.label}`} right={<Tip label="Como o Sniper compra">Usa a compra em lote do próprio mercado: o jogo nunca cobra acima do preço máximo nem do total combinado. Se a conta pedir 2FA para comprar, o Sniper para na primeira tentativa.</Tip>}>
      <p className="mb-2 text-xs text-ink-2">{a.status.sniper}</p>
      <div className="divide-y divide-line">
        <Toggle label="Comprar fragmentos para a primeira bicicleta e casa" description="A partir do nível 150, compra só o lote que falta. Até 200 mil Gold por dia e reserva mínima de 100 mil. Respeita limites menores de gasto e reservas maiores. O Sniper controla estas compras independentemente da simulação do Mercado." checked={!!c.autoUpgrades} onChange={(v) => set({ autoUpgrades: v })} />
        <Toggle label="Ativar o Rotom Sniper" description="Consulta o mercado de tempos em tempos e compra quando o preço fica abaixo do seu teto." checked={c.enabled} onChange={(v) => set({ enabled: v })} />
        <div>
          <Toggle label="Modo simulação (não compra de verdade)" description="Registra o que compraria, marcado como [simulação]." checked={c.dryRun} onChange={(v) => set({ dryRun: v })} />
          {!c.dryRun && <Warn>Simulação desligada: compras reais de ouro, até o teto do dia. Compra no mercado não tem volta.</Warn>}
        </div>
      </div>
      <div className="mt-3"><Meter label="Ouro gasto hoje" used={a.spend.sniperGold} cap={a.spend.sniperCap} /></div>
      <Details className="mt-3" summary={<>Limites · teto {fmt(c.dailyGoldCap)}/dia · a cada {c.intervalMin} min</>}>
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr))]">
          <NumField label="Teto de ouro por dia" value={c.dailyGoldCap} onCommit={(v) => set({ dailyGoldCap: v })} />
          <NumField label="Reserva mínima de ouro" value={c.minGoldReserve} onCommit={(v) => set({ minGoldReserve: v })} />
          <NumField label="Consultar a cada" suffix="min" value={c.intervalMin} min={2} max={120} onCommit={(v) => set({ intervalMin: v })} />
        </div>
      </Details>

      <h4 className="mt-5 text-body font-medium text-ink">Alvos</h4>
      {c.targets.length === 0 && <p className="mt-1 text-xs text-mute">Nenhum item ainda. Escolha um item e o preço máximo por unidade.</p>}
      <ul className="mt-2 flex flex-col gap-2">
        {c.targets.map((t, i) => (
          <li key={t.itemId} className="grid grid-cols-[minmax(0,1fr)_minmax(0,120px)_minmax(0,90px)_28px] items-end gap-2">
            <span className="truncate pb-2 text-body text-ink" title={names.get(t.itemId) ?? `item ${t.itemId}`}>{names.get(t.itemId) ?? `item ${t.itemId}`}</span>
            <NumField label="Preço máx./un" value={t.maxPrice} min={1} onCommit={(v) => setTarget(i, { maxPrice: v })} />
            <NumField label="Qtd. máx." value={t.maxQty} min={1} onCommit={(v) => setTarget(i, { maxQty: v })} />
            <ShButton variant="ghost" size="icon-sm" className="mb-0.5" aria-label={`Remover ${names.get(t.itemId) ?? t.itemId}`} onClick={() => set({ targets: c.targets.filter((_, k) => k !== i) })}><X aria-hidden /></ShButton>
          </li>
        ))}
      </ul>
      {c.targets.length < MAX_SNIPER_TARGETS && (
        <div className="mt-3 flex items-center gap-2">
          <Select
            className="min-w-0 flex-1"
            label="Item para o Sniper"
            value={pick}
            onChange={setPick}
            disabled={!free.length}
            options={[{ id: '', label: a.marketItems.length ? 'Escolha um item do mercado' : 'Catálogo chega quando a conta conecta em Modo Leve' }, ...free.map((i) => ({ id: i.id, label: i.name }))]}
          />
          <Button small disabled={!pick} onClick={() => { set({ targets: [...c.targets, { itemId: pick, maxPrice: 1, maxQty: 1 }] }); setPick(''); }}><Plus size={12} aria-hidden />Adicionar</Button>
        </div>
      )}
    </Card>
  );
}

const CONFIG_TARGET: Partial<Record<ExtensionMeta['id'], string>> = { autopilot: 'ext-autopilot', market: 'ext-market', rotomSniper: 'ext-sniper' };

function ExtensionRow({ ext, accounts, onConfigure }: { ext: ExtensionMeta; accounts: AccountView[]; onConfigure: (target: string) => void }) {
  const guard = useContext(GuardContext);
  const set = (a: AccountView, v: boolean) => {
    if (ext.enabledOn(a) === v) return;
    if (ext.id === 'huntBar') void window.pokeauto.extensions.set(a.id, { huntBar: v });
    else if (ext.id === 'rotomSniper') guard(a.id, { kind: 'Rotom Sniper', patch: { enabled: v } });
    else if (ext.id === 'market') guard(a.id, { kind: 'Mercado', patch: { enabled: v } });
  };
  const perAccount = ext.id !== 'autopilot';
  const all = accounts.length > 0 && accounts.every(ext.enabledOn);
  const target = CONFIG_TARGET[ext.id];
  return (
    <div className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3 px-5 py-4 @3xl:grid-cols-[2.25rem_minmax(0,26rem)_7rem_minmax(0,1fr)_6rem]">
      <span className="flex h-9 w-9 items-center justify-center rounded-md bg-strong text-ink-2"><ext.Icon size={18} strokeWidth={1.75} /></span>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="font-semibold text-ink">{ext.name}</span>
          {ext.preview && <span className="text-xs text-mute">prévia</span>}
        </div>
        <div className="text-xs text-mute">Nativa do PokeAuto · age em <span className="text-ink-2">pokeidle.io</span></div>
        <p className="mt-1.5 line-clamp-2 text-pretty text-body leading-snug text-ink-2" title={ext.description}>{ext.description}</p>
      </div>
      <span className="col-start-2 inline-flex items-center gap-2 text-body text-ink-2 @3xl:col-start-auto @3xl:pt-1"><PokeIdleIcon size={18} />PokeIdle</span>
      <div className="col-start-2 flex flex-wrap items-center gap-1.5 @3xl:col-start-auto">
        {perAccount ? (
          <Switch label="Todas" checked={all} onChange={(v) => accounts.forEach((a) => set(a, v))} disabled={accounts.length === 0} />
        ) : (
          <span className="mr-1 text-body text-mute">Por conta</span>
        )}
        {accounts.map((a) => {
          const on = ext.enabledOn(a);
          return (
            <button
              key={a.id}
              type="button"
              aria-pressed={perAccount ? on : undefined}
              disabled={!perAccount}
              title={perAccount ? `${on ? 'Desligar' : 'Ligar'} em ${a.label}` : `${a.label}: ${on ? 'ligado' : 'manual'}`}
              onClick={() => set(a, !on)}
              className={cn(
                'inline-flex h-7 max-w-[9rem] items-center gap-1.5 rounded-md px-2 text-body transition-colors',
                on ? 'bg-strong text-ink' : 'text-mute',
                perAccount && 'hover:bg-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              )}
            >
              <Dot tone={on ? 'ok' : 'off'} ring={!on} />
              <span className="truncate">{a.label}</span>
            </button>
          );
        })}
      </div>
      <div className="col-start-2 @3xl:col-start-auto">
        {target && <ShButton variant="ghost" size="sm" className="text-ink-2" onClick={() => onConfigure(target)}>Configurar</ShButton>}
      </div>
    </div>
  );
}

export function ExtensionsView({ snap, onOpenAutopilot }: { snap: Snapshot; onOpenAutopilot?: (accountId: string) => void }) {
  const [pick, setPick] = useState<string | null>(null);
  const account = snap.accounts.find((a) => a.id === (pick ?? snap.selectedId)) ?? snap.accounts[0];
  const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  const paused = snap.config.automationPaused;
  const accounts = snap.accounts;
  const allOn = EXTENSIONS.every((e) => accounts.length > 0 && accounts.every(e.enabledOn));
  const inUse = accounts.filter((a) => EXTENSIONS.some((e) => e.enabledOn(a))).length;
  const onCount = EXTENSIONS.filter((e) => accounts.some(e.enabledOn)).length;

  return (
    <SpendingGuard accounts={accounts}>
      <header className="border-b border-line-subtle bg-card/40">
        <div className="pa-page flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="flex min-w-0 items-center gap-2.5 text-body">
            <Puzzle size={16} className="text-ink-2" aria-hidden />
            <span className="font-medium text-ink">{allOn ? 'Todas ligadas' : `${onCount} de ${EXTENSIONS.length} ligadas`}</span>
            <span className="text-mute">· em uso em {inUse} {inUse === 1 ? 'conta' : 'contas'}</span>
          </div>
          <Button variant={paused ? 'primary' : 'danger'} onClick={() => void window.pokeauto.automation.pause(null, !paused)} title="Vale para todas as contas">
            {paused ? <><Play size={14} aria-hidden />Retomar tudo</> : <><Pause size={14} aria-hidden />Pausar tudo</>}
          </Button>
        </div>
      </header>

      <div className="pa-page @container py-8">
        <h1 className="pa-h2 flex items-baseline gap-2 text-ink">Instaladas <span className="text-body font-normal text-mute">{EXTENSIONS.length}</span></h1>
        <p className="mt-1 text-body text-mute">Ligue no jogo inteiro ou conta por conta.</p>

        {accounts.length === 0 ? <div className="mt-5"><Empty>Adicione uma conta para usar as extensões.</Empty></div> : (
          <div className="mt-5 max-w-6xl divide-y divide-line-subtle overflow-hidden rounded-xl border border-line bg-card">
            {EXTENSIONS.map((ext) => <ExtensionRow key={ext.id} ext={ext} accounts={accounts} onConfigure={goTo} />)}
          </div>
        )}

        {account && (
          <AccountChanges accountId={account.id} key={account.id}>
            <section className="mt-14 max-w-4xl">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="pa-h2 text-ink">Configuração</h2>
                <Tabs value={account.id} onValueChange={setPick}>
                  <TabsList aria-label="Conta" className="h-auto flex-wrap">
                    {accounts.map((a) => (
                      <TabsTrigger key={a.id} value={a.id} className="h-8 max-w-[16rem] flex-none gap-2 pl-1.5 pr-3">
                        <AccountAvatar account={a} size={20} />
                        <span className="truncate">{a.label}</span>
                        {a.automation.halted ? <Badge variant="danger">parada</Badge> : a.automation.paused ? <Badge variant="warn">pausada</Badge> : null}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>

              <SafetyBar account={account} />

              {account.extensions.huntBar && account.mode !== 'light' && (
                <p className="mb-4 text-xs text-mute">Modo visual: a barra /hunt abre o atalho oficial do jogo na janela desta conta, sem perder a sessão.</p>
              )}

              <div id="ext-autopilot" className="scroll-mt-12">
                <RoutinesCard account={account} />
              </div>
              {onOpenAutopilot && (
                <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-card px-4 py-3 text-body text-ink-2">
                  <span className="min-w-0 flex-1">Modo, plano, hunts, time e economia ficam na aba Autopilot da tela Contas.</span>
                  <Button small onClick={() => onOpenAutopilot(account.id)}>Abrir o Autopilot<ArrowRight size={12} aria-hidden /></Button>
                </div>
              )}

              <div id="ext-market" className="mt-8 scroll-mt-12">
                <MarketCard account={account} />
                <div className="mt-4">
                  <Card title={`Preços, projeções e boss de ${account.label}`}>
                    <MarketFarmPanel account={account} />
                  </Card>
                </div>
              </div>
              <div id="ext-sniper" className="mt-8 scroll-mt-12">
                <SniperCard account={account} />
              </div>
            </section>
          </AccountChanges>
        )}
      </div>
    </SpendingGuard>
  );
}
