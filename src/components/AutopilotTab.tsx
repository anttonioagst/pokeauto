import {
  AlertTriangle, ArrowRight, ArrowRightLeft, Bot, CheckCircle2, CircleDot, Clock, Cpu, Gauge, Hand, Info, Lock, Minus, Mountain,
  Play, ShieldAlert, ShoppingCart, Sparkles, Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type {
  AccountView, AutopilotConfig, AutopilotMode, DecisionLog, EconomyConfig, EconomyView, HuntBrainView, HuntObjective, HuntRisk, ProgressionConfig, ProgressionView,
  TeamReviewView, TeamRole,
} from '../../shared/types';
import { essentialCap, ESSENTIAL_EXTRA_PCT } from '../../electron/automation/economy';
import { routeRow, type HuntRow } from './autopilotData';
import { assetUrl, currencyIcon } from '../lib/gameIcons';
import { fmt, fmtDur, fmtTime } from '../lib/store';
import { BallImage, GameImg, ItemImage, PokemonSprite, TypeIcons } from './GameIcon';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { Input } from '@/components/shadcn/input';
import { Banner, Chip, Details, Dot, EmptyState, Meter, Metric, Select, Tip, toneText, type Tone } from './kit';
import { useNow } from './AccountFarmCard';
import { PurchaseGoalCard } from './farm/PurchaseGoalCard';
import { FarmObjectivePanel } from './farm/ObjectivePanel';
import { FarmTeamPanel } from './farm/TeamPanel';
import { FarmVisitPanel } from './farm/VisitPanel';
import { Button, Card, Segmented, Toggle } from './ui';

const MODES: { id: AutopilotMode; label: string; icon: ReactNode; desc: string }[] = [
  { id: 'full', label: 'Completo', icon: <Bot size={14} aria-hidden />, desc: 'Rotinas, economia e progressão: captura o que falta na Pokédex, escolhe a hunt pelo objetivo e monta o build.' },
  { id: 'meta-rush', label: 'Meta Rush', icon: <Zap size={14} aria-hidden />, desc: 'XP/h estimado por tipo e nível, benchmark de 90 s das candidatas, trava de 10 min e quarentena anti-wipe.' },
  { id: 'outland-farm', label: 'Outland', icon: <Mountain size={14} aria-hidden />, desc: 'Maior degrau de Outland liberado, com checagem de poções e revives.' },
  { id: 'manual', label: 'Manual', icon: <Hand size={14} aria-hidden />, desc: 'Nenhuma troca automática.' },
];

/** Cada tipo de decisão tem ícone e tom; o texto fica sempre em ink-2 (cor só no ícone). */
const KIND_UI: Record<DecisionLog['kind'], { icon: ReactNode; tone: Tone; label: string }> = {
  switch: { icon: <ArrowRightLeft size={13} />, tone: 'neutral', label: 'Troca' },
  benchmark: { icon: <Gauge size={13} />, tone: 'info', label: 'Medição' },
  lock: { icon: <Lock size={13} />, tone: 'ok', label: 'Trava' },
  quarantine: { icon: <ShieldAlert size={13} />, tone: 'danger', label: 'Quarentena' },
  outland: { icon: <Mountain size={13} />, tone: 'warn', label: 'Outland' },
  auto: { icon: <Bot size={13} />, tone: 'accent', label: 'Automação' },
  restock: { icon: <ShoppingCart size={13} />, tone: 'gold', label: 'Reposição' },
  info: { icon: <Info size={13} />, tone: 'neutral', label: 'Info' },
  warn: { icon: <AlertTriangle size={13} />, tone: 'warn', label: 'Aviso' },
};

const PHASE: Record<AccountView['engine']['phase'], { label: string; tone: Tone }> = {
  idle: { label: 'Parado', tone: 'neutral' },
  benchmarking: { label: 'Medindo XP/h', tone: 'info' },
  locked: { label: 'Travado na melhor', tone: 'ok' },
  outland: { label: 'Outland', tone: 'warn' },
  route: { label: 'Seguindo o plano', tone: 'accent' },
};

const OBJECTIVE_HINT = {
  xp: 'Prefere a hunt com mais XP/h.',
  gold: 'Prefere a hunt com mais ouro/h.',
  shiny: 'Prefere a hunt com mais encontros/h (mais chances de shiny).',
  drops: 'Prefere a Outland com mais abates/h no maior degrau liberado.',
} satisfies Record<HuntObjective | 'drops', string>;
const OBJECTIVE_LABEL: Record<HuntObjective, string> = { xp: 'XP', gold: 'Ouro', shiny: 'Shiny', drops: 'Drops' };
const RISK: Record<Exclude<HuntRisk, null>, { label: string; tone: Tone }> = {
  low: { label: 'baixo', tone: 'ok' },
  medium: { label: 'médio', tone: 'warn' },
  high: { label: 'alto', tone: 'danger' },
};
const STARTERS = [
  { id: '', label: 'Nenhum' }, { id: 'squirtle', label: 'Squirtle' }, { id: 'charmander', label: 'Charmander' }, { id: 'bulbasaur', label: 'Bulbasaur' },
] as const;

const num = (v: string, d: number) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const Gold = ({ size = 14 }: { size?: number }) => <GameImg src={currencyIcon('gold')} size={size} />;

/** Faixa de seção dentro de um cartão: título curto em mute, sem caixa alta. */
function Sub({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return <div className="mb-2 flex items-center justify-between gap-3 text-xs text-mute"><span>{children}</span>{right}</div>;
}

export function AutopilotTab({ account }: { account: AccountView | undefined }) {
  const now = useNow(10_000);
  if (!account) return <EmptyState compact icon={<Bot size={20} />} title="Selecione uma conta" />;
  const cfg = account.autopilot;
  const set = (patch: Partial<AutopilotConfig>) => void window.pokeauto.autopilot.set(account.id, patch);
  const e = account.engine;
  const light = account.mode === 'light';
  const mode = MODES.find((m) => m.id === cfg.mode) ?? MODES[0];
  const phase = PHASE[e.phase] ?? { label: e.phase, tone: 'neutral' as Tone };
  const lockLeft = e.lockUntil && e.lockUntil > Date.now() ? e.lockUntil - Date.now() : 0;

  return (
    <div className="@container flex flex-col gap-4">
      {!light && (
        <Banner
          tone="warn"
          title="O Autopilot precisa do Modo Leve."
          action={<Button small onClick={() => void window.pokeauto.accounts.setMode(account.id, 'light')}><Cpu size={12} aria-hidden />Passar para o Modo Leve</Button>}
        >Ele manda os comandos pelo WebSocket.</Banner>
      )}

      {/* Modo + estado do motor numa faixa só */}
      <section className="rounded-xl border border-line bg-card" aria-label="Modo e motor">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line-subtle px-4 py-3">
          <Segmented<AutopilotMode> label="Modo do Autopilot" value={cfg.mode} onChange={(v) => set({ mode: v })} options={MODES.map(({ id, label, icon }) => ({ id, label, icon }))} />
          <Tip label={`Sobre o modo ${mode.label}`}>{mode.desc}</Tip>
          <span className="min-w-0 flex-1" />
          <label className="flex shrink-0 items-center gap-2 text-xs text-mute">
            Starter
            <Tip label="O que é o starter">Rota inicial até o nível 10.</Tip>
            <Select label="Starter" value={cfg.starter ?? ''} onChange={(v) => set({ starter: (v || null) as AutopilotConfig['starter'] })} options={STARTERS.map((s) => ({ id: s.id, label: s.label }))} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 px-4 py-4 @min-[44rem]:grid-cols-4">
          <Metric size="sm" icon={<Dot tone={phase.tone} />} label="Fase" value={<span className="whitespace-normal font-sans text-md font-medium">{phase.label}</span>} tone={phase.tone === 'neutral' ? undefined : phase.tone} />
          <Metric size="sm" icon={<Play size={12} />} label="Hunt atual" value={e.huntSlug ?? '—'} sub={e.targetSlug ? `alvo ${e.targetSlug}` : undefined} />
          <Metric size="sm" icon={<Lock size={12} />} label="Trava" value={lockLeft ? fmtDur(lockLeft) : '—'} />
          {/* gasto real nunca fica escondido: o gasto de hoje e o teto ficam na faixa de cima */}
          <Metric size="sm" icon={<Gold />} label="Gasto hoje" tone="gold"
            value={account.automation.economy ? fmt(account.automation.economy.spentToday) : fmt(account.automation.spend.restockGold)}
            sub={account.automation.economy ? (account.automation.economy.config.enabled && account.automation.economy.config.dailyCapPct > 0 ? `teto ${account.automation.economy.gold === null ? '—' : fmt(account.automation.economy.capToday)}` : 'compras desligadas') : `teto ${fmt(account.automation.spend.restockCap)}`} />
        </div>
        {(e.warning || e.fallback || e.quarantined.length > 0 || Object.keys(e.benchmarks).length > 0) && (
          <div className="flex flex-col gap-3 border-t border-line-subtle px-4 py-3">
            {e.warning && <Banner tone="warn" title={e.warning} />}
            {e.fallback && <Banner tone="warn" title={e.fallback} />}
            {e.quarantined.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-mute">Quarentena</span>
                {e.quarantined.map((q) => <Chip key={q.slug} tone="danger" icon={<ShieldAlert size={11} />}>{q.slug} · {fmtDur(q.until - Date.now())}</Chip>)}
              </div>
            )}
            {Object.keys(e.benchmarks).length > 0 && <Details summary={`Benchmark (${Object.keys(e.benchmarks).length})`}><Bars title="Benchmark (XP/h)" rows={Object.entries(e.benchmarks).map(([k, v]) => ({ key: k, label: k, value: v }))} tone="xp" /></Details>}
          </div>
        )}
      </section>

      {/* O resto em abas: uma coisa por vez. Avisos e bloqueios continuam na faixa de cima e dentro de cada aba. */}
      <Tabs defaultValue="plan" className="gap-3">
        <TabsList variant="line" aria-label="Partes do Autopilot" className="h-9 w-full justify-start gap-0 border-b border-line-subtle p-0">
          {([['plan', 'Plano'], ['hunts', 'Hunts'], ['team', 'Time'], ['economy', 'Economia'], ['auto', 'Automações'], ['log', `Decisões`]] as const).map(([id, label]) => (
            <TabsTrigger key={id} value={id} className="h-full flex-none px-3 text-body after:bg-brand group-data-horizontal/tabs:after:bottom-0">
              {label}
              {id === 'log' && account.decisions.length > 0 && <span className="pa-num text-micro text-mute">{account.decisions.length}</span>}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="plan" className="flex min-w-0 flex-col gap-4">
          {cfg.mode === 'full' && (
            <Card title="Plano automático de RMT">
              <div className="px-4 py-2">
                <Toggle label="Deixar o Autopilot escolher o objetivo após o nível 200"
                  description="Alterna entre loot, raros e Gold conforme as amostras e a reserva da conta."
                  checked={cfg.strategicRmt ?? ((cfg.objective ?? 'xp') === 'xp')}
                  onChange={strategicRmt => set({ strategicRmt })} />
              </div>
            </Card>
          )}
          {account.strategicGoal && (
            <Card title="Próxima meta">
              <div className="flex flex-col gap-1 px-4 py-3">
                <p className="text-sm font-medium">{account.strategicGoal.title}</p>
                <p className="text-sm text-muted-foreground">{account.strategicGoal.reason}</p>
                {account.strategicGoal.sources?.map(source => (
                  <a key={source.url} className="break-words text-xs text-brand underline" href={source.url} target="_blank" rel="noreferrer">{source.title}</a>
                ))}
              </div>
            </Card>
          )}
          {account.progression && <PlanCard accountId={account.id} plan={account.progression} cfg={account.progressionConfig} full={cfg.mode === 'full'} onFull={() => set({ mode: 'full' })} />}
          <PurchaseGoalCard key={account.id} account={account} />
          <FarmObjectivePanel account={account} variant="card" now={now} />
          <FarmVisitPanel account={account} variant="card" now={now} />
        </TabsContent>

        <TabsContent value="hunts" className="flex min-w-0 flex-col gap-4">
          <Card title="Ranking de hunts" right={<span className="text-xs text-mute">objetivo · {OBJECTIVE_LABEL[cfg.objective ?? 'xp']}</span>}>
            <Details className="mb-2 text-xs text-ink-2" summary="Como a hunt é escolhida">{OBJECTIVE_HINT[cfg.objective ?? 'xp']} Hunts de risco alto (muitas quedas do time por hora) são evitadas, e a hunt travada só muda se a outra render pelo menos 10% mais.</Details>
            {e.huntRanking?.length > 0
              ? <HuntTable current={e.huntSlug} rows={e.huntRanking.slice(0, 8).map(routeRow)} />
              : <EmptyState compact icon={<Gauge size={18} />} title="Ranking em construção">Aparece depois de alguns minutos caçando.</EmptyState>}
          </Card>

          {e.brain && <BrainCard brain={e.brain} current={e.huntSlug} />}
        </TabsContent>

        <TabsContent value="team" className="flex min-w-0 flex-col gap-4">
          {account.progression?.team
            ? <TeamCard team={account.progression.team} noEvolve={account.progressionConfig?.noEvolve ?? []} onNoEvolve={(ids) => void window.pokeauto.autopilot.setProgression(account.id, { noEvolve: ids })} />
            : null}
          <FarmTeamPanel account={account} variant="card" />
        </TabsContent>

        <TabsContent value="economy" className="flex min-w-0 flex-col gap-4">
          {account.automation.economy
            ? <EconomyCard accountId={account.id} eco={account.automation.economy} />
            : <EmptyState compact icon={<Gauge size={18} />} title="Economia sem leitura">Aparece quando a conta estiver no Modo Leve.</EmptyState>}
        </TabsContent>

        <TabsContent value="auto" className="flex min-w-0 flex-col gap-4">
          <Card title={<span className="flex items-center gap-1.5">Automações do jogo<Tip label="Sobre as automações do jogo">Controla o auto.set do próprio jogo. Algumas exigem VIP e o servidor decide; nada é contornado.</Tip></span>}>
            <Toggle label="Gerenciar pelo PokeAuto" checked={cfg.manageAuto} onChange={(v) => set({ manageAuto: v })} />
            {cfg.manageAuto && (
              <div className="mt-1 grid gap-x-6 border-t border-line-subtle pt-1 @min-[40rem]:grid-cols-2">
                <IconToggle icon={<BallImage id={1} size={18} />} label="Bola até capturar" checked={cfg.auto.autoBallAteCapturar} onChange={(v) => set({ auto: { ...cfg.auto, autoBallAteCapturar: v } })} />
                <IconToggle icon={<BallImage id={4} size={18} />} label="Bola sem parar" checked={cfg.auto.autoBallSemParar} onChange={(v) => set({ auto: { ...cfg.auto, autoBallSemParar: v } })} />
                <IconToggle icon={<ItemImage name="Potion" size={18} />} label="Poção automática" checked={cfg.auto.autoPotion} onChange={(v) => set({ auto: { ...cfg.auto, autoPotion: v } })} />
                <IconToggle icon={<ItemImage name="Revive" size={18} />} label="Revive automático" checked={cfg.auto.autoRevive} onChange={(v) => set({ auto: { ...cfg.auto, autoRevive: v } })} />
              </div>
            )}
            <Details summary="Parâmetros do motor" className="mt-3 border-t border-line-subtle pt-3">
              <div className="grid grid-cols-2 gap-3 @min-[40rem]:grid-cols-3">
                {([
                  ['benchmarkSec', 'Benchmark (s)'], ['lockMin', 'Trava (min)'], ['cooldownSec', 'Intervalo entre trocas (s)'],
                  ['quarantineMin', 'Quarentena (min)'], ['wipesToQuarantine', 'Wipes até a quarentena'],
                ] as const).map(([k, label]) => (
                  <label key={k} className="flex flex-col gap-1 text-xs text-mute">
                    {label}
                    <Input className="h-8 pa-num" type="number" min={1} value={cfg[k]} onChange={(ev) => set({ [k]: Math.max(1, num(ev.target.value, cfg[k])) })} />
                  </label>
                ))}
              </div>
              <div className="mt-4 border-t border-line-subtle pt-2">
                <Toggle label="Repor poções e revives sozinho (Outland)" checked={cfg.autoRestock.enabled} onChange={(v) => set({ autoRestock: { ...cfg.autoRestock, enabled: v } })} />
                <div className="mt-2 grid grid-cols-2 gap-3 @min-[40rem]:grid-cols-4">
                  {([['minPotions', 'Mín. poções'], ['minRevives', 'Mín. revives'], ['qty', 'Qtd. por compra']] as const).map(([k, label]) => (
                    <label key={k} className="flex flex-col gap-1 text-xs text-mute">
                      {label}
                      <Input className="h-8 pa-num" type="number" min={1} value={cfg.autoRestock[k]} onChange={(ev) => set({ autoRestock: { ...cfg.autoRestock, [k]: Math.max(1, num(ev.target.value, cfg.autoRestock[k])) } })} />
                    </label>
                  ))}
                  <label className="flex flex-col gap-1 text-xs text-mute">
                    Teto de ouro por dia
                    <Input className="h-8 pa-num" type="number" min={0} value={cfg.autoRestock.maxGoldPerDay ?? 100000} onChange={(ev) => set({ autoRestock: { ...cfg.autoRestock, maxGoldPerDay: Math.max(0, num(ev.target.value, cfg.autoRestock.maxGoldPerDay ?? 100000)) } })} />
                  </label>
                </div>
                <div className="mt-3 flex items-center gap-2 text-xs text-mute">
                  <Gold size={14} />
                  <Meter className="flex-1" tone="gold" size="sm" label="Gasto em reposição hoje" value={account.automation.spend.restockGold} max={account.automation.spend.restockCap} />
                  <span className="pa-mono shrink-0 text-ink-2">{fmt(account.automation.spend.restockGold)}<span className="text-mute"> / {fmt(account.automation.spend.restockCap)}</span></span>
                </div>
              </div>
            </Details>
          </Card>
        </TabsContent>

        <TabsContent value="log"><DecisionLogCard decisions={account.decisions} /></TabsContent>
      </Tabs>
    </div>
  );
}

function IconToggle({ icon, label, checked, onChange }: { icon: ReactNode; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="shrink-0" aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1"><Toggle label={label} checked={checked} onChange={onChange} /></div>
    </div>
  );
}

/** Barras horizontais com valor: comparação rápida sem tabela. */
function Bars({ title, rows, tone }: { title: string; rows: { key: string; label: string; value: number }[]; tone: Tone }) {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const max = sorted[0]?.value ?? 1;
  return (
    <div>
      <Sub>{title}</Sub>
      <ul className="flex flex-col gap-1.5">
        {sorted.map((r) => (
          <li key={r.key} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-xs">
            <span className="truncate text-ink-2">{r.label}</span>
            <Meter tone={tone} size="sm" label={`${r.label}: ${fmt(r.value)}`} value={r.value} max={max} />
            <span className="pa-mono text-ink-2">{fmt(r.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ranking de hunts: a barra de XP/h mostra a distância entre elas; o resto fica numa dica por linha. */
function HuntTable({ rows, current }: { rows: HuntRow[]; current: string | null }) {
  const max = Math.max(1, ...rows.map((r) => (r.viable ? r.xph : 0)));
  // Com detalhe embaixo do ouro (ranking medido), a coluna do ouro precisa caber "XP líq. 1,2 mi/h".
  const cols = rows.some((r) => r.goldDetail)
    ? '@min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(6rem,12rem)_7.5rem_4rem]'
    : '@min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(6rem,12rem)_5.5rem_4rem]';
  return (
    <ul className="divide-y divide-line-subtle">
      {rows.map((h) => {
        const on = h.slug === current;
        return (
          <li key={h.slug} className={`grid grid-cols-[minmax(0,1fr)_minmax(5rem,9rem)_auto] items-center gap-x-3 py-2 text-xs ${cols} ${h.viable ? '' : 'opacity-60'}`}>
            <span className="flex min-w-0 items-center gap-2">
              {on ? <Dot tone="ok" /> : <Dot tone="off" ring />}
              <span className={`truncate ${on ? 'font-medium text-ink' : 'text-ink-2'}`}>{h.name}</span>
              {h.sub && <span className="hidden shrink-0 text-mute @min-[40rem]:inline">{h.sub}</span>}
              {h.extra && <Tip label={`Detalhes de ${h.name}`}>{h.extra}</Tip>}
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <Meter className="flex-1" tone="xp" size="sm" label={`XP/h em ${h.name}`} value={h.viable ? h.xph : 0} max={max} />
              <span className="pa-mono w-14 shrink-0 text-right text-ink-2">{h.viable ? fmt(h.xph) : '—'}</span>
            </span>
            <span className="hidden flex-col items-end @min-[40rem]:flex" title={h.goldLabel}>
              <span className="flex items-center gap-1 pa-mono text-ink-2">
                {h.goldLabel && <span className="sr-only">{h.goldLabel}</span>}
                {h.gold !== null ? <><Gold size={12} />{fmt(h.gold)}</> : <span className="text-mute">—</span>}
              </span>
              {h.goldDetail?.map((d) => <span key={d} className="pa-mono whitespace-nowrap text-micro text-mute">{d}</span>)}
            </span>
            <span className="text-right">{h.risk ? <Chip tone={RISK[h.risk].tone}>{RISK[h.risk].label}</Chip> : <span className="text-mute">—</span>}</span>
          </li>
        );
      })}
    </ul>
  );
}

function DecisionLogCard({ decisions }: { decisions: DecisionLog[] }) {
  return (
    <Card title="Decisões" right={<span className="pa-mono text-xs text-mute">{decisions.length}</span>}>
      {decisions.length === 0 ? <EmptyState compact icon={<Bot size={18} />} title="Nenhuma decisão ainda">O motor registra aqui cada troca, medição e trava.</EmptyState> : (
        <ol className="max-h-[70vh] overflow-y-auto">
          {[...decisions].reverse().map((d, i) => {
            const k = KIND_UI[d.kind] ?? KIND_UI.info;
            return (
              <li key={i} className="relative flex gap-2.5 pb-3 pl-0.5 last:pb-0">
                <span className={`relative z-10 mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-strong ${toneText(k.tone)}`} aria-label={k.label} role="img">{k.icon}</span>
                {i < decisions.length - 1 && <span aria-hidden className="absolute left-[11px] top-6 bottom-0.5 w-px bg-line-subtle" />}
                <div className="min-w-0 flex-1 text-xs">
                  <span className="pa-mono text-mute">{fmtTime(d.ts)}</span>
                  <p className="mt-0.5 text-pretty text-ink-2">{d.message}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

const ROLE_LABEL: Record<EconomyView['supplies'][number]['role'], string> = { potion: 'Poções', revive: 'Revives', ball: 'Bola' };

const lasts = (min: number | null, perHour: number | null) => {
  if (min === null) return perHour === 0 ? 'sem consumo' : 'medindo…';
  if (min >= 600) return `~${Math.round(min / 60)} h`;
  return `~${min} min`;
};

/** "às 00:00 (em 5 h 12 min)": quando o teto do dia renova. */
const capRenew = (at: number) => {
  const min = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  return `às ${new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} (em ${min >= 60 ? `${Math.floor(min / 60)} h ` : ''}${min % 60} min)`;
};

const PURCHASE_TONE: Record<EconomyView['purchases'][number]['state'], Tone | 'off'> = { ok: 'ok', pending: 'off', failed: 'warn' };

/** Suprimentos e gold: compras na loja do NPC, gasto do dia e estoque com quanto tempo dura. */
function EconomyCard({ accountId, eco }: { accountId: string; eco: EconomyView }) {
  const cfg = eco.config;
  const set = (patch: Partial<EconomyConfig>) => void window.pokeauto.economy.set(accountId, patch);
  const off = cfg.dailyCapPct === 0;
  const normal = off ? 0 : eco.gold === null ? null : eco.capToday;
  const essential = off ? 0 : eco.gold === null ? null : eco.essentialCapToday ?? essentialCap(eco.gold, eco.spentToday, cfg.dailyCapPct);
  const describe = (value: number | null) => value === null ? '—' : fmt(value);
  const limits = (
    <p className="mt-2 text-xs text-ink-2">
      {off ? 'Teto zero desliga as compras, inclusive cura e revive.' :
        `Cura e revive mínimos podem usar até ${Math.min(100, cfg.dailyCapPct + ESSENTIAL_EXTRA_PCT)}% do gold do dia.`}
      {' '}Reserva mínima de {fmt(eco.reserve)} gold · saldo acima da reserva {describe(eco.gold === null ? null : Math.max(0, eco.gold - eco.reserve))}.
    </p>
  );
  return (
    <Card
      title="Economia"
      right={(
        <span className="flex items-center gap-1.5">
          {eco.vip !== null && <Chip tone={eco.vip ? 'gold' : 'warn'}>{eco.vip ? 'VIP' : 'Sem VIP'}</Chip>}
          <Chip tone={cfg.enabled && !off ? 'ok' : 'neutral'}>{cfg.enabled && !off ? 'Ativada' : 'Desligada'}</Chip>
        </span>
      )}
    >
      <Toggle label="Comprar suprimentos na loja do NPC" checked={cfg.enabled} onChange={(v) => set({ enabled: v })} />
      <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-4 @min-[40rem]:grid-cols-4">
        <Metric size="sm" icon={<Gold />} label="Gold" tone="gold" value={eco.gold === null ? '—' : fmt(eco.gold)} sub={`reserva ${fmt(eco.reserve)}`} />
        <Metric size="sm" icon={<Gold />} label="Livre para progressão" value={fmt(eco.freeGold)} />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-micro text-mute">
            Gasto hoje
            <Tip label="Sobre o teto do dia">Base do dia = saldo atual + gasto de hoje.{eco.capResetsAt ? ` Renova ${capRenew(eco.capResetsAt)}.` : ''}</Tip>
          </div>
          <div className="pa-stat mt-0.5 text-lg text-ink">{fmt(eco.spentToday)}</div>
          {([['Teto normal', normal], ['Limite essencial', essential]] as const).map(([label, cap]) => (
            <div key={label} className="mt-1 text-xs text-ink-2">
              {label} · {describe(cap)}
              {cap !== null && cap > 0 && <Meter className="mt-1" tone={eco.spentToday >= cap ? 'warn' : 'gold'} size="sm" label={label} value={eco.spentToday} max={cap} />}
            </div>
          ))}
        </div>
        <Metric size="sm" icon={<Gold />} label="Gold/h" value={eco.goldPerHour === null ? '—' : fmt(eco.goldPerHour)} sub={eco.goldPerHour === null ? 'medindo (10 min)' : 'em batalha'} />
      </div>
      {limits}
      <p className="mt-3 text-xs text-ink-2">{eco.status}</p>
      {!off && eco.capHeld && eco.capHeld.length > 0 && (
        <Banner className="mt-2" tone="warn" title={`Teto do dia batido: ${eco.capHeld.join(', ')}.`}>
          Volta {eco.capResetsAt ? capRenew(eco.capResetsAt) : 'na virada'}.
        </Banner>
      )}
      {eco.team && eco.team.level === 'struggling' && (
        <Banner className="mt-2" tone="warn" title={eco.team.text}>Compro a poção barata, sem estocar, e caço em hunt mais fácil até o time aguentar.</Banner>
      )}
      {eco.team && (eco.team.level === 'pressed' || eco.team.level === 'ok') && <p className="mt-1 text-xs text-mute">{eco.team.text}</p>}

      <div className="mt-4">
        <Sub>Estoque</Sub>
        {eco.supplies.length === 0 ? <p className="text-xs text-mute">O catálogo da loja ainda não chegou.</p> : (
          <ul className="flex flex-col gap-2.5">
            {eco.supplies.map((s) => {
              const low = s.stock < s.min || (s.minutesLeft !== null && s.minutesLeft <= cfg.lowMinutes);
              return (
                <li key={s.key} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-2.5">
                  <ItemImage name={s.name} size={24} />
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1.5 text-xs">
                      <span className="text-ink">{ROLE_LABEL[s.role]}</span>
                      <span className="truncate text-mute">{s.name}</span>
                      <Tip label={`Por que ${s.name}`}>{s.pick}</Tip>
                    </div>
                    <Meter className="mt-1" size="sm" tone={low ? 'warn' : 'ok'} label={`Estoque de ${ROLE_LABEL[s.role]}`} value={s.stock} max={Math.max(s.min * 2, s.stock, 1)} />
                  </div>
                  <div className="text-right text-xs">
                    <div className={`pa-mono ${low ? 'text-warn' : 'text-ink-2'}`}>{fmt(s.stock)}<span className="text-mute">/{fmt(s.min)}</span></div>
                    <div className="text-micro text-mute">{s.perHour !== null ? `${fmt(s.perHour)}/h · ` : ''}{lasts(s.minutesLeft, s.perHour)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-4">
        <Sub>Últimas compras</Sub>
        {eco.purchases.length === 0 ? <p className="text-xs text-mute">Nenhuma compra nesta sessão.</p> : (
          <ul className="flex flex-col gap-1 text-xs">
            {eco.purchases.map((p, i) => (
              <li key={`${p.at}-${i}`} className="flex items-center gap-2">
                <Dot tone={PURCHASE_TONE[p.state]} ring={p.state === 'pending'} />
                <span className="shrink-0 pa-mono text-mute">{fmtTime(p.at)}</span>
                <span className="min-w-0 truncate text-ink-2" title={p.text}>{p.text}</span>
                {p.cost > 0 && <span className="ml-auto flex shrink-0 items-center gap-1 pa-mono text-mute"><Gold size={11} />{fmt(p.cost)}</span>}
              </li>
            ))}
          </ul>
        )}
        {eco.queue.length > 0 && <p className="mt-2 text-xs text-mute">Na fila da Progressão: {eco.queue.join('; ')}.</p>}
      </div>

      <Details summary="Ajustes da economia" className="mt-4 border-t border-line-subtle pt-3">
        <div className="grid grid-cols-2 gap-3 @min-[40rem]:grid-cols-4">
          {([
            ['dailyCapPct', 'Teto do dia (% do gold)', 0], ['minReserve', 'Reserva mínima', 0], ['hours', 'Comprar para (h de hunt)', 1],
            ['lowMinutes', 'Repor se acabar em (min)', 5], ['minPotions', 'Mín. poções', 0], ['minRevives', 'Mín. revives', 0], ['minBalls', 'Mín. bolas', 0],
          ] as const).map(([k, label, min]) => (
            <label key={k} className="flex flex-col gap-1 text-xs text-mute">
              {label}
              <Input className="h-8 pa-num" type="number" min={min} max={k === 'dailyCapPct' ? 100 : undefined} value={cfg[k]} onChange={(ev) => set({ [k]: Math.max(min, num(ev.target.value, cfg[k])) })} />
            </label>
          ))}
        </div>
        <div aria-live="polite" className="mt-2 text-xs text-ink-2">
          Teto normal · {describe(normal)} gold. Limite essencial · {describe(essential)} gold.
          {limits}
        </div>
        <div className="mt-2">
          <Toggle label="Repor as bolas em uso na captura" checked={cfg.buyBalls} onChange={(v) => set({ buyBalls: v })} />
          <Toggle label="Aceitar pedidos de compra da Progressão" checked={cfg.progressBuys} onChange={(v) => set({ progressBuys: v })} />
        </div>
        <p className="mt-2 text-xs text-mute">
          Ficam com você: Mercado entre jogadores, diamantes (boosts, VIP), Boss Token, ações com 2FA e venda de pokémon ao NPC.
        </p>
      </Details>
    </Card>
  );
}

const OBJECTIVE: Record<ProgressionView['objective'], { label: string; tone: Tone }> = {
  capture: { label: 'Capturar', tone: 'accent' },
  gold: { label: 'Gold', tone: 'gold' },
  xp: { label: 'Subir de nível', tone: 'xp' },
  idle: { label: 'Parado', tone: 'neutral' },
};

const BUILD_STATE: Record<ProgressionView['build'][number]['state'], { label: string; icon: ReactNode; cls: string }> = {
  done: { label: 'feito', icon: <CheckCircle2 size={14} />, cls: 'text-ok' },
  pending: { label: 'a fazer', icon: <CircleDot size={14} />, cls: 'text-brand' },
  waiting: { label: 'aguardando', icon: <Clock size={14} />, cls: 'text-ink-2' },
  blocked: { label: 'bloqueado', icon: <AlertTriangle size={14} />, cls: 'text-warn' },
  off: { label: 'desligado', icon: <Minus size={14} />, cls: 'text-mute' },
  manual: { label: 'com você', icon: <Hand size={14} />, cls: 'text-mute' },
};

const PROGRESSION_TOGGLES: { key: keyof ProgressionConfig; label: string; description: string }[] = [
  { key: 'capture', label: 'Capturar o que falta na Pokédex', description: 'VIP: Lançar até Capturar com a bola da Economia. Sem VIP: arremesso nos corpos.' },
  { key: 'routes', label: 'Escolher a hunt pelo objetivo', description: 'Captura, gold quando faltar, XP/h medido. Evita hunt com nocaute recente.' },
  { key: 'prey', label: 'Prey Picker', description: 'Escolhe o pokémon da cartela pela hunt (ou o que falta, no bônus de captura).' },
  { key: 'bike', label: 'Garagem: melhor bike', description: 'Equipa a bike de maior raridade (troca espera 5 min).' },
  { key: 'xpShare', label: 'XP Share', description: 'Registra a equipe que não luta nos postos das casas.' },
  { key: 'autoColecao', label: 'Auto Coleção protege P4, P5, shiny e lendário', description: 'Corrige a regra se ela deixar esses irem ao Depot.' },
  { key: 'team', label: 'Equipe com pokémon ativo', description: 'Ativa o primeiro da equipe se ninguém estiver lutando.' },
  { key: 'starterFirst', label: 'Inicial primeiro', description: 'O inicial fica em campo e o cérebro de hunt escolhe a hunt para ele. Desligado: o de maior nível.' },
  { key: 'autoEvolve', label: 'Evoluir sozinho', description: 'Evolui quando o nível chega e a pedra já está na bolsa. Nunca compra pedra nem usa Shiny Stone; quem você marcar no Time fica sem evoluir.' },
  { key: 'trainTeam', label: 'Treinar o time', description: 'Com o foco 10+ níveis acima e a hunt segura, um mais fraco luta por um bloco. Volta o foco se o XP/h cair pela metade ou houver nocaute.' },
];

const mult = (n: number) => `×${(Math.round(n * 100) / 100).toLocaleString('pt-BR')}`;

/** Cérebro de hunt: XP/h estimado (calibrado pelo medido) e risco de cada hunt para o ativo planejado. */
function BrainCard({ brain, current }: { brain: HuntBrainView; current: string | null }) {
  return (
    <Card
      title="Cérebro de hunt"
      right={(
        <span className="flex items-center gap-1.5">
          {brain.active && <Chip icon={<PokemonSprite name={brain.active.replace(/\s+Nv.*$/i, '')} size={16} />}>{brain.active}</Chip>}
          {brain.ceiling !== null && <Chip tone="info">teto Nv {brain.ceiling}</Chip>}
        </span>
      )}
    >
      <Details className="mb-2 text-xs text-ink-2" summary="Como o cérebro calcula">Usa as fórmulas do jogo (tipo, nível, dano dos selvagens) e corrige pelo que a conta mede. Escala aprendida do tempo de abate: {mult(brain.factor)}{brain.factor === 1 ? ' (ainda sem medição)' : ''}. O teto desce quando o time cai no Centro e sobe um degrau a cada bloco sem nocaute.</Details>
      {brain.why && <p className="mb-2 text-xs text-ink-2">{brain.why}</p>}
      {brain.ranking.length > 0 && (
        <HuntTable
          current={current}
          rows={brain.ranking.map((h) => ({
            slug: h.slug, name: h.name, xph: h.xph, gold: h.potionGoldPerHour, risk: h.risk, viable: h.viable, sub: `Nv ${h.level}`,
            extra: `${h.mobTypes} · efetividade ${mult(h.eff)}${h.measuredMinutes > 0 ? ` · ${h.measuredMinutes} min medidos` : ''}${h.potionGoldPerHour !== null ? ` · poção ${fmt(h.potionGoldPerHour)} gold/h` : ''}`,
          }))}
        />
      )}
    </Card>
  );
}

const ROLE_UI: Record<TeamRole, { label: string; tone: Tone }> = {
  foco: { label: 'foco', tone: 'ok' },
  treino: { label: 'treino', tone: 'info' },
  reserva: { label: 'reserva', tone: 'neutral' },
  'peso-morto': { label: 'peso morto', tone: 'danger' },
};

/** Revisor de time: sprite, papel, IV e o detalhe numa dica. */
function TeamCard({ team, noEvolve, onNoEvolve }: { team: TeamReviewView; noEvolve: number[]; onNoEvolve: (ids: number[]) => void }) {
  return (
    <Card title="Time" right={team.focus ? <span className="text-xs text-mute">foco: <span className="text-ink-2">{team.focus}</span></span> : undefined}>
      <ul className="grid gap-2 @min-[40rem]:grid-cols-2">
        {team.members.map((m) => {
          const detail = [
            m.types || '?', m.quality !== null ? `qualidade ${m.quality}` : '', m.potencia !== null ? `P${m.potencia}` : '', m.nota !== null ? `nota ${m.nota}` : '',
            m.hereXph !== null ? (m.hereXph > 0 ? `aqui ~${fmt(m.hereXph)} XP/h` : 'não rende aqui') : '', m.evolve ?? '',
            team.autoEvolve && m.evolveHold ? `não evolui sozinho: ${m.evolveHold}` : '', m.trainWhy ? `treino: ${m.trainWhy}` : '', ...m.notes,
          ].filter(Boolean).join(' · ');
          return (
            <li key={m.id} className={`flex items-center gap-3 rounded-md border px-2.5 py-2 ${m.inField ? 'border-line-active bg-raised' : 'border-line-subtle'}`}>
              <span className="relative shrink-0">
                <span className="pa-slot grid size-12 place-items-center rounded-md"><PokemonSprite name={m.name} size={42} label={m.name} /></span>
                {m.shiny && <Sparkles size={12} aria-label="shiny" className="absolute -right-1 -top-1 text-gold" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-body font-semibold text-ink">{m.name}</span>
                  <TypeIcons types={m.types} size={15} />
                  <span className="pa-mono shrink-0 text-xs text-ink-2">Nv {m.level}</span>
                  {m.starter && <span className="shrink-0 text-micro text-mute">inicial</span>}
                  <Tip label={`Detalhes de ${m.name}`}>{detail}</Tip>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <Meter className="flex-1" size="sm" tone={m.ivPct !== null && m.ivPct >= 80 ? 'ok' : 'neutral'} label={`IV de ${m.name}`} value={m.ivPct ?? 0} max={100} />
                  <span className="pa-mono shrink-0 text-micro text-mute">IV {m.ivPct ?? '?'}%</span>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Chip tone={ROLE_UI[m.role].tone}>{ROLE_UI[m.role].label}</Chip>
                {m.evolveReady && !m.noEvolve && <Chip tone="xp">evolui</Chip>}
                {m.evolveInLevels !== null && m.evolveInLevels > 0 && !m.noEvolve && <span className="pa-mono text-micro text-mute">evolui em {m.evolveInLevels} Nv</span>}
                {m.train && <Chip tone="info">{m.train === 'treinando' ? 'treinando' : 'vale treinar'}</Chip>}
                {team.autoEvolve && m.evolve !== null && (
                  <button
                    type="button" className="text-micro text-mute underline-offset-2 hover:text-ink-2 hover:underline"
                    onClick={() => onNoEvolve(m.noEvolve ? noEvolve.filter((x) => x !== m.id) : [...noEvolve, m.id])}
                  >{m.noEvolve ? 'deixar evoluir' : 'não evoluir'}</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {team.training && <p className="mt-3 text-xs text-ink-2">Treinando {team.training.name} até {clock(team.training.until)}: {team.training.why}.</p>}
      {!team.training && team.trainNote && <p className="mt-3 text-xs text-mute">{team.trainNote}</p>}
      {team.suggestions.length > 0 && (
        <Details summary={`Sugestões que ficam com você (${team.suggestions.length})`} className="mt-3 border-t border-line-subtle pt-3">
          <ul className="flex flex-col gap-1 text-xs text-ink-2">{team.suggestions.map((s) => <li key={s} className="flex gap-2"><ArrowRight size={12} aria-hidden className="mt-0.5 shrink-0 text-mute" />{s}</li>)}</ul>
        </Details>
      )}
    </Card>
  );
}

const clock = (t: number) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const day = (t: number) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
const POKEDEX_ICON = assetUrl('site/assets/ui/menu-pokedex.png');

/** Plano do personagem: objetivo, agora e próximo, Pokédex com barra, alvo com sprite, build como checklist. */
function PlanCard({ accountId, plan, cfg, full, onFull }: { accountId: string; plan: ProgressionView; cfg?: ProgressionConfig; full: boolean; onFull: () => void }) {
  const setP = (patch: Partial<ProgressionConfig>) => void window.pokeauto.autopilot.setProgression(accountId, patch);
  const obj = OBJECTIVE[plan.objective];
  const cap = plan.capture;
  const left = cap.deadline ? cap.deadline - Date.now() : null;
  const span = cap.deadline && cap.startedAt ? cap.deadline - cap.startedAt : null;
  const done = plan.build.filter((b) => b.state === 'done').length;
  return (
    <Card title="Plano do personagem" right={<Chip tone={obj.tone}>{obj.label}</Chip>}>
      <p className="text-md font-medium text-ink">{plan.goal}</p>
      {!plan.active ? (
        full
          ? <p className="mt-2 text-xs text-mute">Esperando a conta ficar online no Modo Leve.</p>
          : <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-mute">O plano só roda no modo Completo.<Button small variant="primary" onClick={onFull}><Bot size={12} aria-hidden />Usar o Completo</Button></div>
      ) : (
        <div className="mt-2 flex flex-col gap-1 text-body">
          <p className="flex gap-2"><Play size={13} aria-hidden className="mt-1 shrink-0 text-ok" /><span className="min-w-0 text-ink-2">{plan.now}</span></p>
          <p className="flex gap-2"><ArrowRight size={13} aria-hidden className="mt-1 shrink-0 text-mute" /><span className="min-w-0 text-mute">{plan.next}</span></p>
          {plan.blockers.length > 0 && <Banner className="mt-2" tone="warn" title="Bloqueado">{plan.blockers.join(' ')}</Banner>}
        </div>
      )}

      <div className="mt-4 grid gap-4 @min-[40rem]:grid-cols-2">
        <div className="rounded-md bg-recess p-3">
          <div className="flex items-center gap-2 text-micro text-mute"><GameImg src={POKEDEX_ICON} size={16} />Pokédex<Tip label="Sobre a contagem">Espécies das hunts comuns. {fmt(cap.missing)} ainda faltam e dá para capturar (hunt liberada, sem nocaute recente).</Tip></div>
          <div className="pa-stat mt-1 text-xl text-ink">{fmt(cap.caught)}<span className="text-sm text-mute"> / {fmt(cap.total)}</span></div>
          <Meter className="mt-1.5" tone="accent" label="Pokédex capturada" value={cap.caught} max={cap.total || 1} />
          <div className="mt-1 text-micro text-mute">{fmt(cap.missing)} capturáveis agora</div>
        </div>
        <div className="flex items-center gap-3 rounded-md bg-recess p-3">
          {cap.target ? <PokemonSprite name={cap.target.name} size={48} label={cap.target.name} /> : <GameImg src={POKEDEX_ICON} size={40} />}
          <div className="min-w-0 flex-1">
            <div className="text-micro text-mute">Alvo de captura</div>
            <div className="truncate text-sm font-medium text-ink">{cap.target ? cap.target.name : 'Nenhum'}</div>
            {cap.target && <div className="truncate text-micro text-mute">{cap.target.slug} · nv {cap.target.huntLevel}{cap.method === 'manual' ? ' · sem VIP' : ''}</div>}
            {left !== null && (
              <div className="mt-1.5 flex items-center gap-2">
                {span ? <Meter className="flex-1" size="sm" tone={left > 0 ? 'accent' : 'warn'} label="Tempo restante no alvo" value={Math.max(0, left)} max={span} /> : null}
                <span className="pa-mono shrink-0 text-micro text-ink-2">{left > 0 ? fmtDur(left) : 'esgotado'}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      <Details summary={<>Build <span className="pa-num text-ink-2">{done}/{plan.build.length}</span></>} className="mt-4">
        <ul className="grid gap-x-6 gap-y-1.5 @min-[40rem]:grid-cols-2">
          {plan.build.map((b) => {
            const s = BUILD_STATE[b.state];
            return (
              <li key={b.id} className="flex min-w-0 items-center gap-2 text-xs" title={`${s.label} · ${b.message}`}>
                <span className={`shrink-0 ${s.cls}`} role="img" aria-label={s.label}>{s.icon}</span>
                <span className={`min-w-0 truncate ${b.state === 'off' || b.state === 'manual' ? 'text-mute' : 'text-ink-2'}`}>{b.label}</span>
                <span className="ml-auto hidden min-w-0 truncate text-mute @min-[52rem]:inline">{b.message}</span>
              </li>
            );
          })}
        </ul>
      </Details>

      {plan.hunts.length > 0 && (
        <Details summary={`Medido por hunt (${plan.hunts.length})`} className="mt-4">
          <ul className="flex flex-col gap-1 text-xs">
            {plan.hunts.map((h) => (
              <li key={h.slug} className="flex justify-between gap-3">
                <span className="truncate text-ink-2">{h.slug} <span className="text-mute">· {h.minutes} min</span></span>
                <span className="flex shrink-0 items-center gap-1 pa-mono text-ink-2">{h.xpPerHour !== null ? <>{fmt(h.xpPerHour)} XP/h · <Gold size={11} />{fmt(h.goldPerHour ?? 0)}/h</> : 'medindo (5 min)'}</span>
              </li>
            ))}
          </ul>
        </Details>
      )}

      <Details summary={`Marcos (${plan.milestones.length})`} className="mt-3">
        {plan.milestones.length === 0 ? <p className="text-xs text-mute">Nenhum marco ainda.</p> : (
          <ol className="max-h-48 flex flex-col gap-1.5 overflow-y-auto text-xs">
            {plan.milestones.map((m, i) => (
              <li key={`${m.at}-${i}`} className="flex items-center gap-2"><Dot tone="accent" /><span className="shrink-0 pa-mono text-mute">{day(m.at)} {clock(m.at)}</span><span className="text-ink-2">{m.text}</span></li>
            ))}
          </ol>
        )}
      </Details>

      {cfg && (
        <Details summary="Partes da progressão" className="mt-3 border-t border-line-subtle pt-3">
          {PROGRESSION_TOGGLES.map((t) => (
            <Toggle key={t.key} label={t.label} description={t.description} checked={cfg[t.key] as boolean} onChange={(v) => setP({ [t.key]: v })} />
          ))}
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {([['captureMinutes', 'Tempo por espécie (min)'], ['holdMinutes', 'Bloco do plano (min)'], ['goldTarget', 'Farm de gold abaixo de']] as const).map(([k, label]) => (
              <label key={k} className="flex flex-col gap-1 text-xs text-mute">
                {label}
                <Input className="h-8 pa-num" type="number" min={0} value={cfg[k]} onChange={(ev) => setP({ [k]: Math.max(0, num(ev.target.value, cfg[k])) })} />
              </label>
            ))}
          </div>
        </Details>
      )}
    </Card>
  );
}
