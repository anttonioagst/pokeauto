import { currencyIcon } from '../../lib/gameIcons';
import type { Currency, DropProjection, Reading } from '../../../shared/farm';
import { CURRENCIES } from '../../../shared/farm';
import { Chip } from '../kit';
import { GameImg, ItemImage } from '../GameIcon';
import { CURRENCY_ICON, CURRENCY_NAME, type NameBook, amount, pctLabel, projectionBasis } from './model';

const statusLabel = (r: Reading) => (r.status === 'measured' ? 'medido' : r.status === 'estimated' ? 'estimado' : r.status === 'partial' ? 'parcial' : 'indisponível');

function Num({ r, unit }: { r: Reading; unit: string }) {
  return r.value === null
    ? <span className="text-mute" title={r.reason}>indisponível</span>
    : <><b className="pa-num text-ink">{amount(r.value)}</b><span className="text-mute"> {unit}</span></>;
}

/**
 * Unidades por hora de cada item. Esperado (longo prazo, a partir de abates e odds) e observado (esta sessão) ficam
 * em colunas diferentes. A base — abates/h × chance × quantidade — aparece como operandos; o resultado é o do DTO.
 */
export function ProjectionList({ items, book }: { items: readonly DropProjection[]; book: NameBook }) {
  if (!items.length) {
    return <p className="fm-note">Sem projeção de drops: o catálogo ainda não trouxe regras de drop para esta área.</p>;
  }
  return (
    <ul className="fm-projections">
      {items.map((p) => {
        const b = projectionBasis(p);
        const name = book.item(p.itemId);
        const money = CURRENCIES.filter((c) => p.netPerHour[c] != null) as Currency[];
        return (
          <li key={p.itemId} className="fm-proj" data-item={p.itemId}>
            <div className="fm-proj-head">
              <ItemImage id={p.itemId} name={name} size={28} />
              <b className="text-body text-ink">{name}</b>
              {p.expected.status === 'estimated' && <Chip tone="neutral">estimativa</Chip>}
            </div>
            <dl className="fm-list">
              <div className="fm-row"><dt>Esperado (longo prazo)</dt><dd><Num r={p.expected} unit="un/h" /></dd></div>
              <div className="fm-row"><dt>Observado nesta sessão</dt><dd><Num r={p.observed} unit="un/h" />{p.observed.value === 0 && <span className="ml-2 text-micro text-mute">zero observado, não é falta de dado</span>}</dd></div>
              {money.map((c) => (
                <div className="fm-row" key={c}>
                  <dt>Líquido esperado em {CURRENCY_NAME[c]}</dt>
                  <dd>
                    <GameImg src={currencyIcon(CURRENCY_ICON[c])} size={13} />{' '}
                    <b className="pa-num text-gold">{amount(p.netPerHour[c]?.value)}</b><span className="text-mute"> /h · {statusLabel(p.netPerHour[c] as Reading)}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="fm-basis" aria-label="Base do cálculo">
              {b.verifiable ? (
                <>
                  Base: <span className="pa-num">{amount(b.kills)}</span> abates/h × chance <span className="pa-num">{pctLabel(b.chance)}</span>
                  {b.chanceKind === 'adjusted' ? ' (já ajustada)' : ' (base)'} × <span className="pa-num">{amount(b.qty ?? 1)}</span> un
                  {b.applied.length > 0 && <> × {b.applied.join(' × ')}</>}
                  {b.notApplied.length > 0 && <span className="text-mute"> · não aplicado: {b.notApplied.join(', ')}</span>}
                </>
              ) : (
                <span className="text-mute">Sem base verificável: {b.why}. Fica só o observado.</span>
              )}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
