import type { ReactNode } from 'react';
import type { AccountView } from '../../../shared/types';
import { homeGroups, type HomeTotal } from '../../lib/farm';
import { boostIcon, currencyIcon } from '../../lib/gameIcons';
import { Package } from 'lucide-react';
import { AccountAvatar } from '../AccountAvatar';
import { GameImg } from '../GameIcon';
import { Chip } from '../kit';
import { CurrencyMark, ItemMark } from './parts';
import './farm.css';

const ICON: Record<string, ReactNode> = {
  xp: <GameImg src={boostIcon('pokexp')} size={18} />,
  gold: <GameImg src={currencyIcon('gold')} size={18} />,
  shiny: <GameImg src={boostIcon('shiny')} size={18} />,
  drops: <Package size={17} aria-hidden />,
};

function Total({ t, item }: { t: HomeTotal; item?: number }) {
  const partial = t.counted < t.of;
  return (
    <div className="min-w-0">
      <div className="farm-num-label">{item != null && <ItemMark id={item} size={18} />}<span className="truncate">{t.label}</span></div>
      <div className={`farm-num-value ${t.total.kind === 'missing' ? 'text-mute' : 'text-ink'}`}>
        {t.total.text}{t.total.kind !== 'missing' && <span className="farm-num-unit">{t.unit}</span>}
      </div>
      <div className="farm-num-note">
        {t.counted} de {t.of} {t.of === 1 ? 'conta' : 'contas'} medida{t.counted === 1 ? '' : 's'}
        {t.estimated ? ' · inclui estimativa' : ''}{partial ? ' · cobertura parcial' : ''}
      </div>
    </div>
  );
}

/**
 * Contas agrupadas pela meta pedida, com o total de cada unidade e a cobertura. Cada unidade soma só com ela mesma,
 * moedas ficam em linhas separadas e o mesmo item de drop entra uma vez por conta.
 */
export function FarmGoalGroups({ accounts, children }: { accounts: readonly AccountView[]; children: (group: AccountView[]) => ReactNode }) {
  const groups = homeGroups(accounts);
  const byId = new Map(accounts.map((a) => [a.id, a] as const));
  return (
    <div className="grid gap-8">
      {groups.map((g) => {
        const members = g.accountIds.map((id) => byId.get(id)).filter((a): a is AccountView => !!a);
        return (
          <section key={g.objective} aria-label={`Meta ${g.label}`} className="grid gap-4">
            <header className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-panel px-4 py-3">
              <span className="inline-flex items-center gap-2 text-md font-bold text-ink">{ICON[g.objective]}Meta · {g.label}</span>
              <span className="flex items-center -space-x-1.5" aria-label={`${members.length} ${members.length === 1 ? 'conta' : 'contas'}`}>
                {members.map((m) => <AccountAvatar key={m.id} account={m} size={22} />)}
              </span>
              {g.legacy
                ? <Chip tone="warn" title="O app ainda não trouxe a leitura nova do farm">Leitura legada</Chip>
                : (
                  <div className="ml-auto flex min-w-0 flex-wrap items-start gap-x-8 gap-y-3">
                    {g.totals.map((t) => <Total key={t.key} t={t} item={t.key.startsWith('item-') ? Number(t.key.slice(5)) : undefined} />)}
                    {g.currencies.map((c) => (
                      <div key={c.currency} className="min-w-0">
                        <div className="farm-num-label"><CurrencyMark currency={c.currency} size={13} />Vendas · {c.label}</div>
                        {c.totals.map((t) => (
                          <div key={t.key}>
                            <div className="farm-num-value text-ink">{t.total.text}</div>
                            <div className="farm-num-note">{t.counted} de {t.of} {t.of === 1 ? 'conta' : 'contas'}</div>
                          </div>
                        ))}
                      </div>
                    ))}
                    {g.totals.length === 0 && g.currencies.length === 0 && <span className="text-body text-mute">Sem leitura nesta meta</span>}
                  </div>
                )}
            </header>
            {children(members)}
          </section>
        );
      })}
    </div>
  );
}
