import { Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AccountView } from '../../../shared/types';
import type { Currency } from '../../../shared/farm';
import {
  CURRENCY_LABEL, PAIRED_TEST_NOTE, STATE_LABEL, farmGate, loadBudgetInput, observedBottleneck, parseBudget, reserveText, saveBudgetInput,
  upgradeGroups, type BudgetInput,
} from '../../lib/farm';
import { PokemonSprite } from '../GameIcon';
import { Chip, Details, EmptyState } from '../kit';
import { CurrencyMark, FarmSection, ItemMark, MoneyChips, Num, StateNote, type FarmVariant } from './parts';

const BUDGET_CURRENCIES: readonly Currency[] = ['gold', 'orb', 'diamonds'];
const FIT_TONE = { fits: 'ok', free: 'ok', 'over-budget': 'warn', 'budget-zero': 'warn', 'mixed-currency': 'neutral', 'unknown-cost': 'warn' } as const;

/** Orçamento local por conta e moeda. Só filtra cenários na tela: não muda teto, reserva nem automação. */
function Budget({ accountId, value, onChange, invalid }: { accountId: string; value: BudgetInput; onChange: (v: BudgetInput) => void; invalid: Currency[] }) {
  return (
    <fieldset className="grid gap-2">
      <legend className="text-xs font-semibold text-mute">Orçamento deste cenário · só na tela, não muda os tetos</legend>
      <div className="flex flex-wrap items-end gap-3">
        {BUDGET_CURRENCIES.map((c) => (
          <label key={c} className="flex min-w-0 flex-col gap-1 text-xs text-mute">
            <span className="flex items-center gap-1.5"><CurrencyMark currency={c} size={13} />{CURRENCY_LABEL[c]}</span>
            <input
              inputMode="numeric" value={value[c] ?? ''} placeholder="sem orçamento" aria-invalid={invalid.includes(c)}
              aria-label={`Orçamento em ${CURRENCY_LABEL[c]} de ${accountId}`}
              onChange={(e) => onChange({ ...value, [c]: e.target.value })} className="h-8 w-32"
            />
          </label>
        ))}
      </div>
      {invalid.length > 0 && <p role="alert" className="text-xs text-danger">Use só números inteiros em {invalid.map((c) => CURRENCY_LABEL[c]).join(' e ')}. Esse campo foi ignorado.</p>}
    </fieldset>
  );
}

function Body({ account, variant }: { account: AccountView; variant: FarmVariant }) {
  const gate = farmGate(account);
  const view = gate.view;
  const [input, setInput] = useState<BudgetInput>(() => loadBudgetInput(account.id));
  useEffect(() => { saveBudgetInput(account.id, input); }, [account.id, input]);
  const { budget, invalid } = useMemo(() => parseBudget(input), [input]);
  const groups = useMemo(() => upgradeGroups(view?.upgrades, budget), [view?.upgrades, budget]);
  const reserves = reserveText(view?.reserves);
  const bottleneck = observedBottleneck(view?.upgrades);
  const names = new Map((account.bag?.team ?? []).map((m) => [m.id, m.name] as const));
  const live = !gate.legacy && gate.state !== 'unavailable';

  return (
    <FarmSection
      variant={variant} title="Reservas e upgrades" icon={<Users />}
      side={<Chip tone={gate.legacy ? 'warn' : 'neutral'}>{STATE_LABEL[gate.state]}</Chip>}
    >
      {gate.legacy && <StateNote tone="warn">Leitura legada: reservas e upgrades por gargalo aguardam a leitura nova. A equipe continua na lista acima.</StateNote>}
      {gate.state === 'unavailable' && <EmptyState compact icon={<Users size={18} />} title="Sem leitura da equipe">Fica disponível com a conta online no Modo Leve.</EmptyState>}

      {live && (
        <div className="grid gap-2" aria-label="Reservas e XP Share">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-mute">XP Share · até 4 reservas</span>
            {reserves && <span className="text-xs text-mute">XP do ativo por abate: <b className="pa-num text-ink-2">{reserves.activeXpPerKill.text}</b></span>}
          </div>
          {!reserves ? <p className="text-body text-mute">Sem leitura das reservas.</p> : (
            <>
              <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(10.5rem,1fr))]">
                {Array.from({ length: reserves.slots }, (_, i) => {
                  const r = reserves.rows[i];
                  if (!r) return <li key={`empty-${i}`} className="grid min-h-16 place-items-center rounded-lg border border-dashed border-line-strong text-xs text-mute">Vaga livre</li>;
                  const name = r.pokemonId != null ? names.get(r.pokemonId) : undefined;
                  return (
                    <li key={r.pokemonId ?? `r-${i}`} className="farm-tile flex items-center gap-3">
                      <span className="pa-slot grid size-12 shrink-0 place-items-center rounded-md">{name ? <PokemonSprite name={name} size={42} label={name} /> : <ItemMark id={null} size={32} />}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-body font-semibold text-ink">{name ?? (r.speciesId != null ? `Espécie #${r.speciesId}` : 'Reserva')}</span>
                        <span className="block text-body text-xp [overflow-wrap:anywhere]" title="Estimativa de 5% do XP do ativo; o crédito real não foi confirmado"><span className="pa-num">{r.estimate.text}</span> <span className="text-xs text-mute">XP/abate est.</span></span>
                        <span className="block pa-num text-xs text-mute" title="Medido no total desta visita">{r.measured.kind === 'missing' ? 'Sem medição' : `${r.measured.text} XP medidos`}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {reserves.gap && <p className="text-xs text-mute">{reserves.gap}</p>}
            </>
          )}
        </div>
      )}

      {live && (
        <Details
          className="farm-rule"
          summary={`Upgrades por gargalo (${groups.reduce((n, g) => n + g.items.length, 0)}) · ${bottleneck ? `observado: ${bottleneck}` : 'gargalo não medido'}`}
        >
        <div className="grid gap-3">
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-mute">Upgrades por gargalo</span>
              {bottleneck ? <Chip tone="info">Gargalo observado · {bottleneck}</Chip> : <Chip tone="neutral">Gargalo não medido</Chip>}
            </div>
            {!bottleneck && <p className="text-xs text-mute">{PAIRED_TEST_NOTE}</p>}
            <Budget accountId={account.label} value={input} onChange={setInput} invalid={invalid} />
          </div>
          {groups.length === 0 ? (
            <p className="text-body text-mute">Nenhum upgrade calculado para esta leitura.</p>
          ) : groups.map((g) => (
            <section key={g.source} className="grid gap-2" aria-label={g.label}>
              <h3 className="text-md font-bold text-ink">{g.label}</h3>
              <ul className="grid gap-2">
                {g.items.map((u) => (
                  <li key={u.id} className={`farm-tile grid gap-2 ${u.fit === 'fits' || u.fit === 'free' ? '' : 'opacity-80'}`} data-lead={u.fit === 'fits' || u.fit === 'free'}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Chip tone="info">{u.bottleneck}</Chip>
                      <Chip tone={FIT_TONE[u.fit]} title={u.fitCurrencies.length ? `Moeda: ${u.fitCurrencies.map((c) => CURRENCY_LABEL[c]).join(', ')}` : undefined}>{u.fitLabel}</Chip>
                      {u.manual && <Chip tone="warn" title="Entradas informadas à mão, não medidas">Entrada manual</Chip>}
                      {u.prerequisites && <span className="text-xs text-mute">{u.prerequisites}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                      <span className="flex items-center gap-2 text-body text-ink-2">
                        <span className="text-xs text-mute">Requisito</span>
                        {u.requires.length === 0 ? <span className="text-mute">nenhum</span> : u.requires.map((r, i) => (
                          <span key={i} className="inline-flex items-center gap-1" title={r.note ?? undefined}><ItemMark id={r.itemId} size={22} /><span className="pa-num">×{r.qty}</span></span>
                        ))}
                      </span>
                      <span className="flex items-center gap-2 text-body"><span className="text-xs text-mute">Custo</span><MoneyChips money={u.cost} empty="sem custo" /></span>
                      {u.duration && <span className="text-body text-ink-2"><span className="text-xs text-mute">Duração </span>{u.duration}</span>}
                    </div>
                    <div className="farm-nums">
                      <Num label={u.affects === 'Sem indicador' ? 'Benefício' : `Benefício em ${u.affects}`} r={u.gain} tone="ok" />
                      <Num label="Retorno do custo" r={u.payback} />
                    </div>
                    {u.gap && <p className="text-xs text-mute">{u.gap}</p>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        </Details>
      )}
    </FarmSection>
  );
}

/** Reservas de XP Share, gargalo e upgrades por origem (gratuito, casa e Loja) com orçamento local por moeda. */
export function FarmTeamPanel({ account, variant }: { account: AccountView; variant: FarmVariant }) {
  // Chave por conta: o orçamento digitado numa conta nunca vaza para a seguinte.
  return <Body key={account.id} account={account} variant={variant} />;
}
