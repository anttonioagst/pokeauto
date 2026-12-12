import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type { ActivityFileEvent } from '../../shared/activity';
import type { InsightsView } from '../../shared/insights';
import { CURRENCIES } from '../../shared/farm';
import type { AccountView, Snapshot } from '../../shared/types';
import { type Cat, type FeedRow, GOOD, bucketOf, buildFeed, collapse, isToday, rowTime, splitSale } from '../lib/activityFeed';
import { boostIcon, currencyIcon } from '../lib/gameIcons';
import { Coverage, ReadingStatus } from './AppStates';
import { currentInsights, fmtGold, useInsightsReading, useReading } from '../lib/insights';
import { fmt, fmtCompact } from '../lib/store';
import { PlatformIcon } from './BrandIcons';
import { BallImage, GameImg, ItemImage, PokemonSprite } from './GameIcon';
import { Button as ShButton } from '@/components/shadcn/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/shadcn/toggle-group';
import { cn } from '@/lib/utils';
import { Metric, Select } from './kit';
import { PaIcon, type PaIconName } from './PaIcons';
import { qtyLabel } from './ItemIcon';
import { Empty } from './ui';
import { Badge } from '@/components/shadcn/badge';
import { CURRENCY_ICON, CURRENCY_NAME, amount, nameBook, nameSourcesOf } from './farm-market';

export { splitSale };

interface CatInfo { label: string; icon: PaIconName; color: string }

// Só momentos bons (tons do jogo: dourado, raridade mítica, verde) e alertas têm cor; o resto usa o neutro.
const NEUTRAL = '#919191';
const CATS: Record<Cat, CatInfo> = {
  shiny: { label: 'Shiny', icon: 'shiny', color: '#ffd166' },
  drop: { label: 'Drop raro', icon: 'drop', color: '#be66ff' },
  level: { label: 'Nível', icon: 'level', color: '#4ade80' },
  sale: { label: 'Venda', icon: 'sale', color: NEUTRAL },
  buy: { label: 'Compra', icon: 'buy', color: NEUTRAL },
  routine: { label: 'Rotina', icon: 'routine', color: NEUTRAL },
  hunt: { label: 'Hunt', icon: 'route', color: NEUTRAL },
  lives: { label: 'Lives e bônus', icon: 'lives', color: NEUTRAL },
  message: { label: 'Mensagem', icon: 'message', color: NEUTRAL },
  alert: { label: 'Alerta', icon: 'alert', color: '#fca5a5' },
  system: { label: 'Sistema', icon: 'system', color: NEUTRAL },
};
const CAT_ORDER: Cat[] = ['shiny', 'drop', 'level', 'sale', 'buy', 'routine', 'hunt', 'lives', 'message', 'alert', 'system'];

type TypeFilter = 'all' | 'good' | Cat;
const tint = (hex: string, a: number) => `${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}`;

// ---------- itens do dia ----------

interface ItemLine { id: string; name: string; icon: string | null; npcPrice: number; total: number; byAccount: { label: string; qty: number }[] }

/** Drops do dia agrupados por item e por conta, com o valor estimado no NPC (quando o catálogo traz preço). */
export function groupItems(view: InsightsView | null, labels: Record<string, string>, only: string | null = null): { lines: ItemLine[]; value: number; priced: boolean } {
  const map = new Map<string, ItemLine>();
  for (const [accId, ins] of Object.entries(view?.accounts ?? {})) {
    if (only && accId !== only) continue;
    for (const d of ins.today.drops) {
      const cur = map.get(d.id) ?? { id: d.id, name: d.name, icon: d.icon, npcPrice: d.npcPrice, total: 0, byAccount: [] };
      cur.total += d.qty;
      cur.byAccount.push({ label: labels[accId] ?? accId, qty: d.qty });
      map.set(d.id, cur);
    }
  }
  const lines = [...map.values()].sort((a, b) => b.npcPrice * b.total - a.npcPrice * a.total || b.total - a.total);
  return { lines, value: lines.reduce((s, l) => s + l.npcPrice * l.total, 0), priced: lines.some((l) => l.npcPrice > 0) };
}

function TodayItems({ view, labels, only }: { view: InsightsView | null; labels: Record<string, string>; only: string | null }) {
  const { lines, value, priced } = useMemo(() => groupItems(view, labels, only), [view, labels, only]);
  const multi = Object.keys(view?.accounts ?? {}).length > 1 && !only;
  return (
    <section aria-labelledby="act-items">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="act-items" className="text-md font-semibold text-ink">Itens de hoje</h2>
        {priced && <span className="text-xs text-mute">No NPC: <span className="pa-num text-ink">{fmtGold(value)} gold</span></span>}
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-card">
        {lines.length === 0 ? (
          <p className="px-4 py-3 text-body text-mute">Nenhum drop contado hoje ainda.</p>
        ) : (
          <ul className="divide-y divide-line-subtle">
            {lines.slice(0, 6).map((l) => (
              <li key={l.id} className="flex items-center gap-3 px-3 py-2 text-body">
                <ItemImage icon={l.icon} id={l.id} name={l.name} size={26} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-ink">{l.name}</div>
                  {multi && <div className="truncate text-xs text-mute">{l.byAccount.map((b) => `${b.label} ${qtyLabel(b.qty)}`).join(' · ')}</div>}
                </div>
                <div className="shrink-0 text-right">
                  <div className="pa-num text-ink">{qtyLabel(l.total)}</div>
                  {l.npcPrice > 0 && <div className="pa-num text-xs text-mute">{fmtCompact(l.npcPrice * l.total)} gold</div>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {lines.length > 6 && <p className="border-t border-line-subtle px-4 py-2 text-xs text-mute">Mais {lines.length - 6} itens de menor valor.</p>}
      </div>
    </section>
  );
}

// ---------- movimentos da leitura do farm ----------

/**
 * Vendas por moeda e drops da leitura atual de cada conta (FarmView.current). Usa só os campos tipados do contrato:
 * nada aqui lê o texto do feed. Moedas ficam separadas e contas nunca se somam.
 */
export function FarmMoves({ accounts }: { accounts: AccountView[] }) {
  const rows = accounts.flatMap((a) => {
    const c = a.farm?.current;
    if (!c) return [];
    const money = CURRENCIES.filter((cur) => c.sales[cur] != null);
    if (!money.length && !c.drops.length) return [];
    return [{ a, c, money, book: nameBook(nameSourcesOf(a)) }];
  });
  if (!rows.length) return null;
  return (
    <section aria-labelledby="act-farm" className="mt-6">
      <h2 id="act-farm" className="mb-2 text-md font-semibold text-ink">Leitura do farm</h2>
      <ul className="divide-y divide-line-subtle overflow-hidden rounded-lg border border-line bg-card">
        {rows.map(({ a, c, money, book }) => (
          <li key={a.id} className="flex flex-col gap-1.5 px-3 py-2 text-body">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-ink">{a.label}</span>
              <span className="truncate text-xs text-mute">{c.slug ?? 'área —'}{a.farm?.stale ? ' · último retrato' : ''}</span>
            </div>
            {money.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-2">
                <span className="text-xs text-mute">Vendido</span>
                {money.map((cur) => (
                  <span key={cur} className="inline-flex items-center gap-1">
                    <GameImg src={currencyIcon(CURRENCY_ICON[cur])} size={14} label={CURRENCY_NAME[cur]} />
                    <span className="pa-num text-ink">{amount(c.sales[cur])}</span>
                  </span>
                ))}
              </div>
            )}
            {c.drops.length > 0 && (
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
                {c.drops.map((d) => <li key={d.itemId}>{book.item(d.itemId)} <span className="pa-num text-ink">×{qtyLabel(d.qty)}</span></li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-mute">Visita atual, por conta e por moeda. Não soma contas nem moedas.</p>
    </section>
  );
}

// ---------- resumo ----------

function DaySummary({ snap, view, rows, only, now }: { snap: Snapshot; view: InsightsView | null; rows: FeedRow[] | null; only: string | null; now: number }) {
  const accs = snap.accounts.filter((a) => !only || a.id === only);
  const days = accs.map((a) => view?.accounts[a.id]?.today);
  const today = rows?.filter((r) => isToday(r.ts, now) && (!only || r.accountId === only)) ?? [];
  const levels = today.filter((r) => r.cat === 'level' && r.levels).reduce((s, r) => s + (r.levels!.to - r.levels!.from), 0);
  const shinies = days.reduce((s, d) => s + (d?.shinies.length ?? 0), 0);
  return (
    <section aria-label="Resumo de hoje" className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-line bg-card px-5 py-4 @min-[40rem]:grid-cols-4">
      <Metric size="sm" tone="xp" icon={<GameImg src={boostIcon('xp')} size={14} />} label="XP na sessão" value={fmtCompact(accs.reduce((s, a) => s + a.metrics.xpTotal, 0))} />
      <Metric size="sm" tone="gold" icon={<GameImg src={currencyIcon('gold')} size={14} />} label="Gold hoje" value={view ? fmtCompact(days.reduce((s, d) => s + (d?.gold ?? 0), 0)) : '—'} />
      <Metric size="sm" icon={<BallImage id={1} size={14} />} label="Capturas" value={view ? fmt(days.reduce((s, d) => s + (d?.captures ?? 0), 0)) : '—'} sub={view && shinies ? <span className="text-gold">{fmt(shinies)} shiny</span> : undefined} />
      <Metric size="sm" tone={levels ? 'ok' : undefined} icon={<PaIcon name="level" size={14} />} label="Níveis" value={rows ? `+${fmt(levels)}` : '—'} sub={rows ? `${fmt(today.filter((r) => r.routineDone).length)} rotinas feitas` : undefined} />
    </section>
  );
}

// ---------- linha do feed ----------

function Visual({ r }: { r: FeedRow }) {
  const info = CATS[r.cat];
  if (r.cat === 'shiny' && r.subject) {
    return (
      <span className="relative">
        <PokemonSprite name={r.subject} size={36} />
        <span className="absolute -right-1 -top-1 text-gold" aria-hidden><PaIcon name="shiny" size={13} tint={0.5} /></span>
      </span>
    );
  }
  if (r.cat === 'drop' && r.subject) return <ItemImage name={r.subject} size={32} />;
  if (r.cat === 'sale') return <GameImg src={currencyIcon('gold')} size={26} />;
  // Lives: o ícone da plataforma (Twitch ou Kick) no lugar do genérico.
  if ((r.platform === 'twitch' || r.platform === 'kick') && (r.cat === 'lives' || r.cat === 'alert')) {
    return (
      <span className="relative grid size-8 place-items-center rounded-md bg-strong" aria-hidden>
        <PlatformIcon platform={r.platform} size={r.platform === 'kick' ? 13 : 16} />
        {r.cat === 'alert' && <span className="absolute -bottom-1 -right-1 text-danger"><PaIcon name="alert" size={12} tint={0.4} /></span>}
      </span>
    );
  }
  // Cor só onde pede atenção (alerta) ou celebra (momento bom); o resto fica neutro.
  const loud = r.cat === 'alert' || GOOD.has(r.cat);
  return (
    <span className={`grid size-8 place-items-center rounded-md ${loud ? '' : 'bg-strong text-ink-2'}`} style={loud ? { backgroundColor: tint(info.color, 0.12), color: info.color } : undefined} aria-hidden>
      <PaIcon name={info.icon} size={17} tint={0.25} />
    </span>
  );
}

function Row({ r, now, unread, showAccount }: { r: FeedRow; now: number; unread: boolean; showAccount: boolean }) {
  const info = CATS[r.cat];
  const good = GOOD.has(r.cat);
  const text = r.cat === 'level' && r.levels
    ? (r.levels.to - r.levels.from > 1 ? `Subiu do nível ${fmt(r.levels.from)} ao ${fmt(r.levels.to)}` : `Chegou ao nível ${fmt(r.levels.to)}`)
    : r.text;
  return (
    <li
      className={cn('relative flex items-center gap-3 px-4 py-2.5 text-body', good && 'bg-raised', !unread && !good && r.cat !== 'alert' && 'opacity-80')}
      style={good ? { boxShadow: `inset 2px 0 0 ${info.color}` } : undefined}
    >
      <span className="grid w-9 shrink-0 place-items-center"><Visual r={r} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className={r.cat === 'alert' ? 'font-medium text-danger' : 'text-mute'}>{info.label}</span>
          {showAccount && r.account && <span className="text-ink-2">{r.account}</span>}
          {r.detail && <span className="text-mute">{r.detail}</span>}
          {r.count > 1 && r.cat !== 'level' && <span className="pa-num text-mute">{r.count}×</span>}
          {r.delivered === false && <span className="text-danger">falha no Discord</span>}
          {unread && <Badge variant="brand">novo</Badge>}
        </div>
        <div className={cn('mt-0.5 line-clamp-2 break-words text-ink', good && 'font-medium')} title={text}>{text}</div>
      </div>
      {r.value != null && <span className="pa-num shrink-0 text-ink">+{fmtGold(r.value)}</span>}
      <time dateTime={new Date(r.ts).toISOString()} title={new Date(r.ts).toLocaleString('pt-BR')} className="pa-num w-16 shrink-0 text-right text-xs text-mute">{rowTime(r.ts, now)}</time>
    </li>
  );
}

// ---------- tela ----------

const readEvents = () => window.pokeauto.activity.events();
const noEvents: ActivityFileEvent[] = [];

function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), everyMs); return () => window.clearInterval(t); }, [everyMs]);
  return now;
}

const LIMIT = 250;

function ChipLabel({ children, count, color }: { children: ReactNode; count: ReactNode; color?: string }) {
  return (
    <>
      {color && <span className="size-2 rounded-full" style={{ backgroundColor: color }} aria-hidden />}
      {children}
      <span className="pa-num text-xs text-mute">{count}</span>
    </>
  );
}

export function ActivityView({ snap }: { snap: Snapshot }) {
  const [type, setType] = useState<TypeFilter>('all');
  const [account, setAccount] = useState<string | null>(null);
  const insights = useInsightsReading(snap.accounts.length > 0);
  const history = useReading(readEvents, 60_000);
  const file = history.data ?? noEvents;
  const selected = snap.accounts.filter(a => !account || a.id === account);
  const view = currentInsights(insights.data, selected);
  const now = useNow();
  const labels = useMemo(() => Object.fromEntries(snap.accounts.map((a) => [a.id, a.label])), [snap.accounts]);
  // Marca de "visto" mantida pelo App (shellData.useUnreadActivity); aqui só lemos o valor de antes desta visita.
  const [seenAtOpen] = useState(() => { try { return Number(localStorage.getItem('pokeauto.activitySeenAt')) || 0; } catch { return 0; } });

  const all = useMemo(() => buildFeed(snap, file), [snap, file]);
  const byAccount = useMemo(() => (account ? all.filter((r) => r.accountId === account || r.accountId === null) : all), [all, account]);
  const counts = useMemo(() => {
    const c: Partial<Record<Cat, number>> = {};
    for (const r of byAccount) c[r.cat] = (c[r.cat] ?? 0) + 1;
    return c;
  }, [byAccount]);
  const goodCount = (counts.shiny ?? 0) + (counts.drop ?? 0) + (counts.level ?? 0);
  const shown = useMemo(() => byAccount.filter((r) => type === 'all' || (type === 'good' ? GOOD.has(r.cat) : r.cat === type)), [byAccount, type]);
  const rows = useMemo(() => collapse(shown.slice(0, LIMIT)), [shown]);

  const groups: { key: string; label: string; rows: FeedRow[] }[] = [];
  for (const r of rows) {
    const b = bucketOf(r.ts, now);
    const g = groups[groups.length - 1];
    if (g && g.key === b.key) g.rows.push(r); else groups.push({ ...b, rows: [r] });
  }

  const onlineLight = snap.accounts.filter((a) => a.mode === 'light' && a.status === 'online').length;
  const multi = snap.accounts.length > 1;
  const filtered = type !== 'all' || account !== null;

  return (
    <div>
      <header className="border-b border-line-subtle pb-5 pt-3">
        <div className="pa-page">
          <h1 className="pa-h1 text-ink">Atividade</h1>
          <p className="mt-1 text-body text-mute">Últimos 7 dias.</p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <ToggleGroup
              type="single" variant="outline" aria-label="Tipo de acontecimento"
              value={type === 'all' || type === 'good' || type === 'alert' ? type : ''}
              onValueChange={(v) => { if (v) setType(v as TypeFilter); }}
            >
              <ToggleGroupItem value="all"><ChipLabel count={history.data || byAccount.length ? byAccount.length : '—'}>Tudo</ChipLabel></ToggleGroupItem>
              {(goodCount > 0 || type === 'good') && <ToggleGroupItem value="good"><ChipLabel count={goodCount} color="#ffd166">Momentos bons</ChipLabel></ToggleGroupItem>}
              {(counts.alert || type === 'alert') && <ToggleGroupItem value="alert"><ChipLabel count={counts.alert ?? 0} color={CATS.alert.color}>Alertas</ChipLabel></ToggleGroupItem>}
            </ToggleGroup>
            <Select
              className="w-44"
              label="Outro tipo"
              value={type === 'all' || type === 'good' || type === 'alert' ? '' : type}
              onChange={(v) => setType(v ? (v as Cat) : 'all')}
              options={[{ id: '', label: 'Outro tipo…' }, ...CAT_ORDER.filter((c) => c !== 'alert' && (counts[c] || type === c)).map((c) => ({ id: c as string, label: `${CATS[c].label} · ${counts[c] ?? 0}` }))]}
            />
            {multi && (
              <Select
                className="w-44"
                label="Conta"
                value={account ?? ''}
                onChange={(v) => setAccount(v || null)}
                options={[{ id: '', label: 'Todas as contas' }, ...snap.accounts.map((a) => ({ id: a.id, label: a.label }))]}
              />
            )}
          </div>
        </div>
      </header>

      <div className="pa-page @container flex flex-col gap-8 py-8">
        <ReadingStatus label="o histórico" reading={history} />
        {selected.length > 0 && <ReadingStatus label="o resumo de hoje" reading={insights} incomplete={!view} />}
        {selected.length > 0 && (
          <div>
            {view && <Coverage accounts={selected} view={view} />}
            <DaySummary snap={snap} view={view} rows={history.data ? all : null} only={account} now={now} />
          </div>
        )}

        <div className="grid gap-8 @min-[68rem]:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            {rows.length === 0 && (!history.data || history.failed) ? null : rows.length === 0 ? (
              filtered && all.length > 0 ? (
                <Empty>
                  Nada deste tipo{account ? ` em ${labels[account]}` : ''} nos últimos 7 dias.{' '}
                  <ShButton variant="link" className="h-auto p-0" onClick={() => { setType('all'); setAccount(null); }}>Limpar filtros</ShButton>
                </Empty>
              ) : (
                <Empty>
                  {snap.accounts.length === 0
                    ? 'Adicione uma conta em Contas e ligue o Modo Leve. Shinies, drops raros, níveis, vendas, rotinas e resgates de live aparecem aqui.'
                    : onlineLight === 0
                      ? 'Nenhuma conta está no Modo Leve agora. Ligue o Modo Leve em Contas para o PokeAuto ler capturas, drops e níveis.'
                      : 'Tudo quieto por enquanto. O primeiro shiny, drop raro ou troca de hunt aparece aqui assim que acontecer.'}
                </Empty>
              )
            ) : (
              <div className="flex flex-col gap-6">
                {groups.map((g) => (
                  <section key={g.key} aria-label={g.label}>
                    <h2 className="mb-2 text-xs font-medium text-mute">{g.label}</h2>
                    <ol className="divide-y divide-line-subtle overflow-hidden rounded-lg border border-line bg-card">
                      {g.rows.map((r) => (
                        <Row key={r.id} r={r} now={now} showAccount={multi && !account} unread={r.ts > seenAtOpen && (GOOD.has(r.cat) || r.cat === 'message' || r.cat === 'alert')} />
                      ))}
                    </ol>
                  </section>
                ))}
                {shown.length > LIMIT && <p className="text-xs text-mute">Mostrando os {LIMIT} mais recentes de {shown.length}.</p>}
              </div>
            )}
          </div>
          {selected.length > 0 && (view || selected.some((a) => a.farm?.current)) && (
            <aside className="order-first @min-[68rem]:order-none">
              {view && <TodayItems view={view} labels={labels} only={account} />}
              <FarmMoves accounts={selected} />
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
