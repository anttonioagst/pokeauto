import type { ReactNode } from 'react';
import { currencyIcon } from '../../lib/gameIcons';
import { Chip, Details } from '../kit';
import { GameImg } from '../GameIcon';
import {
  CURRENCY_ICON, CURRENCY_NAME, type EvidenceTone, type NameBook, type PriceEvidenceView, type PriceGroup,
  ageLabel, amount, assetName, costLines, evidenceState, filterChips, isAskOnly, lotNet, pctLabel, relaxedLabels, retainedPct,
} from './model';

const TONE: Record<EvidenceTone, 'ok' | 'warn' | 'danger' | 'neutral'> = { ok: 'ok', warn: 'warn', danger: 'danger', neutral: 'neutral' };

function Row({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="fm-row" title={title}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const Money = ({ v, currency }: { v: number | null | undefined; currency: PriceEvidenceView['currency'] }) => (
  <span className="inline-flex items-center gap-1">
    <GameImg src={currencyIcon(CURRENCY_ICON[currency])} size={13} label={CURRENCY_NAME[currency]} />
    <span className="pa-num">{amount(v)}</span>
  </span>
);

/**
 * Uma moeda de um ativo. Mostra separado: o que foi VENDIDO (confirmado) e o que está ANUNCIADO (oferta aberta).
 * Prazo de venda nunca aparece: o DTO não correlaciona anúncio e venda, então só há aviso quando só existe anúncio.
 */
export function EvidenceCard({ p, speciesName }: { p: PriceEvidenceView; speciesName?: (id: number) => string | undefined }) {
  const st = evidenceState(p);
  const chips = filterChips(p.filters, speciesName);
  const relaxed = relaxedLabels(p.filters);
  const retained = retainedPct(p);
  const lot = lotNet(p);
  const askOnly = isAskOnly(p);
  const noSales = p.sales.n === 0;
  return (
    <article className="fm-card" data-currency={p.currency} data-state={st.kind} aria-label={`${CURRENCY_NAME[p.currency]}: ${st.label}`}>
      <header className="fm-card-head">
        <span className="flex items-center gap-1.5 text-body font-semibold text-ink">
          <GameImg src={currencyIcon(CURRENCY_ICON[p.currency])} size={18} />
          {CURRENCY_NAME[p.currency]}
        </span>
        <Chip tone={TONE[st.tone]}>{st.label}</Chip>
      </header>

      <dl className="fm-list">
        <div className="fm-block" aria-label="Vendido">
          <h4>Vendido</h4>
          {noSales ? (
            <p className="fm-note">Nenhuma venda confirmada comparável{p.sales.windowDays ? ` em ${p.sales.windowDays} dias` : ''}.</p>
          ) : (
            <>
              <Row label={p.medianKind === 'simple' ? 'Mediana simples' : p.medianKind === 'weighted' ? 'Mediana ponderada' : 'Mediana'}>
                {p.median === null ? <span className="text-mute">sem preço</span> : <Money v={p.median} currency={p.currency} />}
              </Row>
              <Row label="Faixa (quartis)">
                {p.quartiles.q1 === null && p.quartiles.q3 === null
                  ? <span className="text-mute">—</span>
                  : <span className="pa-num">{amount(p.quartiles.q1)} – {amount(p.quartiles.q3)}</span>}
              </Row>
              <Row label="Última venda">
                <Money v={p.sales.lastPrice} currency={p.currency} />
                <span className="ml-2 text-mute">{p.sales.lastSaleAt === null ? '—' : ageLabel(p.ageMs)}</span>
              </Row>
              <Row label="Comparáveis">
                <span className="pa-num">{p.sales.n}</span>
                <span className="text-mute"> em {p.sales.windowDays ?? '—'} d · cobertura {pctLabel(p.sales.coverage)}</span>
              </Row>
              <Row label="Idade do dado"><span className="pa-num">{ageLabel(p.ageMs)}</span></Row>
              {p.uncertainty.low !== null || p.uncertainty.high !== null ? (
                <Row label={`Incerteza${p.uncertainty.quality ? ` · confiança ${p.uncertainty.quality === 'high' ? 'alta' : p.uncertainty.quality === 'medium' ? 'média' : 'baixa'}` : ''}`}>
                  <span className="pa-num">{amount(p.uncertainty.low)} – {amount(p.uncertainty.high)}</span>
                </Row>
              ) : null}
            </>
          )}
        </div>

        <div className="fm-block" aria-label="Anunciado">
          <h4>Anunciado agora</h4>
          {p.ask?.price != null ? (
            <Row label={`Menor oferta · ${p.ask.n ?? '?'} anúncio(s)`}><Money v={p.ask.price} currency={p.currency} /></Row>
          ) : (
            <p className="fm-note">Sem anúncio aberto lido.</p>
          )}
          {askOnly && (
            <p className="fm-note" role="note">
              Só anúncio, sem venda confirmada: não é preço de venda. {p.gap === 'no-link' ? 'Prazo de venda indisponível: o anúncio não tem vínculo com a venda.' : ''}
            </p>
          )}
        </div>

        <div className="fm-block" aria-label="Custos e líquido">
          <h4>Custos e líquido</h4>
          <Row label="Taxa" title={p.fee?.rule}>
            {p.fee === null ? <span className="text-mute">regra não verificada</span> : <Money v={p.fee.amount} currency={p.currency} />}
          </Row>
          {costLines(p).map((c) => (
            <Row key={c.key} label={c.label}>
              {c.value === null
                ? <span className="text-mute">custo desconhecido</span>
                : <><Money v={c.value} currency={c.currency} />{c.foreign && <span className="ml-2 text-micro text-mute">em {CURRENCY_NAME[c.currency]}, fora do líquido em {CURRENCY_NAME[p.currency]}</span>}</>}
            </Row>
          ))}
          <Row label="Líquido por unidade">
            {p.net.unit === null ? <span className="text-mute">—</span> : <b className="text-gold"><Money v={p.net.unit} currency={p.currency} /></b>}
            {retained !== null && <span className="ml-2 text-mute">retém {pctLabel(retained / 100)} da mediana</span>}
          </Row>
          {lot && lot.qty > 1 && (
            <Row label={`Líquido do lote de ${lot.qty}`}><Money v={lot.net} currency={p.currency} /></Row>
          )}
        </div>
      </dl>

      {(chips.length > 0 || relaxed.length > 0) && (
        <p className="fm-chips" aria-label="Filtros dos comparáveis">
          {chips.map((c) => <Chip key={c}>{c}</Chip>)}
          {relaxed.length > 0 && <Chip tone="warn" title="Tolerância usada para achar comparáveis">relaxado: {relaxed.join(', ')}</Chip>}
        </p>
      )}
      {p.notes.length > 0 && <p className="fm-note">{p.notes.join(' · ')}</p>}
      {p.samples.length > 0 && (
        <Details summary={`Ver ${p.samples.length} venda(s) comparável(is)`}>
          <ul className="fm-samples">
            {p.samples.map((s, i) => (
              <li key={`${s.at}-${i}`}>
                <Money v={s.price} currency={p.currency} />
                <span className="text-mute">×{s.qty}</span>
                <span className="text-mute">{ageLabel(Math.max(0, (p.queriedAt ?? s.at) - s.at))}</span>
              </li>
            ))}
          </ul>
        </Details>
      )}
    </article>
  );
}

/** Um ativo, com uma coluna por moeda. As moedas ficam lado a lado e nunca são somadas. */
export function EvidenceGroup({ group, book }: { group: PriceGroup; book: NameBook }) {
  const name = assetName(group.asset, book);
  return (
    <section className="fm-group" aria-label={name} data-asset={`${group.asset.kind}:${group.asset.id}`}>
      <header className="fm-group-head">
        <h3 className="text-body font-bold text-ink">{name}</h3>
        <span className="text-micro text-mute">{group.asset.kind === 'item' ? 'item' : 'Pokémon'} · {group.byCurrency.length} moeda(s), sem soma</span>
      </header>
      <div className="fm-cards">
        {group.byCurrency.map((p) => <EvidenceCard key={p.currency} p={p} speciesName={book.species} />)}
      </div>
    </section>
  );
}

/** Evidência de uma captura ou drop do feed: uma linha curta por moeda, com os detalhes recolhidos. */
export function EvidenceInline({ list, book, defaultOpen = false }: { list: PriceEvidenceView[]; book: NameBook; defaultOpen?: boolean }) {
  if (!list.length) return null;
  return (
    <Details summary="Evidência de preço" className="fm-inline" defaultOpen={defaultOpen}>
      <div className="fm-cards">
        {list.map((p) => <EvidenceCard key={p.currency} p={p} speciesName={book.species} />)}
      </div>
    </Details>
  );
}
