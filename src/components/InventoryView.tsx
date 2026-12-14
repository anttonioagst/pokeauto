import { currentInsights, useInsightsReading } from '../lib/insights';
import { ReadingStatus } from './AppStates';
import { useMemo, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import type { AccountView, BagView, CaptureView, DropView, MarketWorth, ShinySighting, Snapshot } from '../../shared/types';
import { fmt, fmtCompact } from '../lib/store';
import { currencyIcon } from '../lib/gameIcons';
import { AccountAvatar } from './AccountAvatar';
import { BallImage, GameImg, ItemImage, PokemonSprite } from './GameIcon';
import { CaptureRow, DropRow } from './TrainerCard';
import { useNow } from './AccountFarmCard';
import { Select, toast } from './kit';
import { Input } from './shadcn/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './shadcn/tabs';

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
const hour = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const missing = 'Conecte esta conta no Modo Leve para ver o estoque e a equipe.';

function Team({ team, fieldSince }: Pick<BagView, 'team' | 'fieldSince'>) {
  const [id, setId] = useState('');
  const p =
    team.find((m) => String(m.id) === id) ?? team.find((m) => m.starter) ?? team.find((m) => m.active) ?? team[0];
  if (!p) return null;
  return (
    <section
      aria-label="Abates por Pokémon"
      className="flex min-w-0 flex-col gap-4 @min-[42rem]:sticky @min-[42rem]:top-4 rounded-lg border border-line bg-panel p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Equipe</h2>
        <span className="text-xs text-mute">{team.length}/6</span>
      </div>
      <Select
        label="Pokémon para consultar"
        value={String(p.id)}
        onChange={setId}
        className="w-full"
        options={team.map((m, i) => ({
          id: String(m.id),
          label: `${i + 1}. ${m.shiny ? '★ ' : ''}${m.name}${m.starter ? ' · Inicial' : ''}`,
        }))}
      />
      <div className="flex items-center gap-3">
        <PokemonSprite name={p.looktype ?? p.name} size={64} />
        <div className="min-w-0">
          <h3 className="break-words text-lg font-semibold">
            {p.shiny && '★ '}
            {p.name}
          </h3>
          <p className="text-body text-ink-2">
            Nv. {fmt(p.level)} · {p.active ? 'Em campo' : 'Reserva'}
          </p>
        </div>
      </div>
      {p.hp != null && !!p.maxHp && (
        <div>
          <div className="mb-1 flex justify-between text-xs text-ink-2">
            <span>HP</span>
            <span className="tabular-nums">
              {fmt(Math.max(0, p.hp))} / {fmt(p.maxHp)}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-hover">
            <div
              className={p.hp / p.maxHp < 0.35 ? 'h-full bg-warn' : 'h-full bg-ok'}
              style={{ width: Math.max(0, Math.min(100, (100 * p.hp) / p.maxHp)) + '%' }}
            />
          </div>
        </div>
      )}
      <div className="border-t border-line pt-4">
        <p className="text-body text-ink-2">Abates em campo</p>
        <p className="pa-stat my-1 text-3xl">{p.fieldKills == null ? '—' : fmt(p.fieldKills)}</p>
        <p className="text-xs text-mute">
          {p.fieldKills == null
            ? 'Contagem indisponível'
            : fieldSince
              ? 'Desde ' + new Date(fieldSince).toLocaleDateString('pt-BR') + ' às ' + hour(fieldSince)
              : 'Observados pelo PokeAuto'}
        </p>
      </div>
    </section>
  );
}

function SaleReserve({ account, item }: { account: AccountView; item: { id: number; name: string; qty: number } }) {
  const reserve = account.market.saleReserves?.[item.id];
  const [busy, setBusy] = useState(false);
  const editingDisabled = account.market.enabled && !account.market.dryRun;
  return <details className="mt-1 text-xs text-ink-2">
    <summary className="w-fit cursor-pointer rounded-sm">{reserve === undefined ? 'Reserva de venda' : `Guardar ${fmt(reserve)}`}</summary>
    {editingDisabled ? <p className="mt-2">Passe o Mercado para simulação antes de ajustar a reserva.</p> :
      <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={async event => {
        event.preventDefault();
        const quantity = Number(new FormData(event.currentTarget).get('reserve'));
        if (!Number.isSafeInteger(quantity) || quantity < 0 || busy) return;
        setBusy(true);
        try {
          await window.pokeauto.market.set(account.id, { saleReserves: { [item.id]: quantity } });
          toast({ tone: 'ok', title: 'Reserva salva', detail: `${item.name} · manter ${fmt(quantity)}` });
        } catch {
          toast({ tone: 'danger', title: 'Não foi possível salvar a reserva' });
        } finally {
          setBusy(false);
        }
      }}>
        <Input key={reserve} name="reserve" type="number" min={0} step={1} defaultValue={reserve ?? item.qty} required
          aria-label={`Quantidade de ${item.name} a guardar`} className="w-24" />
        <button type="submit" disabled={busy} className="h-8 rounded-md border border-line px-2 hover:bg-raised">Salvar</button>
        <p className="basis-full text-mute">O Mercado avalia apenas o excedente.</p>
      </form>}
  </details>;
}

function AccountInventory({ account }: { account: AccountView }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('all');
  const [tab, setTab] = useState(account.recentDrops?.length ? 'drops' : 'today');
  const reading = useInsightsReading(tab === 'today');
  const today = currentInsights(reading.data, [account])?.accounts[account.id]?.today;
  const { bag, recentDrops } = account;
  const lookup = normalize(query);
  const matches = (name: string, id: number) =>
    normalize(name).includes(lookup) || String(id) === lookup.replace(/^#/, '');
  const daily = today?.drops.filter((d) => matches(d.name, Number(d.id))) ?? [];
  const drops = recentDrops?.filter((d) => matches(d.name, d.itemId)) ?? [];
  const stock = new Map(bag?.items?.map((i) => [i.id, i.qty]));
  const supplies = new Map(bag?.heals.map((i) => [i.id, i]));
  const inventory = [
    ...(bag?.balls ?? []).map((i) => ({ ...i, group: 'balls', icon: undefined })),
    ...(bag?.items ?? bag?.heals ?? []).map((i) => ({
      ...i,
      group: supplies.has(i.id) ? 'heals' : 'other',
      inUse: supplies.get(i.id)?.inUse,
      icon: 'icon' in i && typeof i.icon === 'string' ? i.icon : undefined,
    })),
  ]
    .filter((i) => i.qty > 0 && matches(i.name, i.id) && (group === 'all' || group === i.group))
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'pt-BR'));
  const empty = <p className="py-8 text-center text-body text-ink-2">Nenhum item com esse filtro.</p>;
  return (
    <div className="grid items-start gap-5 @min-[42rem]:grid-cols-[14rem_minmax(0,1fr)] @min-[60rem]:grid-cols-[17rem_minmax(0,1fr)]">
      {bag?.team.length ? (
        <Team team={bag.team} fieldSince={bag.fieldSince} />
      ) : (
        <p className="text-body text-ink-2">{bag ? 'Equipe indisponível.' : missing}</p>
      )}
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v);
          setQuery('');
          setGroup('all');
        }}
        className="min-w-0 gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Itens da conta">
            <TabsTrigger value="drops">Drops recentes</TabsTrigger>
            <TabsTrigger value="bag">Mochila</TabsTrigger>
            <TabsTrigger value="today">Drops de hoje</TabsTrigger>
          </TabsList>
          <label className="relative min-w-0 flex-1 basis-40 max-w-64">
            <Search size={15} aria-hidden className="absolute left-2.5 top-2 text-mute" />
            <Input
              type="search"
              className="pl-8"
              placeholder="Buscar por nome ou ID"
              aria-label="Buscar item"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        <TabsContent value="drops">
          {!drops.length ? (
            lookup ? (
              empty
            ) : (
              <p className="text-ink-2">
                {recentDrops ? 'Nenhum drop recente nesta conta.' : 'Histórico de drops indisponível.'}
              </p>
            )
          ) : (
            <table className="w-full table-fixed text-left text-body tabular-nums">
              <thead className="text-xs text-mute">
                <tr>
                  <th className="pb-2 font-medium">Item</th>
                  <th className="w-[16%] pb-2 text-right font-medium">Drops</th>
                  <th className="w-[20%] pb-2 text-right font-medium">Na mochila</th>
                  <th className="w-[24%] pb-2 text-right font-medium">Ouro por un.</th>
                </tr>
              </thead>
              <tbody>
                {drops.map((d, i) => {
                  const price = d.market?.gold ?? d.market?.coins;
                  const qty = bag?.items ? (stock.get(d.itemId) ?? 0) : null;
                  return (
                    <tr key={d.itemId + '-' + d.ts + '-' + i} className="border-t border-line-subtle hover:bg-panel">
                      <td className="py-3">
                        <div className="flex items-center gap-3">
                          <ItemImage id={d.itemId} name={d.name} icon={d.icon} size={32} />
                          <div className="min-w-0">
                            <div className="break-words font-semibold">{d.name}</div>
                            <time
                              dateTime={new Date(d.ts).toISOString()}
                              title={new Date(d.ts).toLocaleString('pt-BR')}
                              className="text-xs text-mute"
                            >
                              {new Date(d.ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ·{' '}
                              {hour(d.ts)}
                              {d.rarity && ' · ' + d.rarity}
                            </time>
                          </div>
                        </div>
                      </td>
                      <td className="break-words text-right font-semibold">+{fmt(d.qty)}</td>
                      <td className="break-words text-right text-ink-2">{qty == null ? '—' : fmt(qty)}</td>
                      <td title={d.market?.note} className="break-words text-right text-gold">
                        {price == null ? <span className="text-mute">—</span> : fmt(price)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {!!drops.length && (
            <p className="mt-3 text-xs text-mute">
              Preço estimado por unidade. Até 50 registros, agrupados por item a cada 10 min.
            </p>
          )}
        </TabsContent>
        <TabsContent value="today">
          <ReadingStatus label="os drops de hoje" reading={reading} incomplete={!today} />
          {today &&
            (daily.length ? (
              <>
                <ul className="divide-y divide-line-subtle border-t border-line">
                  {daily.map((d) => {
                    const qty = bag?.items && Number(d.id) > 0 ? (stock.get(Number(d.id)) ?? 0) : null;
                    return (
                      <li key={d.id} className="flex items-center gap-3 py-3 text-body">
                        <ItemImage icon={d.icon} id={d.id} name={d.name} size={32} />
                        <div className="min-w-0 flex-1 break-words font-semibold">{d.name}</div>
                        <div className="text-right tabular-nums">
                          <b>+{fmt(d.qty)}</b>
                          <p className="text-xs text-mute">Na mochila · {qty == null ? '—' : fmt(qty)}</p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-3 text-xs text-mute">
                  Contagem de hoje desde {hour(today.since)}, incluindo recompensas de boss.
                </p>
              </>
            ) : lookup ? (
              empty
            ) : (
              <p className="text-ink-2">Nenhum drop registrado hoje desde {hour(today.since)}.</p>
            ))}
        </TabsContent>
        <TabsContent value="bag">
          {bag && <p className="mb-3 text-xs text-mute">{
            !account.market.enabled || !account.market.autoSellDrops ? 'Venda automática desativada nesta conta.' :
            account.market.dryRun ? 'Venda automática em simulação.' : 'Anúncios automáticos autorizados nesta conta.'
          } Pedras e materiais de evolução ficam protegidos até você definir a reserva.</p>}
          {bag && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-body text-ink-2">
                {inventory.length} {inventory.length === 1 ? 'tipo de item' : 'tipos de item'}
              </span>
              <Select
                label="Categoria"
                value={group}
                onChange={setGroup}
                options={[
                  { id: 'all', label: 'Tudo' },
                  { id: 'balls', label: 'Bolas' },
                  { id: 'heals', label: 'Cura e revives' },
                  { id: 'other', label: 'Outros itens' },
                ]}
              />
            </div>
          )}
          {!bag ? (
            <p className="text-ink-2">Mochila indisponível.</p>
          ) : (
            <>
              {!bag.items && <p className="mb-2 text-xs text-warn">Leitura parcial da mochila.</p>}
              {inventory.length ? (
                <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-x-6">
                  {inventory.map((i) => (
                    <li key={i.group + i.id} className="flex items-center gap-3 border-t border-line-subtle py-3">
                      {i.group === 'balls' ? (
                        <BallImage id={i.id} size={32} />
                      ) : (
                        <ItemImage id={i.id} icon={i.icon} name={i.name} size={32} />
                      )}
                      <div className="min-w-0 flex-1 break-words font-medium">
                        {i.name}
                        <p className="text-xs text-mute">
                          #{i.id}
                          {i.inUse && ' · Em uso'}
                        </p>
                        {i.group === 'other' && <SaleReserve account={account} item={i} />}
                      </div>
                      <b className="pa-stat">{fmt(i.qty)}</b>
                    </li>
                  ))}
                </ul>
              ) : lookup || group !== 'all' ? (
                empty
              ) : (
                <p>Mochila vazia.</p>
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

const DAY = 86_400_000;
const RARE = new Set(['rara', 'raro', 'mítica', 'mítico', 'lendária', 'lendário']);

type Entry =
  | { type: 'drop'; ts: number; account: AccountView; drop: DropView }
  | { type: 'capture'; ts: number; account: AccountView; capture: CaptureView }
  | { type: 'sighting'; ts: number; account: AccountView; sighting: ShinySighting };

const priced = (m?: MarketWorth) => (m?.worth ? (m.goldTotal ?? m.gold ?? m.coins ?? m.gems ?? 0) : 0);
/** O que merece atenção: shiny (visto ou capturado), item raro ou com valor de mercado. */
function highlight(e: Entry): boolean {
  if (e.type === 'sighting') return true;
  if (e.type === 'capture') return e.capture.shiny || priced(e.capture.market) > 0;
  return priced(e.drop.market) > 0 || RARE.has((e.drop.rarity ?? '').toLowerCase());
}
const isShiny = (e: Entry) => e.type === 'sighting' || (e.type === 'capture' && e.capture.shiny);

function dayLabel(ts: number, now: number): string {
  const d = new Date(ts).toDateString();
  if (d === new Date(now).toDateString()) return 'Hoje';
  if (d === new Date(now - DAY).toDateString()) return 'Ontem';
  return new Date(ts).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' });
}
const since = (ts: number, now: number) => {
  const m = Math.max(0, Math.round((now - ts) / 60_000));
  return m < 1 ? 'agora' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};

const FILTERS = [
  { id: 'all', label: 'Tudo' },
  { id: 'worth', label: 'Destaques' },
  { id: 'shiny', label: 'Shinies' },
  { id: 'drop', label: 'Drops' },
  { id: 'capture', label: 'Capturas' },
] as const;
type Filter = (typeof FILTERS)[number]['id'];
const passes = (e: Entry, f: Filter) =>
  f === 'all' ? true : f === 'worth' ? highlight(e) : f === 'shiny' ? isShiny(e) : e.type === f;

function HighlightCard({ e, now }: { e: Entry; now: number }) {
  const shiny = isShiny(e);
  const value = e.type === 'drop' ? priced(e.drop.market) : e.type === 'capture' ? priced(e.capture.market) : 0;
  const gems = e.type !== 'sighting' && (() => { const m = e.type === 'drop' ? e.drop.market : e.capture.market; return m?.gold == null && m?.coins == null && m?.gems != null; })();
  const title = e.type === 'drop' ? `${e.drop.name}${e.drop.qty > 1 ? ` ×${fmt(e.drop.qty)}` : ''}`
    : e.type === 'capture' ? e.capture.name
    : `${fmt(e.sighting.count)} ${e.sighting.count === 1 ? 'shiny avistado' : 'shinies avistados'}`;
  const kind = e.type === 'drop' ? (e.drop.rarity ? e.drop.rarity : 'Drop') : e.type === 'capture' ? (shiny ? 'Shiny capturado' : 'Captura') : 'Avistamento';
  return (
    <li className={`flex min-w-0 items-center gap-3 rounded-lg border bg-panel p-3 ${shiny ? 'border-gold/40' : 'border-line'}`}>
      <span className="pa-slot relative grid size-12 shrink-0 place-items-center rounded-md">
        {e.type === 'drop' ? <ItemImage id={e.drop.itemId} name={e.drop.name} size={32} />
          : e.type === 'capture' ? <PokemonSprite name={e.capture.name} size={44} />
          : <Sparkles size={20} className="text-gold" aria-hidden />}
        {shiny && e.type === 'capture' && <Sparkles size={13} aria-label="shiny" className="absolute -right-1 -top-1 text-gold" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body font-semibold text-ink">{title}</p>
        <p className="truncate text-xs text-mute">
          <span className={`capitalize ${shiny ? 'text-gold' : 'text-ink-2'}`}>{kind}</span> · {e.account.label} · {since(e.ts, now)}
        </p>
      </div>
      {value > 0 && (
        <span className="flex shrink-0 items-center gap-1">
          <GameImg src={currencyIcon(gems ? 'gem' : 'gold')} size={14} label={gems ? 'Gemas' : 'Gold'} />
          <b className="pa-stat text-sm text-gold">{fmtCompact(value)}</b>
        </span>
      )}
    </li>
  );
}

function collect(snap: Snapshot): Entry[] {
  return snap.accounts.flatMap(account => [
    ...(account.recentDrops ?? []).map(drop => ({ type: 'drop' as const, ts: drop.ts, account, drop })),
    ...(account.recentCaptures ?? []).map(capture => ({ type: 'capture' as const, ts: capture.ts, account, capture })),
    ...(account.recentShinySightings ?? []).map(sighting => ({ type: 'sighting' as const, ts: sighting.ts, account, sighting })),
  ]).sort((a, b) => b.ts - a.ts);
}

/** Cartão do Início: o que valeu atenção nas últimas 24 h, com atalho para a tela completa. */
export function DayHighlights({ snap, onMore }: { snap: Snapshot; onMore: () => void }) {
  const now = useNow(60_000);
  const day = useMemo(() => collect(snap), [snap]).filter(e => now - e.ts < DAY);
  const shinies = day.reduce((n, e) => n + (e.type === 'sighting' ? e.sighting.count : isShiny(e) ? 1 : 0), 0);
  const gold = day.reduce((n, e) => n + (e.type === 'drop' ? priced(e.drop.market) : 0), 0);
  const list = day.filter(highlight).slice(0, 3);
  return (
    <section className="min-w-0">
      <header className="mb-3 flex min-h-8 items-center justify-between gap-3">
        <h2 className="text-md font-semibold text-ink">Destaques de 24 h</h2>
        <button type="button" onClick={onMore} className="rounded-sm text-xs text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">Ver tudo</button>
      </header>
      <div className="rounded-lg border border-line bg-panel p-4">
        <dl className="grid grid-cols-3 gap-3">
          {[
            { k: 'Shinies', v: fmt(shinies), tone: shinies ? 'text-gold' : 'text-ink' },
            { k: 'Capturas', v: fmt(day.filter(e => e.type === 'capture').length), tone: 'text-ink' },
            { k: 'Drops com valor', v: gold > 0 ? fmtCompact(gold) : '—', tone: gold > 0 ? 'text-gold' : 'text-ink' },
          ].map(x => (
            <div key={x.k} className="min-w-0">
              <dt className="truncate text-xs text-ink-2">{x.k}</dt>
              <dd className={`pa-stat mt-1 text-xl ${x.tone}`}>{x.v}</dd>
            </div>
          ))}
        </dl>
        {list.length
          ? <ul className="mt-4 flex flex-col gap-2 border-t border-line-subtle pt-4">{list.map((e, i) => <HighlightCard key={`${e.type}-${e.account.id}-${e.ts}-${i}`} e={e} now={now} />)}</ul>
          : <p className="mt-4 border-t border-line-subtle pt-4 text-xs text-mute">Nenhum shiny ou item valioso ainda. O app avisa quando aparecer.</p>}
      </div>
    </section>
  );
}

function AllAccounts({ snap }: { snap: Snapshot }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [showAll, setShowAll] = useState(false);
  const now = useNow(60_000);
  const entries = useMemo(() => collect(snap), [snap]);

  const day = entries.filter(e => now - e.ts < DAY);
  const count = (f: Filter) => (f === 'shiny'
    ? day.reduce((n, e) => n + (e.type === 'sighting' ? e.sighting.count : isShiny(e) ? 1 : 0), 0)
    : day.filter(e => passes(e, f)).length);
  const goldDay = day.reduce((n, e) => n + (e.type === 'drop' ? priced(e.drop.market) : 0), 0);
  const highlights = day.filter(highlight).slice(0, 6);
  const visible = entries.filter(e => passes(e, filter));
  const shown = showAll ? visible : visible.slice(0, 60);
  const groups: { label: string; items: Entry[] }[] = [];
  for (const e of shown) {
    const label = dayLabel(e.ts, now);
    if (groups.at(-1)?.label === label) groups.at(-1)!.items.push(e);
    else groups.push({ label, items: [e] });
  }

  const stats: { id: Filter; label: string; value: string; sub: string; tone?: string }[] = [
    { id: 'shiny', label: 'Shinies', value: fmt(count('shiny')), sub: 'vistos ou capturados', tone: count('shiny') ? 'text-gold' : undefined },
    { id: 'worth', label: 'Destaques', value: fmt(count('worth')), sub: goldDay > 0 ? `≈ ${fmtCompact(goldDay)} em drops` : 'raros ou com valor' },
    { id: 'drop', label: 'Drops', value: fmt(count('drop')), sub: 'registros' },
    { id: 'capture', label: 'Capturas', value: fmt(count('capture')), sub: 'pokémon novos' },
  ];

  return <div className="flex flex-col gap-8">
    <section aria-labelledby="inv-day">
      <h2 id="inv-day" className="mb-3 text-xs font-medium uppercase tracking-wide text-mute">Últimas 24 horas · {snap.accounts.length} {snap.accounts.length === 1 ? 'conta' : 'contas'}</h2>
      <div className="grid grid-cols-2 gap-3 @min-[48rem]:grid-cols-4">
        {stats.map(s => (
          <button key={s.id} type="button" aria-pressed={filter === s.id}
            onClick={() => setFilter(filter === s.id ? 'all' : s.id)}
            className={`rounded-lg border p-4 text-left transition-colors hover:bg-raised focus-visible:outline-2 focus-visible:outline-accent ${filter === s.id ? 'border-accent bg-raised' : 'border-line bg-panel'}`}>
            <span className="text-body text-ink-2">{s.label}</span>
            <span className={`pa-stat mt-1 block text-3xl ${s.tone ?? 'text-ink'}`}>{s.value}</span>
            <span className="mt-1 block truncate text-xs text-mute">{s.sub}</span>
          </button>
        ))}
      </div>
    </section>

    <section aria-labelledby="inv-hl">
      <h2 id="inv-hl" className="pa-h2 mb-3">Destaques</h2>
      {highlights.length
        ? <ul className="grid gap-3 @min-[40rem]:grid-cols-2 @min-[72rem]:grid-cols-3">{highlights.map((e, i) => <HighlightCard key={`${e.type}-${e.account.id}-${e.ts}-${i}`} e={e} now={now} />)}</ul>
        : <p className="rounded-lg border border-dashed border-line px-4 py-5 text-body text-mute">Nenhum shiny ou item valioso nas últimas 24 horas. Quando aparecer, ele entra aqui e o app avisa na hora.</p>}
    </section>

    <section aria-label="Atividade de todas as contas">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="pa-h2">Registro</h2>
        <div role="group" aria-label="Filtrar registro" className="flex flex-wrap gap-1 rounded-lg border border-line bg-panel p-1">
          {FILTERS.map(f => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
              className={`h-7 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${filter === f.id ? 'bg-raised text-ink' : 'text-ink-2 hover:text-ink'}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>
      {groups.length ? <div className="flex flex-col gap-5">
        {groups.map(g => (
          <div key={g.label}>
            <h3 className="mb-1 flex items-baseline gap-2 text-xs font-medium capitalize text-ink-2">{g.label}<span className="pa-num text-mute">{g.items.length}</span></h3>
            <ul className="divide-y divide-line-subtle rounded-lg border border-line bg-panel px-4">
              {g.items.map((e, index) => {
                if (e.type === 'drop') return <DropRow key={`d-${e.account.id}-${e.drop.itemId}-${e.ts}-${index}`} d={e.drop} now={now} account={e.account.label} farm={e.account.farm} />;
                if (e.type === 'capture') return <CaptureRow key={`c-${e.account.id}-${e.capture.pokemonId ?? index}-${e.ts}`} c={e.capture} now={now} account={e.account.label} farm={e.account.farm} />;
                return <li key={`s-${e.account.id}-${e.ts}-${index}`} className="grid grid-cols-[2.75rem_minmax(0,1fr)] items-center gap-x-3 py-2">
                  <span className="pa-slot grid size-11 place-items-center rounded-md"><Sparkles size={18} className="text-gold" aria-hidden /></span>
                  <div>
                    <p className="text-body font-semibold text-gold">{fmt(e.sighting.count)} {e.sighting.count === 1 ? 'shiny avistado' : 'shinies avistados'}</p>
                    <p className="text-xs text-mute">{e.account.label} · {since(e.ts, now)}</p>
                  </div>
                </li>;
              })}
            </ul>
          </div>
        ))}
        {visible.length > shown.length && (
          <button type="button" onClick={() => setShowAll(true)} className="self-center rounded-md border border-line px-4 py-2 text-body text-ink-2 hover:bg-raised hover:text-ink">
            Mostrar mais {fmt(visible.length - shown.length)}
          </button>
        )}
      </div> : <p className="text-body text-mute">Nenhum registro neste filtro.</p>}
    </section>
  </div>;
}

export function InventoryView({ snap }: { snap: Snapshot }) {
  const [selected, setSelected] = useState('');
  const account = snap.accounts.find((a) => a.id === selected);
  return (
    <div className="pa-page @container pb-10 pt-3">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <h1 className="pa-h1 text-balance">Drops e mochila</h1>
          <p className="mt-1 text-body text-ink-2">{account ? 'Equipe, mochila e drops desta conta.' : 'O que caiu, o que foi capturado e o que vale atenção, nas três contas.'}</p>
        </div>
        {snap.accounts.length > 1 && (
          <div role="group" aria-label="Conta" className="flex flex-wrap gap-1 rounded-lg border border-line bg-panel p-1">
            {[{ id: '', label: 'Todas', a: null as AccountView | null }, ...snap.accounts.map(a => ({ id: a.id, label: a.label, a }))].map(o => (
              <button key={o.id || 'all'} type="button" aria-pressed={(account?.id ?? '') === o.id} onClick={() => setSelected(o.id)}
                className={`flex h-8 items-center gap-2 rounded-md px-3 text-body transition-colors focus-visible:outline-2 focus-visible:outline-accent ${(account?.id ?? '') === o.id ? 'bg-raised font-medium text-ink' : 'text-ink-2 hover:text-ink'}`}>
                {o.a && <AccountAvatar account={o.a} size={18} />}
                {o.label}
              </button>
            ))}
          </div>
        )}
      </header>
      {account ? (
        <AccountInventory key={account.id} account={account} />
      ) : snap.accounts.length ? <AllAccounts snap={snap} /> : (
        <p>Adicione uma conta para consultar os itens.</p>
      )}
    </div>
  );
}
