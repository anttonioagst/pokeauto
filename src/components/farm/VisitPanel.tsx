import { CheckCircle2, Clock, Loader2, RotateCcw, Timer, XCircle } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { AccountView } from '../../../shared/types';
import {
  STATE_LABEL, asOfLabel, comparisonText, createResetStore, farmGate, fmtNumber, resetView, visitText, type ResetApi, type ResetStore,
} from '../../lib/farm';
import { boostIcon, currencyIcon } from '../../lib/gameIcons';
import { GameImg } from '../GameIcon';
import { Chip, Details, Dot, EmptyState, Skeleton } from '../kit';
import { Button } from '../ui';
import { FarmSection, ItemMark, MoneyChips, Num, StateNote, type FarmVariant } from './parts';

/** Um estado de reset por conta, compartilhado por todos os painéis: a troca de conta não mistura nem perde o resultado. */
let store: ResetStore | null = null;
export function resetStore(): ResetStore {
  store ??= createResetStore({
    api: () => (window.pokeauto?.autopilot.resetMeasurement as ResetApi | undefined),
    now: () => Date.now(),
  });
  return store;
}

function useReset(accountId: string, visitId: string | null) {
  const s = resetStore();
  const phase = useSyncExternalStore(s.subscribe, () => s.get(accountId), () => s.get(accountId));
  return { view: resetView(phase, visitId), run: (expected: string) => void s.run(accountId, expected) };
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

function ResetControl({ account, visitId, enabled, reason }: { account: AccountView; visitId: string | null; enabled: boolean; reason: string | null }) {
  const { view, run } = useReset(account.id, visitId);
  const pending = view.kind === 'pending';
  const can = enabled && visitId !== null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button
        small disabled={!can} busy={pending}
        title={!enabled ? (reason ?? 'Zerar a medição indisponível') : 'Fecha a leitura atual e abre outra. O histórico, a trava e o saldo ficam como estão.'}
        onClick={() => { if (visitId && !pending) run(visitId); }}
      >
        {pending ? <Loader2 size={13} aria-hidden className="motion-safe:animate-spin" /> : <RotateCcw size={13} aria-hidden />}
        {pending ? 'Zerando…' : 'Zerar medição'}
        <span className="sr-only"> de {account.label}</span>
      </Button>
      <span aria-live="polite" className="min-w-0 text-xs">
        {view.kind === 'done' && <span className="inline-flex items-center gap-1.5 text-ok"><CheckCircle2 size={13} aria-hidden />Medição zerada às {hhmm(view.at)}. Histórico preservado.</span>}
        {view.kind === 'error' && <span role="alert" className="inline-flex items-center gap-1.5 text-danger"><XCircle size={13} aria-hidden />{view.text}</span>}
        {view.kind === 'idle' && !enabled && reason && <span className="text-mute">{reason}</span>}
      </span>
    </div>
  );
}

/** Visita atual: tempo, contexto, três XP, consumo, mortes, wipes, líquido, vendas e drops, com o reset da medição. */
export function FarmVisitPanel({ account, variant, now }: { account: AccountView; variant: FarmVariant; now: number }) {
  const gate = farmGate(account);
  const view = gate.view;
  const current = gate.current;
  const t = current ? visitText(current, now) : null;
  const reason = gate.legacy ? 'Disponível quando o app trouxer a leitura nova do farm.'
    : gate.state === 'stale' ? 'Sem leitura ao vivo: nada para zerar.'
      : gate.state === 'unavailable' ? 'Sem leitura ao vivo: nada para zerar.'
        : !view?.capabilities.reset ? 'Este runtime ainda não zera a medição.' : null;
  const comps = (view?.comparisons ?? []).map(comparisonText);
  const wipes = account.metrics.wipes;

  return (
    <FarmSection
      variant={variant} title="Visita atual" icon={<Timer />}
      side={<Chip tone={gate.legacy ? 'warn' : gate.state === 'ready' ? 'ok' : gate.state === 'unavailable' ? 'neutral' : 'info'}>{STATE_LABEL[gate.state]}</Chip>}
    >
      {gate.legacy && (
        <StateNote tone="warn">Leitura legada: os números abaixo são da sessão inteira, não da visita. Zerar a medição fica desligado.</StateNote>
      )}
      {gate.state === 'stale' && <StateNote>Último retrato às {asOfLabel(view?.asOf)}. A leitura atual está indisponível (Modo Visual ou conta sem conexão).</StateNote>}
      {gate.state === 'unavailable' && <EmptyState compact icon={<Clock size={18} />} title="Sem leitura da visita">A medição por visita só existe com a conta online no Modo Leve.</EmptyState>}
      {gate.state === 'loading' && !t && <div className="grid gap-2" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-16 w-full" /></div>}
      {!gate.legacy && gate.state !== 'unavailable' && gate.state !== 'loading' && !t && (
        <EmptyState compact icon={<Clock size={18} />} title="Nenhuma visita aberta">A medição começa quando o servidor confirma a chegada na hunt.</EmptyState>
      )}

      {t && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="pa-mono min-w-0 [overflow-wrap:anywhere] text-md text-ink">{t.slug}</span>
            <Chip icon={<Clock size={12} />}>{t.active} ativos</Chip>
            {t.downtime && <Chip title="Tempo perdido em recuperação, contado uma vez">{t.downtime} de recuperação</Chip>}
            {t.shortSample && <Chip tone="warn" title="Poucos minutos medidos: o ritmo pode mudar">Amostra curta</Chip>}
            {t.costUncertain && <Chip tone="warn" title="Algum custo de bola, cura ou revive ainda é desconhecido: o líquido não é definitivo">Custo incerto</Chip>}
            {t.tier && <Chip tone={t.tier.pending ? 'warn' : 'info'} title={`Origem: ${t.tier.source}`}>{t.tier.current} · {t.tier.multiplier}</Chip>}
            <span className="text-xs text-mute">há {t.elapsed}</span>
          </div>

          {(t.boosts.length > 0 || t.automation.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Contexto da visita">
              {t.boosts.map((b) => (
                <Chip key={b.id} tone={b.expired ? 'neutral' : 'accent'} title={`${b.label}: ${b.left}`}>{b.label} {b.multiplier} · {b.left}</Chip>
              ))}
              {t.automation.map((x) => (
                <Chip key={x.id} tone={x.on === true ? 'ok' : 'neutral'} icon={<Dot tone={x.on === true ? 'ok' : 'off'} ring={x.on === null} />}>{x.label} · {x.state}</Chip>
              ))}
              <Chip title="Pokémon na equipe desta leitura">Equipe {t.teamSize}</Chip>
            </div>
          )}

          <div className="farm-nums">
            <Num label="XP líquido/h" r={t.netXp} tone="xp" icon={<GameImg src={boostIcon('pokexp')} size={14} />} />
            <Num label="Ouro líquido/h" r={t.netGold} tone="gold" icon={<GameImg src={currencyIcon('gold')} size={14} />} />
            <Num label="Consumo/h" r={t.consumption} />
            <Num label="Abates/h" r={t.kills} />
            <Num label="Mortes/h" r={t.deaths} />
            <Num label="Wipes · sessão" r={{ text: fmtNumber(wipes), unit: '', kind: wipes === 0 ? 'zero' : 'value', note: 'Contador da sessão', shortSample: false }} />
          </div>

          <Details summary="XP por origem, vendas e drops da visita">
          <div className="grid gap-3">
          <div className="farm-tile grid gap-3" aria-label="XP por origem">
            <div className="text-xs font-semibold text-mute">XP por origem · valores separados, não somam</div>
            <div className="farm-nums">
              <Num label="Treinador" r={{ text: t.trainerXp.text, unit: 'XP', kind: t.trainerXp.missing ? 'missing' : 'value', note: t.trainerXp.ambiguous ? 'Contagem parcial' : null, shortSample: false }} tone="xp" />
              <Num label="Pokémon ativo" r={{ text: t.activeXp.text, unit: 'XP', kind: t.activeXp.missing ? 'missing' : 'value', note: t.activeXp.ambiguous ? 'Contagem parcial' : null, shortSample: false }} tone="xp" />
              <Num label={`Reservas${t.reservesXp.count ? ` (${t.reservesXp.count})` : ''}`} r={{ text: t.reservesXp.text, unit: t.reservesXp.text === '—' ? '' : 'XP', kind: t.reservesXp.text === '—' ? 'missing' : t.reservesXp.partial ? 'partial' : 'value', note: t.reservesXp.count === 0 ? 'Sem reserva identificada' : t.reservesXp.partial ? 'Algum membro sem leitura' : null, shortSample: false }} tone="xp" />
            </div>
            <div className="farm-nums">
              <Num label="Ouro bruto/h" r={t.gold} />
              <Num label="XP bruto/h" r={t.xp} />
            </div>
          </div>

          <div className="grid gap-3 @min-[34rem]:grid-cols-2">
            <div className="grid gap-1.5">
              <span className="text-xs font-semibold text-mute">Vendas da visita · por moeda</span>
              <MoneyChips money={t.sales} empty="Nenhuma venda lida" />
            </div>
            <div className="grid gap-1.5">
              <span className="text-xs font-semibold text-mute">Drops da visita</span>
              {t.drops.length === 0 ? <span className="text-body text-mute">Nenhum drop nesta visita</span> : (
                <ul className="flex flex-wrap items-center gap-2">
                  {t.drops.map((d) => (
                    <li key={d.itemId} className="inline-flex items-center gap-1.5" title={`Item #${d.itemId}${d.ambiguous ? ' · contagem inferida' : ''}`}>
                      <ItemMark id={d.itemId} size={24} /><span className="pa-num text-body text-ink">{d.qty}</span>{d.ambiguous && <span className="text-xs text-warn">~</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          </div>
          </Details>
        </>
      )}

      <ResetControl key={account.id} account={account} visitId={current?.visitId ?? null} enabled={gate.canReset} reason={reason} />

      {comps.length > 0 && (
        <div className="farm-rule grid gap-3" aria-label="Comparação entre visitas">
          <Details summary={`Comparar visitas · ${comps.map((c) => `${c.windowMin} min: ${c.headline}`).join(' · ')}`} defaultOpen={comps.some((c) => c.status === 'ready' && false)}>
          <div className="grid gap-3 @min-[34rem]:grid-cols-2">
            {comps.map((c) => (
              <div key={c.windowMin} className="farm-tile grid content-start gap-2" data-lead={c.status === 'ready'}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pa-stat text-lg text-ink">{c.windowMin} min</span>
                  <Chip tone={c.status === 'ready' ? 'ok' : c.status === 'missing' ? 'warn' : 'danger'}>{c.headline}</Chip>
                </div>
                {c.status === 'ready' && (
                  <>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-mute">
                      <span className="pa-mono">{c.a}</span><span aria-hidden>→</span><span className="pa-mono">{c.b}</span>
                    </div>
                    <ul className="grid gap-1">
                      {c.deltas.map((d) => (
                        <li key={d.label} className="flex items-baseline justify-between gap-3 text-body">
                          <span className="text-ink-2">{d.label}</span>
                          <span className={`pa-num ${d.reading.kind === 'missing' ? 'text-mute' : 'text-ink'}`} title={d.reading.note ?? undefined}>{d.reading.text}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {c.status === 'incompatible' && c.divergent.length > 0 && <p className="text-xs text-warn">Divergem: {c.divergent.join(', ')}.</p>}
                {c.status === 'missing' && <p className="text-xs text-mute">Sem troca automática extra só para completar a janela.</p>}
              </div>
            ))}
          </div>
          </Details>
        </div>
      )}
    </FarmSection>
  );
}
