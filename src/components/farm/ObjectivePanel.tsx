import { Gauge, Lock, Package, Sparkles, Target } from 'lucide-react';
import { useState } from 'react';
import type { AccountView, AutopilotConfig } from '../../../shared/types';
import {
  MODE_NOTE, OBJECTIVE_INFO, STATE_LABEL, asOfLabel, decisionText, farmGate, lockLeftMs, objectiveOf, objectiveOptions, objectivePatch,
  parseShinyTarget, projectionRows, shinyText, shinyTargetPatch, tierText, type RouteRowText, type TierText,
} from '../../lib/farm';
import { boostIcon, currencyIcon } from '../../lib/gameIcons';
import { fmtDur } from '../../lib/store';
import { GameImg } from '../GameIcon';
import { Chip, Details, Dot, EmptyState, Meter, Tip } from '../kit';
import { Button } from '../ui';
import { CurrencyMark, FarmSection, ItemMark, Num, StateNote, type FarmVariant } from './parts';

const OBJECTIVE_ICON = {
  xp: <GameImg src={boostIcon('pokexp')} size={18} />,
  gold: <GameImg src={currencyIcon('gold')} size={18} />,
  shiny: <GameImg src={boostIcon('shiny')} size={18} />,
  drops: <Package size={17} aria-hidden />,
} as const;

/** Seletor dos quatro objetivos e alvo shiny. Só grava `objective` e `shinyTargetId`: modo e permissões ficam como estão. */
function ObjectiveControl({ account }: { account: AccountView }) {
  const gate = farmGate(account);
  const cfg = account.autopilot;
  const objective = objectiveOf(cfg);
  const options = objectiveOptions(gate);
  const set = (patch: Partial<AutopilotConfig>) => void window.pokeauto.autopilot.set(account.id, patch);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);
  const target = cfg.shinyTargetId ?? gate.view?.shiny?.targetId ?? null;

  const apply = () => {
    const r = parseShinyTarget(draft);
    if (!r.ok) { setInvalid(r.reason); return; }
    setInvalid(null);
    set(shinyTargetPatch(r.id));
    setDraft('');
  };

  return (
    <div className="grid gap-3">
      <div role="radiogroup" aria-label={`Objetivo da hunt de ${account.label}`} className="farm-objective">
        {options.map((o) => (
          <button
            key={o.id} type="button" role="radio" aria-checked={o.id === objective} aria-disabled={!o.enabled}
            title={o.reason ?? OBJECTIVE_INFO[o.id].hint}
            onClick={() => { if (o.enabled && o.id !== objective) set(objectivePatch(o.id)); }}
          >
            {OBJECTIVE_ICON[o.id]}{o.label}
            {!o.enabled && <span className="sr-only"> (indisponível: {o.reason})</span>}
          </button>
        ))}
      </div>
      {objective === 'shiny' && (
        <div className="farm-tile grid gap-2" aria-label="Alvo shiny">
          <div className="flex flex-wrap items-center gap-2 text-body">
            <Sparkles size={15} aria-hidden className="text-gold" />
            <span className="text-ink-2">Alvo</span>
            {target != null
              ? <Chip tone="gold">Espécie #{target}</Chip>
              : <span className="text-mute">Sem alvo: vale qualquer espécie</span>}
            {target != null && gate.canShinyTarget && <Button small variant="ghost" onClick={() => set(shinyTargetPatch(null))}>Remover alvo</Button>}
          </div>
          {gate.canShinyTarget ? (
            <form className="flex flex-wrap items-start gap-2" onSubmit={(e) => { e.preventDefault(); apply(); }}>
              <label className="flex min-w-0 flex-col gap-1 text-xs text-mute">
                Número da espécie
                <input
                  inputMode="numeric" value={draft} aria-invalid={invalid !== null} aria-describedby={invalid ? 'farm-target-error' : undefined}
                  onChange={(e) => { setDraft(e.target.value); setInvalid(null); }}
                  onKeyDown={(e) => { if (e.key === 'Escape' && (draft !== '' || invalid)) { e.stopPropagation(); setDraft(''); setInvalid(null); } }} placeholder="ex.: 9101" className="h-8 w-36"
                />
              </label>
              <span className="mt-5"><Button small type="submit" disabled={draft.trim() === ''}>Definir alvo</Button></span>
              {invalid && <p id="farm-target-error" role="alert" className="basis-full text-xs text-danger">{invalid}</p>}
            </form>
          ) : (
            <p className="text-xs text-mute">O alvo fica disponível quando o app trouxer a leitura nova do farm.</p>
          )}
        </div>
      )}
    </div>
  );
}

function RouteTile({ row, lead, label }: { row: RouteRowText; lead: boolean; label: string }) {
  return (
    <div className="farm-tile grid content-start gap-2" data-lead={lead}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs font-semibold text-mute">{lead ? '1ª rota' : '2ª rota'}</span>
        <span className="pa-mono min-w-0 [overflow-wrap:anywhere] text-body text-ink">{row.name}</span>
        {row.outland && <Chip tone="warn">Outland</Chip>}
      </div>
      <Num label={label} r={row.primary} tone={lead ? 'accent' : undefined} />
      <div className="flex flex-wrap items-center gap-1.5">
        {row.risk && <Chip tone={row.risk.tone}>Risco {row.risk.label}</Chip>}
        <Chip tone={row.basis.estimated ? 'warn' : 'neutral'}>{row.basis.label}</Chip>
        {row.blocked && <Chip tone="danger">{row.blocked}</Chip>}
      </div>
    </div>
  );
}

function TierLine({ tier }: { tier: TierText }) {
  return (
    <div className="farm-tile grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-mute">Degrau da Outland</span>
        <Chip tone={tier.pending ? 'warn' : tier.currentValue === null ? 'neutral' : 'ok'}>{tier.current}</Chip>
        {tier.pending && <Chip tone="warn" title="O pedido foi enviado, mas o servidor ainda não confirmou.">Pedido sem confirmação</Chip>}
        <Chip>{tier.allowedMax}</Chip>
        <Chip tone="info">{tier.multiplier}</Chip>
        <span className="text-xs text-mute">{tier.next}</span>
      </div>
      {tier.currentValue !== null && tier.allowedMaxValue ? <Meter size="sm" tone="xp" label="Degrau atual até o máximo liberado" value={tier.currentValue} max={tier.allowedMaxValue} /> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-mute">
        <span>Origem: {tier.source}</span>
        {tier.note && <span className="text-warn">{tier.note}</span>}
      </div>
    </div>
  );
}

/** Rota pelo objetivo: seletor, 1ª e 2ª rota, motivo, risco, Outland, shiny e drops. Lê só o `FarmView`. */
export function FarmObjectivePanel({ account, variant, now }: { account: AccountView; variant: FarmVariant; now: number }) {
  const gate = farmGate(account);
  const view = gate.view;
  const decision = decisionText(view?.decision);
  const shiny = shinyText(view?.shiny);
  const drops = projectionRows(view?.projections);
  const objective = objectiveOf(account.autopilot);
  const lock = lockLeftMs(account.engine.lockUntil, now);
  const tierSrc = view?.tier ?? view?.decision?.winner?.tier ?? null;
  const tier = tierText(tierSrc);
  const showOutland = !!tier && (objective === 'drops' || !!decision?.winner?.outland || !!decision?.alternative?.outland);
  const mode = account.autopilot.mode;

  return (
    <FarmSection
      variant={variant} title="Rota pelo objetivo" icon={<Target />}
      side={<Chip tone={gate.legacy ? 'warn' : gate.state === 'ready' ? 'ok' : 'neutral'}>{STATE_LABEL[gate.state]}</Chip>}
    >
      <ObjectiveControl key={account.id} account={account} />

      <div className="flex flex-wrap items-center gap-2 text-xs text-mute">
        <Chip tone="neutral">{MODE_NOTE[mode].split(':')[0]}</Chip>
        <span>{decision?.precedence ?? MODE_NOTE[mode]}</span>
        {lock > 0 && <Chip tone="ok" icon={<Lock size={12} />}>Trava · {fmtDur(lock)}</Chip>}
      </div>

      {gate.legacy && <StateNote tone="warn">Leitura legada: a rota é escolhida com o ranking de XP/h e ouro. O objetivo Drops e o alvo shiny aguardam a leitura nova.</StateNote>}
      {gate.state === 'stale' && <StateNote>Último retrato às {asOfLabel(view?.asOf)}. A leitura atual está indisponível.</StateNote>}
      {gate.state === 'unavailable' && <EmptyState compact icon={<Gauge size={18} />} title="Sem leitura agora">A conta precisa estar online no Modo Leve para o ranking aparecer.</EmptyState>}
      {gate.state === 'loading' && !decision && <StateNote tone="info">Medindo: a primeira rota aparece quando houver amostra.</StateNote>}

      {decision && (
        <>
          {decision.conflict && <StateNote tone="warn">O objetivo {OBJECTIVE_INFO[decision.requested].label} não vale neste modo. Ajuste o modo na faixa acima; nenhuma permissão foi mudada.</StateNote>}
          {decision.overridden && !decision.conflict && (
            <StateNote tone="info">Você pediu {OBJECTIVE_INFO[decision.requested].label}; vale {OBJECTIVE_INFO[decision.effective].label}. {decision.precedence}.</StateNote>
          )}
          <div className="grid gap-3 @min-[34rem]:grid-cols-2">
            {decision.winner ? <RouteTile row={decision.winner} lead label={decision.metricLabel} /> : <EmptyState compact title="Nenhuma rota elegível">{decision.blockers[0]?.text ?? 'Todas as candidatas estão bloqueadas.'}</EmptyState>}
            {decision.alternative && <RouteTile row={decision.alternative} lead={false} label={decision.metricLabel} />}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
            <Dot tone={decision.estimated ? 'warn' : 'ok'} />
            <span>{decision.evidenceLabel}</span>
            {decision.reason && <Tip label="Por que esta rota">{decision.reason}</Tip>}
            {decision.reason && <span className="min-w-0 text-mute [overflow-wrap:anywhere]">{decision.reason}</span>}
          </div>
          {decision.blockers.length > 0 && (
            <Details summary={`Bloqueios (${decision.blockers.length})`}>
              <ul className="flex flex-col gap-1 text-xs text-ink-2">
                {decision.blockers.map((b, i) => <li key={`${b.slug ?? 'x'}-${i}`}><span className="pa-mono text-mute">{b.slug ?? '—'}</span> {b.text}</li>)}
              </ul>
            </Details>
          )}
        </>
      )}

      {showOutland && tier && <TierLine tier={tier} />}
      {!tier && !gate.legacy && gate.state !== 'unavailable' && (objective === 'drops' || !!decision?.winner?.outland || !!decision?.alternative?.outland) && (
        <div className="farm-tile flex flex-wrap items-center gap-2" aria-label="Degrau da Outland indisponível">
          <span className="text-xs font-semibold text-mute">Degrau da Outland</span>
          <span className="text-body text-ink-2">—</span>
          <Chip tone="neutral">Indisponível</Chip>
          <span className="text-xs text-mute">O app ainda não leu o degrau aplicado nem o liberado. Nenhum valor é assumido.</span>
        </div>
      )}

      {shiny && (objective === 'shiny' || shiny.targetId !== null) && (
        <Details summary={objective === 'shiny' ? 'Leitura shiny' : `Leitura shiny · alvo #${shiny.targetId}`} defaultOpen={objective === 'shiny'}>
        <div className="farm-tile grid gap-3" aria-label="Leitura shiny">
          <div className="farm-nums">
            <Num label="Encontros elegíveis/h" r={shiny.volume} icon={<GameImg src={boostIcon('shiny')} size={14} />} />
            <Num label="Vistos" r={{ text: shiny.seen.text, unit: '', kind: shiny.seen.missing ? 'missing' : 'value', note: shiny.seen.ambiguous ? 'Contagem parcial' : null, shortSample: false }} />
            <Num label="Tentativas" r={{ text: shiny.attempts.text, unit: '', kind: shiny.attempts.missing ? 'missing' : 'value', note: shiny.attempts.ambiguous ? 'Contagem parcial' : null, shortSample: false }} />
            <Num label="Capturados" r={{ text: shiny.caught.text, unit: '', kind: shiny.caught.missing ? 'missing' : 'value', note: shiny.caught.ambiguous ? 'Contagem parcial' : null, shortSample: false }} />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body text-ink-2">
            <span className="flex items-center gap-1.5"><ItemMark id={shiny.ballItemId} size={20} />Bola · <b className="pa-num text-ink">{shiny.stock}</b></span>
            <span>Auto Catch · {shiny.autoCatch}</span>
            <span>Lure · {shiny.lure}</span>
          </div>
          <div className="farm-nums">
            <Num label="Chance de aparecer" r={shiny.appear} />
            <Num label="Chance de capturar" r={shiny.capture} />
          </div>
          {shiny.gap && <p className="text-xs text-mute">{shiny.gap}</p>}
        </div>
        </Details>
      )}

      {drops.length > 0 && (objective === 'drops' || showOutland || drops.some((d) => d.expected.kind !== 'missing')) && (
        <Details summary={`Drops por hora (${drops.length}) · esperado e observado separados`} defaultOpen={objective === 'drops'}>
        <div className="grid gap-2" aria-label="Drops por item">
          <ul className="grid gap-2">
            {drops.map((d) => (
              <li key={d.itemId} className="farm-tile grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
                <ItemMark id={d.itemId} size={32} />
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1">
                  <span className="text-xs text-mute">Item #{d.itemId}</span>
                  <span className="pa-stat text-lg text-ink" title="Esperado a longo prazo">{d.expected.text}<span className="ml-1 text-xs text-mute">{d.expected.kind === 'missing' ? '' : 'esperado/h'}</span></span>
                  <span className="pa-stat text-lg text-ink-2" title="Observado na sessão">{d.observed.text}<span className="ml-1 text-xs text-mute">{d.observed.kind === 'missing' ? '' : 'na sessão'}</span></span>
                  {d.net.map((n) => (
                    <span key={n.currency} className="inline-flex items-center gap-1 pa-num text-body text-ink-2"><CurrencyMark currency={n.currency} size={13} />{n.reading.text}<span className="text-xs text-mute">líq./h</span></span>
                  ))}
                </div>
                <div className="col-span-2 flex flex-wrap items-center gap-1.5 text-xs text-mute">
                  <Chip>{d.chance}</Chip>
                  {d.expected.note && <span>{d.expected.note}</span>}
                  {d.gap && <span>{d.gap}</span>}
                </div>
              </li>
            ))}
          </ul>
        </div>
        </Details>
      )}
    </FarmSection>
  );
}
