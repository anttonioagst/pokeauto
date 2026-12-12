import { type ReactNode, useEffect, useState } from 'react';
import type { AccountView, EconomySupplyView, Snapshot } from '../../shared/types';
import { boostIcon, currencyIcon } from '../lib/gameIcons';
import { fmt, fmtCompact, fmtDur } from '../lib/store';
import { BallImage, GameImg, ItemImage, PokemonSprite, TypeIcons } from './GameIcon';
import { PaIcon } from './PaIcons';
import { TrainerHeader, WalletSlots } from './TrainerCard';
import { ChevronDown } from 'lucide-react';
import { Card } from '@/components/shadcn/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { Button } from './ui';
import { FarmCardStrip, cardReadings } from './farm/CardStrip';

export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), everyMs); return () => window.clearInterval(t); }, [everyMs]);
  return now;
}

const hhmm = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const OBJECTIVE: Record<string, string> = { capture: 'captura', gold: 'gold', xp: 'XP', idle: 'espera' };

/** Fase do Autopilot em palavras, com o tom: `warn` para o Centro Pokémon (time caiu). */
export function autopilotPhase(a: AccountView): { text: string; tone: 'ok' | 'warn' | 'mute' } {
  const e = a.engine;
  if (e.inCenter) return { text: 'No Centro Pokémon, curando', tone: 'warn' };
  if (e.mode === 'manual') return { text: 'Hunt manual', tone: 'mute' };
  switch (e.phase) {
    case 'benchmarking': return { text: e.targetSlug ? `Medindo ${e.targetSlug}` : 'Medindo hunts', tone: 'ok' };
    case 'locked': return { text: e.lockUntil ? `Travado até ${hhmm(e.lockUntil)}` : 'Travado na melhor hunt', tone: 'ok' };
    case 'outland': return { text: 'Outland', tone: 'ok' };
    case 'route': return { text: `Rota por ${OBJECTIVE[a.progression?.objective ?? 'idle'] ?? 'objetivo'}`, tone: 'ok' };
    default: return { text: 'Parado', tone: 'mute' };
  }
}

function Stat({ label, value, icon, tone, sub }: { label: string; value: string; icon?: ReactNode; tone?: string; sub?: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 pa-label">{icon}{label}</dt>
      {/* número nunca corta: nowrap, e a grade quebra em 2 colunas quando o cartão estreita */}
      <dd className={`pa-stat mt-1 whitespace-nowrap text-xl @min-[26rem]:text-2xl ${tone ?? 'text-ink'}`}>{value}</dd>
      {sub && <dd className="text-micro text-mute">{sub}</dd>}
    </div>
  );
}

const METER_MIN_MS = 10 * 60_000;

/**
 * Gold/h da Economia só sai depois de 10 min de batalha medida (`goldSampleSince` + `goldSampleMinMs`; zera ao reconectar).
 * Até lá mostra a média da hunt atual no ranking, marcada como estimativa, e quanto falta de verdade.
 */
function GoldStat({ a, now }: { a: AccountView; now: number }) {
  const g = a.automation.economy?.goldPerHour;
  const icon = <GameImg src={currencyIcon('gold')} size={13} />;
  if (g != null) return <Stat label="Gold/h" tone="text-gold" icon={icon} value={fmtCompact(g)} />;
  const est = a.engine.huntRanking?.find((h) => h.slug === a.huntSlug)?.goldPerHour;
  const since = a.goldSampleSince ?? a.automation.economy?.goldSampleSince ?? null;
  const span = a.goldSampleMinMs ?? METER_MIN_MS;
  const left = since != null ? Math.max(1, Math.ceil((since + span - now) / 60_000)) : null;
  const status = left == null ? 'medição começa na 1ª batalha' : `medindo, falta${left === 1 ? '' : 'm'} ${left} min`;
  return (
    <div className="min-w-0" title={`A Economia mede o gold em ${Math.round(span / 60_000)} min de batalha; a medição recomeça quando a conta reconecta.${est ? ' O número com ~ é a média desta hunt no ranking.' : ''}`}>
      <dt className="flex items-center gap-1.5 pa-label">{icon}Gold/h</dt>
      <dd className="mt-1 whitespace-nowrap">
        {est
          ? <span className="pa-stat text-xl text-gold/80 @min-[26rem]:text-2xl"><span className="text-base">~</span>{fmtCompact(est)}</span>
          : <span className="pa-stat text-xl text-mute @min-[26rem]:text-2xl">…</span>}
      </dd>
      <dd className="text-micro text-mute">{status}</dd>
    </div>
  );
}

function Supply({ s }: { s: EconomySupplyView }) {
  const ball = /^ball:(\d+)$/.exec(s.key);
  const id = /^item:(\d+)$/.exec(s.key)?.[1];
  const low = s.stock < s.min;
  const left = s.minutesLeft != null ? (s.minutesLeft >= 120 ? `~${Math.round(s.minutesLeft / 60)} h` : `~${Math.round(s.minutesLeft)} min`) : null;
  return (
    <li className="flex min-w-0 items-center gap-1.5" title={`${s.name}: ${fmt(s.stock)}${left ? `, dura ${left}` : ''}${low ? ', abaixo do mínimo' : ''}. Por quê: ${s.pick}`}>
      {ball ? <BallImage id={Number(ball[1])} size={18} /> : <ItemImage id={id} name={s.name} size={18} />}
      <span className={`pa-num text-body ${low ? 'text-warn' : 'text-ink'}`}>{fmtCompact(s.stock)}</span>
      {left && <span className="pa-num text-micro text-mute">{left}</span>}
    </li>
  );
}

export function AccountFarmCard({ snap, a, onOpen }: { snap: Snapshot; a: AccountView; onOpen: () => void }) {
  const now = useNow();
  const live = a.mode === 'light' && a.status === 'online';
  const hunt = a.huntSlug ? a.hunts.find((h) => h.slug === a.huntSlug)?.name ?? a.huntSlug : null;
  const phase = autopilotPhase(a);
  const eco = a.automation.economy;
  const active = a.trainer?.active;
  const supplies = (eco?.supplies ?? []).slice(0, 4);
  const watched = snap.lives.watchedMsByAccount[a.id] ?? 0;
  const farm = cardReadings(a);

  const lowSupply = supplies.some((x) => x.stock < x.min);

  return (
    <Card className="@container min-w-0 gap-0 py-0">
      <TrainerHeader a={a} onOpen={onOpen} />

      {!live ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-line-subtle px-4 py-3 text-body">
          <span className="min-w-0 flex-1 text-mute">
            {!a.active ? 'Desligada' : a.mode === 'visual' ? 'Números só no Modo Leve' : a.status === 'terminal' ? (a.statusDetail ?? 'Sessão encerrada pelo jogo') : 'Conectando ao jogo…'}
          </span>
          {!a.active
            ? <Button small onClick={() => void window.pokeauto.accounts.setActive(a.id, true)}>Ligar</Button>
            : a.mode === 'visual'
              ? <Button small onClick={() => void window.pokeauto.accounts.setMode(a.id, 'light')}>Passar para o Modo Leve</Button>
              : a.status === 'terminal' ? <Button small onClick={() => void window.pokeauto.accounts.reconnect(a.id)}>Reconectar</Button> : null}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line-subtle px-4 py-2.5 text-body">
            <span className="flex min-w-0 items-center gap-1.5 text-ink-2"><PaIcon name="route" size={15} className="shrink-0 text-mute" /><span className="pa-mono truncate text-ink" title={hunt ?? undefined}>{hunt ? `/hunt ${hunt}` : 'sem hunt'}</span></span>
            <span className={`flex items-center gap-1.5 ${phase.tone === 'warn' ? 'text-warn' : phase.tone === 'ok' ? 'text-ink-2' : 'text-mute'}`}>
              <PaIcon name="autopilot" size={15} className="shrink-0" />{phase.text}
            </span>
          </div>

          {/* o principal do cartão: o que a conta rende por hora. O resto fica em "Ver mais". */}
          <dl className="grid grid-cols-2 gap-x-3 gap-y-3 border-t border-line-subtle px-4 py-3">
            {farm ? (
              <>
                <Stat label="XP líq./h" tone="text-xp" icon={<GameImg src={boostIcon('pokexp')} size={13} />} value={farm.netXp.text} sub={farm.netXp.note} />
                <Stat label="Ouro líq./h" tone="text-gold" icon={<GameImg src={currencyIcon('gold')} size={13} />} value={farm.netGold.text} sub={farm.netGold.note} />
              </>
            ) : (
              <>
                <Stat label="XP/h" tone="text-xp" icon={<GameImg src={boostIcon('pokexp')} size={13} />} value={fmtCompact(a.metrics.xpPerHour)} />
                <GoldStat a={a} now={now} />
              </>
            )}
          </dl>
          {eco?.team?.level === 'struggling' && <p role="status" className="border-t border-line-subtle px-4 py-2 text-xs text-warn">{eco.team.text} Poção barata e hunt mais fácil até ele aguentar.</p>}
          {lowSupply && <p role="status" className="border-t border-line-subtle px-4 py-2 text-xs text-warn">Estoque abaixo do mínimo: {supplies.filter((x) => x.stock < x.min).map((x) => x.name).join(', ')}</p>}

          <Collapsible className="group/more border-t border-line-subtle">
            <CollapsibleTrigger className="flex h-9 w-full items-center gap-1.5 px-4 text-xs text-mute transition-colors hover:text-ink">
              <ChevronDown size={13} aria-hidden className="-rotate-90 transition-transform group-data-[state=open]/more:rotate-0" />
              Ver mais
              {a.metrics.wipes > 0 && <span className="ml-auto flex items-center gap-1 text-danger"><PaIcon name="wipe" size={13} />{fmt(a.metrics.wipes)} {a.metrics.wipes === 1 ? 'wipe' : 'wipes'}</span>}
            </CollapsibleTrigger>
            <CollapsibleContent forceMount className="data-[state=closed]:hidden">
              <div className="px-4 pb-3"><WalletSlots a={a} /></div>
              <dl className="grid grid-cols-2 gap-3 border-t border-line-subtle px-4 py-3">
                {farm ? <Stat label="Abates/h" value={farm.kills.text} sub={farm.kills.note} /> : <Stat label="Abates/h" value={fmtCompact(a.metrics.killsPerHour)} />}
              </dl>
              <FarmCardStrip account={a} now={now} />

              <div className="grid gap-x-4 gap-y-2.5 border-t border-line-subtle px-4 py-3 text-body @min-[26rem]:grid-cols-2">
                <div className="flex min-w-0 items-center gap-2">
                  {active ? (
                    <>
                      <span className="pa-slot grid size-12 shrink-0 place-items-center rounded-md"><PokemonSprite name={active.looktype ?? active.name} size={42} /></span>
                      <span className="min-w-0">
                        <span className="flex min-w-0 items-center gap-1.5"><span className="truncate font-semibold text-ink">{active.shiny ? '★ ' : ''}{active.name}</span><TypeIcons name={active.name} size={14} /></span>
                        <span className="text-xs text-mute">em campo · Nv <b className="pa-stat text-ink-2">{fmt(active.level)}</b></span>
                      </span>
                    </>
                  ) : <span className="text-mute">Nenhum pokémon em campo</span>}
                </div>
                <div className="flex items-center gap-3 text-ink-2 @min-[26rem]:justify-end">
                  <span className="flex items-center gap-1.5" title="Vezes que o time caiu nesta sessão">
                    <PaIcon name="wipe" size={15} className={a.metrics.wipes ? 'text-danger' : 'text-mute'} />
                    <span className="pa-num">{fmt(a.metrics.wipes)}</span><span className="text-mute">{a.metrics.wipes === 1 ? 'wipe' : 'wipes'}</span>
                  </span>
                  <span className="flex items-center gap-1.5" title="Tempo online no Modo Leve">
                    <PaIcon name="clock" size={15} className="text-mute" />
                    <span className="pa-num">{a.onlineSince ? fmtDur(now - a.onlineSince).replace(/ \d+s$/, '') : '–'}</span>
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-subtle px-4 py-2.5">
                {supplies.length ? (
                  <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Estoque">{supplies.map((x) => <Supply key={x.key} s={x} />)}</ul>
                ) : <span className="text-xs text-mute">Estoque aparece quando a Economia mede o consumo.</span>}
                {watched > 0 && <span className="ml-auto flex items-center gap-1.5 text-xs text-mute"><PaIcon name="lives" size={14} /><span className="pa-num">{fmtDur(watched).replace(/ \d+s$/, '')}</span> de live</span>}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
    </Card>
  );
}
