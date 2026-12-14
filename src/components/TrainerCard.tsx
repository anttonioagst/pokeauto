import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import type { FarmView } from '../../shared/farm';
import type { AccountView } from '../../shared/types';
import { type CaptureView, type DropView, GRADE_TONE, type GradeLabel, type MarketHint, trainerCardOf, walletOf } from '../lib/central';
import { assetUrl, currencyIcon } from '../lib/gameIcons';
import { fmt, fmtCompact } from '../lib/store';
import { AccountAvatar } from './AccountAvatar';
import { GameImg, ItemImage, PokemonSprite, TypeIcons } from './GameIcon';
import { Tip } from './kit';
import { EvidenceInline, ageLabel, evidenceForAsset, nameBook } from './farm-market';
import { accountDot, accountStateLabel } from './shellData';

const POKEDEX_ICON = assetUrl('site/assets/ui/menu-pokedex.png');

/** Vão afundado do card do jogo: moldura para retrato, moeda, pokémon e item. */
export function Slot({ children, className = '', title }: { children: ReactNode; className?: string; title?: string }) {
  return <div title={title} className={`pa-slot rounded-md ${className}`}>{children}</div>;
}

/**
 * Topo do card do treinador, na linguagem do painel do PokeIdle: retrato num vão, nick em negrito,
 * "Nv" com a barra de XP azul do jogo e o estado da conta. `right` recebe ações (abrir, menu).
 */
export function TrainerHeader({ a, right, onOpen }: { a: AccountView; right?: ReactNode; onOpen?: () => void }) {
  const card = trainerCardOf(a);
  const knownXp = Number.isFinite(card.xpPct);
  const pct = knownXp ? Math.max(0, Math.min(100, card.xpPct)) : 0;
  const head = (
    <>
      <Slot className="grid size-14 shrink-0 place-items-center">
        <AccountAvatar account={a} size={44} dot={accountDot(a)} ring="border-[var(--color-slot)]" />
      </Slot>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="pa-nick truncate text-lg leading-tight" title={[a.label, card.title, card.region].filter(Boolean).join(' · ') || undefined}>{a.label}</span>
          <span className="text-xs text-ink-2">{accountStateLabel(a)} · {a.mode === 'light' ? 'Modo Leve' : 'Visual'}</span>
        </span>
        <span className="mt-1.5 flex items-center gap-2">
          <span className="shrink-0 text-xs text-ink-2">Nv <b className="pa-stat text-sm text-ink">{card.level > 0 ? fmt(card.level) : '–'}</b></span>
          {knownXp ? (
            <>
              <span className="pa-slot h-2.5 min-w-10 flex-1 overflow-hidden rounded-full" role="progressbar" aria-label="XP do nível" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <span className="block h-full rounded-full bg-gradient-to-r from-xp-deep to-xp" style={{ width: `${pct}%` }} />
              </span>
              <span className="pa-num shrink-0 text-micro text-ink-2">{pct.toFixed(1).replace('.', ',')}%</span>
            </>
          ) : <span className="flex-1" />}
        </span>
      </span>
    </>
  );
  return (
    <div className="pa-wood flex items-center gap-3 rounded-t-lg px-4 pb-3 pt-4">
      {onOpen
        ? <button type="button" onClick={onOpen} className="-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-md p-1 text-left transition-colors hover:bg-white/5">{head}</button>
        : <div className="flex min-w-0 flex-1 items-center gap-3">{head}</div>}
      {right}
    </div>
  );
}

const COIN_ICON: Record<string, string | null> = {
  gold: currencyIcon('gold'), diamonds: currencyIcon('diamond'), gems: currencyIcon('gem'),
};

/** Moedas do treinador em vãos, como no jogo: ouro, diamantes, gemas e o que mais o jogo mostrar. */
export function WalletSlots({ a, cols = 'grid-cols-2 @min-[22rem]:grid-cols-4' }: { a: AccountView; cols?: string }) {
  const w = walletOf(a);
  const card = trainerCardOf(a);
  if (!w) return null;
  const cells: { key: string; label: string; amount: number; icon: string | null }[] = [
    { key: 'gold', label: 'Ouro', amount: w.gold, icon: COIN_ICON.gold },
    ...(w.diamonds != null ? [{ key: 'diamonds', label: 'Diamantes', amount: w.diamonds, icon: COIN_ICON.diamonds }] : []),
    ...(w.gems != null ? [{ key: 'gems', label: 'Gemas', amount: w.gems, icon: COIN_ICON.gems }] : []),
    ...(w.extra ?? []).map((e) => ({ key: e.key, label: e.label, amount: e.amount, icon: e.icon ? assetUrl(e.icon) : null })),
  ];
  return (
    <ul aria-label="Moedas e recursos" className={`grid gap-1.5 ${cols}`}>
      {cells.map((c) => (
        <li key={c.key} className={c.key === 'gold' ? 'col-span-2' : undefined}>
          <Slot className="flex h-9 min-w-0 items-center gap-1.5 px-2" title={`${c.label}: ${fmt(c.amount)}`}>
            {c.icon ? <GameImg src={c.icon} size={18} /> : <span className="grid size-[18px] place-items-center rounded-full bg-strong text-micro font-bold text-ink-2" aria-hidden>{c.label.charAt(0)}</span>}
            <span className="sr-only">{c.label}</span>
            <b className={`pa-stat min-w-0 truncate text-sm ${c.key === 'gold' ? 'text-gold' : 'text-ink'}`}>{fmtCompact(c.amount)}</b>
          </Slot>
        </li>
      ))}
      {card.pokedex && (
        <li>
          <Slot className="flex h-9 min-w-0 items-center gap-1.5 px-2" title={`Pokédex: ${card.pokedex.caught} de ${card.pokedex.total}`}>
            <GameImg src={POKEDEX_ICON} size={18} />
            <span className="sr-only">Pokédex</span>
            <b className="pa-stat text-sm text-ink">{card.pokedex.caught}</b><span className="text-micro text-mute">/{card.pokedex.total}</span>
          </Slot>
        </li>
      )}
      {a.pvp?.points != null && (
        <li>
          <Slot className="flex h-9 min-w-0 items-center gap-1.5 px-2" title={`PvP ranqueado: ${fmt(a.pvp.points)} pontos${a.pvp.position ? `, posição ${a.pvp.position}` : ''}${a.pvp.wins != null ? ` · ${a.pvp.wins}V ${a.pvp.losses ?? 0}D` : ''}`}>
            <span className="text-micro font-bold text-ink-2">PvP</span>
            <b className="pa-stat min-w-0 truncate text-sm text-ink">{a.pvp.position ? `#${a.pvp.position}` : fmtCompact(a.pvp.points)}</b>
          </Slot>
        </li>
      )}
    </ul>
  );
}

/* ---------- Capturas e drops ---------- */

/** Nota do jogo (do servidor ou pela fórmula oficial, que dá o mesmo número) com a faixa oficial na dica. */
export function GradeChip({ label, grade, band }: { label: GradeLabel; grade: number | null; band?: string }) {
  return (
    <span className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-bold capitalize ${GRADE_TONE[label]}`} title={band ? `Nota do jogo: ${band}` : 'Nota do jogo'}>
      {label}{grade != null && <span className="pa-num font-medium opacity-80">{grade.toFixed(1).replace('.', ',')}</span>}
    </span>
  );
}

const IV_KEYS: [string, string][] = [['hp', 'HP'], ['atk', 'Atq'], ['def', 'Def'], ['spa', 'AtE'], ['spd', 'DfE'], ['spe', 'Vel']];

/** Seis barrinhas de IV (0–31) lado a lado; os números ficam na dica. */
export function IvBars({ ivs }: { ivs?: Record<string, number> }) {
  if (!ivs) return null;
  const vals = IV_KEYS.map(([k, l]) => [l, ivs[k] ?? 0] as const);
  const pct = Math.round((vals.reduce((s, [, v]) => s + v, 0) / (31 * 6)) * 100);
  return (
    <span className="inline-flex items-center gap-1.5" title={vals.map(([l, v]) => `${l} ${v}`).join(' · ')}>
      <span className="flex h-4 items-end gap-px" aria-hidden>
        {vals.map(([l, v]) => <span key={l} className={`w-1 rounded-xs ${v >= 28 ? 'bg-ok' : v >= 18 ? 'bg-ink-2' : 'bg-mute/60'}`} style={{ height: `${Math.max(12, (v / 31) * 100)}%` }} />)}
      </span>
      <span className="pa-num text-micro text-ink-2">IV {pct}%</span>
    </span>
  );
}

const CONF_DOT: Record<string, string> = { alta: 'bg-ok', 'média': 'bg-warn', baixa: 'bg-danger' };

/** Nota de cobertura da Central: semana de vendas ainda incompleta ("aquecendo") ou completa e lenta ("liquidez baixa"). */
export function coverageLabel(m: MarketHint): { label: string; tone: string } | null {
  if (m.warming) return { label: 'aquecendo', tone: 'text-mute' };
  if (m.liquidity === 'baixa') return { label: 'liquidez baixa', tone: 'text-warn' };
  return null;
}

/** De onde veio o valor do tooltip: venda confirmada, só anúncio ou resumo sem evidência. Nunca mistura as três. */
export function originOf(m: MarketHint): string | null {
  const d = m.detail;
  if (!d) return null;
  if (d.sales.n > 0) return `origem: ${d.sales.n} venda(s) confirmada(s)${d.sales.windowDays ? ` em ${d.sales.windowDays} d` : ''}, última ${ageLabel(d.ageMs)}${d.median === 0 ? ' (mediana zero medida)' : ''}`;
  return d.ask?.price != null ? 'origem: só anúncio, sem venda confirmada' : 'origem: sem venda confirmada';
}

/** "Vale 42 mil no market" com moeda e confiança; "Só NPC" quando não compensa. */
export function MarketValue({ m, npc }: { m?: MarketHint; npc?: number }) {
  if (!m) return <span className="text-xs text-mute">sem cotação</span>;
  if (!m.worth) {
    return npc ? <span className="flex items-center gap-1 text-xs text-ink-2"><span className="text-mute">NPC</span><GameImg src={currencyIcon('gold')} size={13} /><span className="pa-num">{fmtCompact(npc)}</span></span>
      : <span className="text-xs text-mute">não vale</span>;
  }
  const v = m.gold ?? m.coins ?? m.gems;
  const coverage = m.liquidityState === 'normal' ? { label: 'liquidez normal', tone: 'text-ok' } : coverageLabel(m);
  const detail = [originOf(m), m.confidence && `confiança ${m.confidence}`, m.liquidity && `vende ${m.liquidity === 'alta' ? 'rápido' : m.liquidity === 'média' ? 'em horas' : 'devagar'}`, m.note].filter(Boolean).join(' · ');
  return (
    <span className="flex items-center justify-end gap-1.5" title={detail || undefined}>
      {coverage && <span className={`text-micro ${coverage.tone}`}>{coverage.label}</span>}
      {m.confidence && <span className={`size-1.5 rounded-full ${CONF_DOT[m.confidence]}`} aria-hidden />}
      {v != null && <GameImg src={currencyIcon(m.gold == null && m.coins == null ? 'gem' : 'gold')} size={15} label={m.gold == null && m.coins == null ? 'Gemas' : 'Coins'} />}
      <b className="pa-stat text-sm text-gold">{v == null ? '—' : fmtCompact(v)}</b>
      {m.gold == null && m.coins != null && <span className="text-micro text-mute">moedas</span>}
      {detail && <span className="sr-only">{detail}</span>}
    </span>
  );
}

/** "agora", "12 min", "3 h"; de outro dia, "ontem 14:20" ou "08/12 14:20". */
const ago = (ts: number, now: number) => {
  const m = Math.max(0, Math.round((now - ts) / 60_000));
  if (m < 1) return 'agora';
  if (m < 60) return `${m} min`;
  const d = new Date(ts);
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date(now).toDateString()) return m < 6 * 60 ? `${Math.floor(m / 60)} h` : hm;
  const y = new Date(now); y.setDate(y.getDate() - 1);
  return d.toDateString() === y.toDateString() ? `ontem ${hm}` : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hm}`;
};

export function CaptureRow({ c, now, account, farm }: { c: CaptureView; now: number; account?: string; farm?: FarmView }) {
  const evidence = evidenceForAsset(farm, c.market?.detail, { kind: 'pokemon', id: c.speciesId });
  return (
    <li className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-x-3 py-2">
      <Slot className="relative grid size-11 place-items-center">
        <PokemonSprite name={c.name} size={40} />
        {c.shiny && <Sparkles size={13} aria-label="shiny" className="absolute -right-1 -top-1 text-gold" />}
      </Slot>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-semibold text-ink">{c.name}</span>
          <TypeIcons id={c.speciesId} name={c.name} size={15} />
          <span className="pa-num shrink-0 text-xs text-ink-2">Nv {c.level}</span>
          <GradeChip label={c.gradeLabel} grade={c.grade} band={c.gradeBand} />
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-3 text-xs text-mute">
          <IvBars ivs={c.ivs} />
          <span className="truncate">{account ? `${account} · ` : ''}{ago(c.ts, now)}</span>
        </div>
      </div>
      <MarketValue m={c.market} />
      {evidence.length > 0 && <div className="col-span-3 pl-14"><EvidenceInline list={evidence} book={nameBook({ recentCaptures: [c] })} /></div>}
    </li>
  );
}

const RARITY_TEXT: Record<string, string> = { comum: 'text-rar-comum', incomum: 'text-rar-incomum', rara: 'text-rar-rara', 'mítica': 'text-rar-mitica', 'lendária': 'text-rar-lendaria' };

export function DropRow({ d, now, account, farm }: { d: DropView; now: number; account?: string; farm?: FarmView }) {
  const evidence = evidenceForAsset(farm, d.market?.detail, { kind: 'item', id: d.itemId });
  return (
    <li className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-x-3 py-2">
      <Slot className="grid size-11 place-items-center"><ItemImage id={d.itemId} name={d.name} size={30} /></Slot>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-semibold text-ink">{d.name}</span>
          <span className="pa-num shrink-0 text-xs text-ink-2">×{fmt(d.qty)}</span>
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-mute">
          {d.rarity && <span className={`font-semibold capitalize ${RARITY_TEXT[d.rarity] ?? 'text-ink-2'}`}>{d.rarity}</span>}
          <span className="truncate">{account ? `${account} · ` : ''}{ago(d.ts, now)}</span>
        </div>
      </div>
      <MarketValue m={d.market} npc={d.npcSell} />
      {evidence.length > 0 && <div className="col-span-3 pl-14"><EvidenceInline list={evidence} book={nameBook({ recentDrops: [d] })} /></div>}
    </li>
  );
}

/** Explica o selo de valor; fica no título das listas. */
export const MarketTip = () => (
  <Tip label="Como o valor é calculado">Preço das vendas reais no market do jogo. O ponto ao lado mostra a confiança: verde alta, amarelo média, vermelho baixa. "NPC" é quanto a loja paga quando não vale anunciar.</Tip>
);
