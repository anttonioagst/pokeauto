import { useState } from 'react';
import type { BossScenario, Currency, Money } from '../../../shared/farm';
import { CURRENCIES } from '../../../shared/farm';
import { currencyIcon } from '../../lib/gameIcons';
import { Chip } from '../kit';
import { GameImg } from '../GameIcon';
import {
  CURRENCY_ICON, CURRENCY_NAME, type NameBook, amount, bossView, durLabel, fitText, hasMoney,
} from './model';

const MoneyLine = ({ m, empty = '—' }: { m: Money | null | undefined; empty?: string }) => {
  const cur = CURRENCIES.filter((c) => m?.[c] !== undefined);
  if (!m || !cur.length) return <span className="text-mute">{empty}</span>;
  return (
    <span className="inline-flex flex-wrap gap-x-3 gap-y-0.5">
      {cur.map((c) => (
        <span key={c} className="inline-flex items-center gap-1">
          <GameImg src={currencyIcon(CURRENCY_ICON[c])} size={13} label={CURRENCY_NAME[c]} />
          <span className="pa-num">{amount(m[c])}</span>
        </span>
      ))}
    </span>
  );
};

/**
 * Cenários informativos do Bronze Boss Token. "Vender tokens" e "Usar em boss" só comparam números já calculados pelo main.
 * Nenhum botão aqui chama a ponte: quantidade e orçamento são estado local da tela.
 */
export function BossScenarioCard({ s, book }: { s: BossScenario; book: NameBook }) {
  const [qty, setQty] = useState<number | null>(null);
  const [budget, setBudget] = useState<Money>({});
  const v = bossView(s, { qty, budget });
  const setBudgetFor = (c: Currency, raw: string) => {
    const n = raw.trim() === '' ? undefined : Number(raw);
    setBudget((b) => {
      const next = { ...b };
      if (n === undefined || !Number.isFinite(n) || n < 0) delete next[c]; else next[c] = Math.floor(n);
      return next;
    });
  };
  return (
    <section className="fm-group" aria-label="Cenário do Bronze Boss Token" data-scenario="boss">
      <header className="fm-group-head">
        <h3 className="text-body font-bold text-ink">{book.item(70000)}{s.bossLevel != null && <span className="ml-2 text-ink-2">boss nível {s.bossLevel}</span>}</h3>
        <Chip tone="info" title="Comparação para decidir. Não vende, não usa token e não entra em boss.">Cenário informativo · não executa nada</Chip>
      </header>

      {v.stock === 'none' && <p className="fm-note">Sem tokens em estoque: os cenários abaixo valem só para os lotes declarados.</p>}
      {v.stock === 'unknown' && <p className="fm-note">Estoque de tokens não informado pelo jogo nesta leitura.</p>}
      {s.rotation === 'unknown' && <p className="fm-note">Rotação do boss não confirmada: sem prêmio por edição. {s.editionKey ? '' : 'Observações sem vínculo com a edição.'}</p>}
      {s.gap === 'below-requirement' && <p className="fm-note">Conta abaixo do requisito para este boss.</p>}

      {v.qtyOptions.length > 0 && (
        <fieldset className="fm-qty">
          <legend>Quantidade de tokens (cenário local)</legend>
          {v.qtyOptions.map((q) => (
            <button key={q} type="button" className="fm-chip-btn" aria-pressed={v.qty === q} onClick={() => setQty(q)}>
              {q}
            </button>
          ))}
          <span className="text-micro text-mute">Só lotes já calculados; nada é extrapolado de um lote para outro.</span>
        </fieldset>
      )}

      <div className="fm-compare">
        <article className="fm-card" aria-label="Vender tokens">
          <header className="fm-card-head"><b className="text-body text-ink">Vender tokens</b>{v.qty !== null && <span className="text-micro text-mute">lote de {v.qty}</span>}</header>
          {v.lot ? (
            <dl className="fm-list">
              <div className="fm-row"><dt>Líquido por moeda</dt><dd><MoneyLine m={v.lot.net} /></dd></div>
              <div className="fm-row"><dt>Custo para vender</dt><dd><MoneyLine m={v.lot.cost} empty="sem custo declarado" /></dd></div>
              {v.fit && (() => { const f = fitText(v.fit); return <div className="fm-row"><dt>Orçamento</dt><dd><Chip tone={f.tone === 'neutral' ? 'neutral' : f.tone}>{f.text}</Chip></dd></div>; })()}
              {v.lot.note && <p className="fm-note">{v.lot.note}</p>}
            </dl>
          ) : (
            <p className="fm-note">{v.qty === null ? 'Sem lote pré-calculado.' : `Sem lote de ${v.qty} calculado: o valor de outro lote não é extrapolado.`}</p>
          )}
        </article>

        <article className="fm-card" aria-label="Usar em boss">
          <header className="fm-card-head"><b className="text-body text-ink">Usar em boss</b>{v.qty !== null && <span className="text-micro text-mute">{v.qty} token(s)</span>}</header>
          <dl className="fm-list">
            <div className="fm-row"><dt>Venda sacrificada</dt><dd>{v.forgone ? <MoneyLine m={v.forgone} /> : <span className="text-mute">sem lote para esta quantidade</span>}</dd></div>
            {v.odds === 'known' ? (
              <>
                <div className="fm-row">
                  <dt>Prêmio líquido esperado</dt>
                  <dd><MoneyLine m={Object.fromEntries(CURRENCIES.filter((c) => s.expectedNet[c]?.value != null).map((c) => [c, s.expectedNet[c]!.value])) as Money} empty="não calculável" /></dd>
                </div>
                <div className="fm-row">
                  <dt>Diferencial contra vender</dt>
                  <dd>{v.differentialShown
                    ? <MoneyLine m={Object.fromEntries(CURRENCIES.filter((c) => s.differential[c]?.value != null).map((c) => [c, s.differential[c]!.value])) as Money} empty="não calculável" />
                    : <span className="text-mute">calculado só para {s.quantity ?? '—'} token(s)</span>}</dd>
                </div>
              </>
            ) : (
              <div className="fm-row"><dt>Prêmio esperado</dt><dd><span className="text-mute">sem odds confiáveis: só o observado e o custo de oportunidade</span></dd></div>
            )}
            <div className="fm-row"><dt>Tempo (custo de oportunidade)</dt><dd>{s.opportunityCostMs === null ? <span className="text-mute">não calculável</span> : <span className="pa-num">{durLabel(s.opportunityCostMs)}</span>}</dd></div>
          </dl>
        </article>
      </div>

      <fieldset className="fm-budget">
        <legend>Orçamento do cenário (local, não altera tetos)</legend>
        {CURRENCIES.map((c) => (
          <label key={c} className="fm-field">
            <span>{CURRENCY_NAME[c]}</span>
            <input type="number" inputMode="numeric" min={0} step={1} value={budget[c] ?? ''} placeholder="não informado" onChange={(e) => setBudgetFor(c, e.target.value)} />
          </label>
        ))}
        {!hasMoney(budget) && <span className="text-micro text-mute">Sem orçamento informado, custos aparecem como “sem orçamento declarado”.</span>}
      </fieldset>

      <div className="fm-observed">
        <h4>Observado</h4>
        {v.observed.length === 0 ? (
          <p className="fm-note">Nenhuma observação de boss guardada.</p>
        ) : (
          <ul>
            {v.observed.map((o, i) => (
              <li key={`${o.at}-${i}`}>
                <span className="pa-num">{o.bossLevel != null ? `Nv ${o.bossLevel}` : 'Nv —'}</span>
                <span className="text-mute">{o.editionKey ?? 'edição sem vínculo'}</span>
                <span>{o.tokensObserved === null ? 'tokens —' : `${o.tokensObserved} token(s)`}</span>
                <span className="text-mute">{o.drops.length ? o.drops.map((d) => `${book.item(d.itemId)} ×${d.qty}`).join(', ') : 'sem drops'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
