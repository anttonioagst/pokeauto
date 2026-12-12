import type { AccountView } from '../../../shared/types';
import { OBJECTIVE_INFO, asOfLabel, farmGate, objectiveOf, readingText, visitText, type ReadingText } from '../../lib/farm';
import { boostIcon, currencyIcon } from '../../lib/gameIcons';
import { GameImg } from '../GameIcon';
import { Chip } from '../kit';
import './farm.css';

/** Os números do cartão vindos da mesma leitura que o ranking usa. Sem leitura nova, o cartão segue com o legado. */
export function cardReadings(a: AccountView): { netXp: ReadingText; netGold: ReadingText; kills: ReadingText } | null {
  const gate = farmGate(a);
  const c = gate.current;
  if (!c || gate.state === 'stale') return null;
  return {
    netXp: readingText(c.netXpPerHour, { compact: true }),
    netGold: readingText(c.netGoldPerHour, { compact: true }),
    kills: readingText(c.killsPerHour, { compact: true }),
  };
}

/** Faixa curta do cartão: meta, visita, tempo ativo, boosts, amostra curta e custo incerto. */
export function FarmCardStrip({ account, now }: { account: AccountView; now: number }) {
  const gate = farmGate(account);
  const objective = objectiveOf(account.autopilot);
  const t = gate.current ? visitText(gate.current, now) : null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line-subtle px-4 py-2.5" aria-label="Medição da visita">
      <Chip tone="accent" icon={<GameImg src={objective === 'gold' ? currencyIcon('gold') : boostIcon(objective === 'shiny' ? 'shiny' : 'pokexp')} size={13} />}>
        Meta {OBJECTIVE_INFO[objective].label}
      </Chip>
      {gate.legacy && <Chip tone="warn" title="O app ainda não trouxe a leitura por visita">Leitura legada</Chip>}
      {gate.state === 'stale' && <Chip title="Leitura atual indisponível">Retrato das {asOfLabel(gate.view?.asOf)}</Chip>}
      {gate.state === 'unavailable' && <Chip>Sem leitura da visita</Chip>}
      {t && (
        <>
          <span className="pa-mono min-w-0 max-w-full [overflow-wrap:anywhere] text-body text-ink-2" title={`Visita ${t.visitId}`}>{t.slug}</span>
          <Chip>{t.active} ativos</Chip>
          {t.shortSample && <Chip tone="warn" title="Poucos minutos medidos">Amostra curta</Chip>}
          {t.costUncertain && <Chip tone="warn" title="Algum custo ainda é desconhecido: o líquido não é definitivo">Custo incerto</Chip>}
          {t.tier && <Chip tone={t.tier.pending ? 'warn' : 'info'}>{t.tier.current}</Chip>}
          {t.boosts.map((b) => <Chip key={b.id} tone={b.expired ? 'neutral' : 'accent'} title={`${b.label}: ${b.left}`}>{b.label} {b.multiplier}</Chip>)}
        </>
      )}
    </div>
  );
}
