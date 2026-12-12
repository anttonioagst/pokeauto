import { ChevronRight, Sparkles, Swords } from 'lucide-react';
import { useMemo, useState } from 'react';
import { META_BRACKETS, OUTLAND_TABLE } from '../../electron/autopilot/routes-meta';
import { BOOST_LABEL, SOURCE_LABEL, type AccountInsights, type BoostInfo, type InsightsView } from '../../shared/insights';
import type { AccountView, Snapshot } from '../../shared/types';
import { fmt, fmtDur } from '../lib/store';
import { boostEnd, fmtGold, fmtLeft, useInsights } from '../lib/insights';
import { boostIcon, currencyIcon } from '../lib/gameIcons';
import { BallImage, GameImg, ItemImage } from './GameIcon';
import { Details, Meter, Metric } from './kit';
import { Input } from '@/components/shadcn/input';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { Block } from './LightBag';
import { TrainerHeader, WalletSlots } from './TrainerCard';
import { qtyLabel } from './ItemIcon';
import { Empty, Segmented } from './ui';

const pct = (mult: number) => `+${((mult - 1) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

type Hunt = AccountView['hunts'][number];

/** Hunt com maior nível mínimo liberado e a primeira ainda trancada. */
export function huntPlan(level: number, hunts: Hunt[]): { best: Hunt | null; next: Hunt | null } {
  const sorted = [...hunts].filter((h) => h.minLevel > 0 || h.slug).sort((a, b) => a.minLevel - b.minLevel);
  const open = sorted.filter((h) => h.minLevel <= level);
  return { best: open[open.length - 1] ?? null, next: sorted.find((h) => h.minLevel > level) ?? null };
}

/** O que vale fazer agora, em frases curtas; no máximo três, a mais urgente primeiro. */
export function nextActions(a: AccountView, ins: AccountInsights | undefined, now: number): string[] {
  const out: string[] = [];
  if (a.status === 'terminal') out.push('Conta bloqueada pelo jogo. Confira a sessão em Contas.');
  else if (a.mode === 'visual') out.push('Passe para o Modo Leve para o PokeAuto ler bônus e hunt.');
  else if (a.status !== 'online') out.push('Reconecte a conta para continuar farmando.');
  if (a.mode === 'light' && a.status === 'online') {
    const soon = (ins?.boosts ?? []).filter((b) => b.until - now < 30 * 60_000).sort((x, y) => x.until - y.until)[0];
    if (soon) out.push(`${BOOST_LABEL[soon.key]} (${SOURCE_LABEL[soon.source]}) acaba em ${fmtLeft(soon.until - now)}.`);
    else if (ins?.hasState && ins.boosts.length === 0) {
      const linked = (ins.livesLinked ?? []).map((p) => SOURCE_LABEL[p]);
      out.push(linked.length
        ? `Nenhum bônus ativo. Pontos de ${linked.join(' ou ')} rendem horas de XP, Captura e Shiny nesta conta.`
        : 'Nenhum bônus ativo. Os prêmios de Twitch e Kick vão para a conta vinculada a elas; aqui, só bônus da Loja.');
    }
    if (ins && ins.inventoryValue >= 1000 && ins.topItems[0]) out.push(`Mochila vale ${fmtGold(ins.inventoryValue)} gold no NPC. Maior: ${ins.topItems[0].name} ${qtyLabel(ins.topItems[0].qty)}.`);
  }
  return out.slice(0, 3);
}

function BoostChip({ b, now }: { b: BoostInfo; now: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-hover px-2 py-1.5 text-xs" title={`${BOOST_LABEL[b.key]} (${SOURCE_LABEL[b.source]}): acaba em ${fmtLeft(b.until - now)}`}>
      <GameImg src={boostIcon(b.key)} size={16} />
      <span className="font-semibold text-ink">{BOOST_LABEL[b.key]}</span>
      <span className="text-mute">{SOURCE_LABEL[b.source]}</span>
      <span className="pa-num text-ink-2">{fmtLeft(b.until - now)}</span>
    </span>
  );
}

/** Progresso de nível entre dois marcos (hunt atual → próxima; marco anterior → próximo). */
function LevelTrack({ from, to, level, label }: { from: number; to: number; level: number; label: string }) {
  return (
    <div className="mt-2 flex items-center gap-2">
      <span className="pa-num text-micro text-mute">{fmt(from)}</span>
      <Meter value={Math.max(0, level - from)} max={Math.max(1, to - from)} tone="xp" label={label} className="flex-1" />
      <span className="pa-num text-micro text-mute">{fmt(to)}</span>
    </div>
  );
}

function AccountCard({ a, ins, now }: { a: AccountView; ins: AccountInsights | undefined; now: number }) {
  const light = a.mode === 'light' && a.status === 'online';
  const { best, next } = useMemo(() => huntPlan(a.level, a.hunts), [a.level, a.hunts]);
  const current = a.hunts.find((h) => h.slug === a.huntSlug);
  const bracketIdx = META_BRACKETS.findIndex((b) => b.minLevel > a.level);
  const bracketNext = bracketIdx >= 0 ? META_BRACKETS[bracketIdx] : null;
  const bracketPrev = bracketIdx > 0 ? META_BRACKETS[bracketIdx - 1] : null;
  const today = ins?.today;
  const actions = nextActions(a, ins, now);
  const m = a.metrics;
  const shinyEnd = ins ? boostEnd(ins.boosts, 'shiny') : null;
  const hasToday = !!today && (today.kills > 0 || today.gold > 0 || today.captures > 0);

  return (
    <section className="@container flex flex-col overflow-hidden rounded-lg border border-line bg-card" aria-label={a.label}>
      <TrainerHeader a={a} />
      <div className="flex flex-col gap-3 px-4 pb-4">
        <WalletSlots a={a} />

        <Block title="Hunt" aside={light && best && best.slug === a.huntSlug ? <span className="text-ink-2">Maior nível liberado</span> : undefined}>
          {!light ? <p className="text-body text-ink-2">{a.mode === 'visual' ? 'Hunt sem leitura no Modo Visual.' : 'Sem leitura ao vivo.'}</p> : a.huntSlug ? (
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-md font-bold text-ink">{current?.name ?? a.huntSlug}</span>
                {current && <span className="text-xs text-mute">a partir do Nv <b className="pa-stat text-ink-2">{fmt(current.minLevel)}</b></span>}
              </div>
              {best && best.slug !== a.huntSlug && <p className="mt-0.5 text-xs text-mute">Maior nível liberado · <span className="font-semibold text-ink-2">{best.name}</span> (Nv {fmt(best.minLevel)})</p>}
            </div>
          ) : <p className="text-body text-mute">{a.hunts.length ? 'Sem hunt ativa' : 'Aguardando o catálogo do jogo'}</p>}
          {next && (
            <div>
              <p className="text-xs text-mute">Próxima: <span className="font-semibold text-ink-2">{next.name}</span> no Nv {fmt(next.minLevel)} · {(() => { const n = Math.max(0, next.minLevel - a.level); return <>falta{n === 1 ? '' : 'm'} <b className="pa-stat text-ink">{fmt(n)}</b> {n === 1 ? 'nível' : 'níveis'}</>; })()}</p>
              <LevelTrack from={best?.minLevel ?? 0} to={next.minLevel} level={a.level} label={`Níveis até ${next.name}`} />
            </div>
          )}
        </Block>

        <Details summary={<>Marco e bônus{ins && ins.boosts.length ? ` · ${ins.boosts.length} ativo${ins.boosts.length === 1 ? '' : 's'}` : ''}</>}>
        <div className="flex flex-col gap-3">
        <Block title="Marco" aside={bracketNext ? `${META_BRACKETS.length - bracketIdx} restantes` : undefined}>
          {bracketNext ? (
            <div>
              <p className="text-body text-ink"><span className="font-semibold">{bracketNext.label}</span> <span className="text-mute">no Nv {fmt(bracketNext.minLevel)} · faltam <b className="pa-stat text-ink">{fmt(Math.max(0, bracketNext.minLevel - a.level))}</b></span></p>
              <LevelTrack from={bracketPrev?.minLevel ?? 0} to={bracketNext.minLevel} level={a.level} label={`Níveis até ${bracketNext.label}`} />
            </div>
          ) : <p className="text-body text-mute">Todos os marcos alcançados</p>}
        </Block>

        <Block title="Bônus" aside={ins?.xpMult && (ins.xpMult.trainer > 1 || ins.xpMult.pokemon > 1) ? <span className="pa-num text-ink-2">XP {pct(ins.xpMult.trainer)} · pokémon {pct(ins.xpMult.pokemon)}</span> : undefined}>
          {!light && !ins?.hasState ? <p className="text-body text-mute">Só no Modo Leve conectado</p>
            : ins && ins.boosts.length ? (
              <div className="flex flex-wrap gap-1.5">{ins.boosts.map((b) => <BoostChip key={`${b.source}-${b.key}`} b={b} now={now} />)}</div>
            ) : <p className="text-body text-mute">Nenhum ativo</p>}
          {shinyEnd && <p className="inline-flex items-center gap-1.5 text-xs text-ink-2"><Sparkles size={12} aria-hidden className="text-gold" />Chance de shiny em alta por mais {fmtLeft(shinyEnd - now)}</p>}
        </Block>
        </div>
        </Details>

        <Block title="Hoje" aside={light ? <span className="pa-num">{fmt(m.xpPerHour)} XP/h · sessão de {fmtDur(now - m.startedAt)}</span> : undefined}>
          {hasToday ? (
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 @min-[26rem]:grid-cols-4">
              <Metric size="sm" icon={<Swords size={12} />} label="Abates" value={fmt(today!.kills)} />
              <Metric size="sm" tone="gold" icon={<GameImg src={currencyIcon('gold')} size={14} />} label="Gold" value={fmtGold(today!.gold)} />
              <Metric size="sm" icon={<BallImage id={1} size={14} />} label="Capturas" value={fmt(today!.captures)} sub={ins?.owned ? `${fmt(ins.owned.total)} na conta` : undefined} />
              <Metric size="sm" tone={m.shinies > 0 ? 'gold' : undefined} icon={<GameImg src={boostIcon('shiny')} size={14} />} label="Shinies" value={today!.shinies.length} sub={ins?.owned ? `${fmt(ins.owned.shiny)} na conta` : undefined} />
            </div>
          ) : <p className="text-body text-mute">Sem rendimento lido ainda. O PokeAuto conta a partir de quando a conta conecta.</p>}
          {today && today.drops.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Drops de hoje">
              {today.drops.slice(0, 10).map((d) => (
                <li key={d.id} className="pa-slot relative grid size-12 place-items-center rounded-md" title={`${d.name} ${qtyLabel(d.qty)}${d.npcPrice > 0 ? ` · ${fmtGold(d.npcPrice)} gold cada no NPC` : ''}`}>
                  <ItemImage icon={d.icon} id={d.id} name={d.name} size={28} />
                  <span className="pa-stat absolute bottom-0.5 right-1 text-xs text-ink [text-shadow:0_1px_0_var(--color-wood-line),0_0_2px_var(--color-wood-line)]">{qtyLabel(d.qty).replace(/^×/, '')}</span>
                  <span className="sr-only">{d.name}</span>
                </li>
              ))}
            </ul>
          )}
        </Block>

        {actions.length > 0 && (
          <Block title="Vale fazer agora">
            <ul className="flex flex-col gap-1.5">
              {actions.map((t) => <li key={t} className="flex gap-2 text-body text-ink"><ChevronRight size={14} aria-hidden className="mt-1 shrink-0 text-brand" />{t}</li>)}
            </ul>
          </Block>
        )}
      </div>
    </section>
  );
}

function Totals({ snap, view }: { snap: Snapshot; view: InsightsView | null }) {
  const online = snap.accounts.filter((a) => a.mode === 'light' && a.status === 'online');
  const xph = online.reduce((s, a) => s + a.metrics.xpPerHour, 0);
  const days = snap.accounts.map((a) => view?.accounts[a.id]?.today);
  const gold = days.reduce((s, d) => s + (d?.gold ?? 0), 0);
  const shinies = days.reduce((s, d) => s + (d?.shinies.length ?? 0), 0);
  return (
    <div className="mb-5 grid grid-cols-2 gap-3 @min-[40rem]:grid-cols-4">
      {([
        ['Online no Modo Leve', `${online.length} de ${snap.accounts.length}`, undefined, null],
        ['XP por hora', fmt(xph), 'xp', <GameImg key="x" src={boostIcon('pokexp')} size={14} />],
        ['Gold hoje', fmtGold(gold), 'gold', <GameImg key="g" src={currencyIcon('gold')} size={14} />],
        ['Shinies hoje', String(shinies), shinies > 0 ? 'gold' : undefined, <GameImg key="s" src={boostIcon('shiny')} size={14} />],
      ] as const).map(([k, v, tone, icon]) => (
        <div key={k} className="rounded-lg border border-line bg-panel px-4 py-3">
          <Metric icon={icon ?? undefined} label={k} value={v} tone={tone} />
        </div>
      ))}
    </div>
  );
}

type Ref = 'hunts' | 'brackets' | 'outland';

/** Referência escondida: a lista completa de hunts (com busca), os marcos e a tabela de Outland. */
function Reference({ snap }: { snap: Snapshot }) {
  const [tab, setTab] = useState<Ref>('hunts');
  const [q, setQ] = useState('');
  const hunts = useMemo(() => {
    const map = new Map<string, { slug: string; name: string; minLevel: number; accounts: string[] }>();
    for (const a of snap.accounts) for (const h of a.hunts) {
      const cur = map.get(h.slug) ?? { ...h, accounts: [] };
      cur.accounts.push(a.label);
      map.set(h.slug, cur);
    }
    return [...map.values()].sort((a, b) => a.minLevel - b.minLevel);
  }, [snap.accounts]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? hunts.filter((h) => h.name.toLowerCase().includes(needle) || h.slug.includes(needle)) : hunts;

  return (
    <Collapsible className="group/ref mt-6 rounded-lg border border-line bg-card">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-body text-ink-2 transition-colors hover:text-ink">
        <ChevronRight size={14} aria-hidden className="transition-transform group-data-[state=open]/ref:rotate-90" />
        Buscar hunt, marcos e Outland
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className="border-t border-line-subtle p-4 data-[state=closed]:hidden">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Segmented<Ref> label="Referência" value={tab} onChange={setTab} options={[{ id: 'hunts', label: `Hunts (${hunts.length})` }, { id: 'brackets', label: 'Marcos' }, { id: 'outland', label: 'Outland' }]} />
          {tab === 'hunts' && <Input type="search" aria-label="Buscar hunt" placeholder="Buscar por nome ou slug" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-56" />}
        </div>

        {tab === 'hunts' && (hunts.length === 0 ? <p className="text-sm text-mute">Nenhuma hunt lida ainda. O catálogo vem do servidor quando uma conta está no Modo Leve.</p> : shown.length === 0 ? <p className="text-sm text-mute">Nenhuma hunt com “{q}”.</p> : (
          <div className="max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-card"><tr className="text-left text-xs text-mute"><th className="pb-2 font-medium">Hunt</th><th className="pb-2 text-right font-medium">Nível mín.</th><th className="pb-2 pl-6 font-medium">Contas</th></tr></thead>
              <tbody>
                {shown.slice(0, 80).map((h) => (
                  <tr key={h.slug} className="border-t border-line-subtle">
                    <td className="py-2"><div className="text-ink">{h.name}</div><div className="font-mono text-xs text-mute">{h.slug}</div></td>
                    <td className="text-right pa-mono text-ink-2">{h.minLevel || '—'}</td>
                    <td className="pl-6 text-xs text-mute">{h.accounts.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length > 80 && <p className="mt-2 text-xs text-mute">Mostrando 80 de {shown.length}. Refine a busca.</p>}
          </div>
        ))}

        {tab === 'brackets' && (
          <ul className="divide-y divide-line-subtle">
            {META_BRACKETS.map((b) => {
              const reached = snap.accounts.filter((a) => a.level >= b.minLevel).length;
              return (
                <li key={b.id} className="py-2.5 text-sm first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-ink">{b.label} <span className="pa-mono text-mute">· nv {b.minLevel.toLocaleString('pt-BR')}+</span></span>
                    <span className="text-xs tabular-nums text-mute">{reached} de {snap.accounts.length} contas</span>
                  </div>
                  <div className="text-xs text-mute">Fonte: {b.source}</div>
                </li>
              );
            })}
          </ul>
        )}

        {tab === 'outland' && (
          <>
            <p className="mb-3 text-body text-mute">Outland tem 40 degraus e começa no nível 150. Não gera shiny, só drops. Com o servidor informando os valores reais, o Autopilot usa os dele; esta tabela é o plano B.</p>
            <ul className="grid grid-cols-1 gap-x-8 text-sm sm:grid-cols-2">
              {OUTLAND_TABLE.map((t) => (
                <li key={t.tier} className="flex justify-between border-t border-line-subtle py-1.5"><span className="text-ink-2">Degrau {t.tier} <span className="text-mute">×{t.multiplier}</span></span><span className="pa-mono text-mute">nv {t.minLevel.toLocaleString('pt-BR')}</span></li>
              ))}
            </ul>
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Painel "Suas contas no PokeIdle": progresso, hunt, bônus, rendimento do dia e o que fazer agora. */
export function PokeIdleDetails({ snap }: { snap: Snapshot }) {
  const view = useInsights();
  const now = Date.now();
  return (
    <div>
      {snap.accounts.length === 0 ? (
        <Empty>Adicione uma conta para ver progresso, bônus e o que rendeu hoje.</Empty>
      ) : (
        <>
          <Totals snap={snap} view={view} />
          <div className="grid items-start gap-4 @min-[44rem]:grid-cols-2">
            {snap.accounts.map((a) => <AccountCard key={a.id} a={a} ins={view?.accounts[a.id]} now={now} />)}
          </div>
        </>
      )}
      <Reference snap={snap} />
    </div>
  );
}
