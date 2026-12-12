import { type ReactNode, useMemo, useState } from 'react';
import type { FarmView } from '../../shared/farm';
import type { Snapshot } from '../../shared/types';
import { type CaptureView, type DropView, capturesOf, dropValue, dropsOf, marketValue } from '../lib/central';
import { ballIcon, currencyIcon, GENERIC_ITEM_ICON, assetUrl } from '../lib/gameIcons';
import { fmtCompact } from '../lib/store';
import { useNow } from './AccountFarmCard';
import { GameImg } from './GameIcon';
import { Button } from './ui';
import { CaptureRow, DropRow, MarketTip } from './TrainerCard';

const POKEBALL = assetUrl('site/assets/ui/menu-pokedex.png');
const SHOW = 8;

type Tagged<T> = T & { account: string; earlier: boolean; farm?: FarmView };

/** Junta a lista de cada conta. `null` quando nenhuma conta mandou o campo ainda (o app não tem o dado). */
function gather<T extends { ts: number }>(snap: Snapshot, pick: (a: Snapshot['accounts'][number]) => T[] | undefined): Tagged<T>[] | null {
  let seen = false;
  const out: Tagged<T>[] = [];
  for (const a of snap.accounts) {
    const list = pick(a);
    if (!list) continue;
    seen = true;
    // A lista é guardada entre sessões (últimas 50 por conta): o que veio antes do login atual é "sessão anterior".
    for (const x of list) out.push({ ...x, account: a.label, earlier: !a.onlineSince || x.ts < a.onlineSince, farm: a.farm });
  }
  return seen ? out.sort((x, y) => y.ts - x.ts) : null;
}

function Total({ value, label }: { value: number; label: string }) {
  if (!value) return null;
  return (
    <span className="flex items-center gap-1.5 text-body text-ink-2">
      <GameImg src={currencyIcon('gold')} size={15} />
      <b className="pa-stat text-gold">{fmtCompact(value)}</b>{label}
    </span>
  );
}

function Panel({ title, right, children }: { title: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-panel">
      <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line-subtle px-4 py-2.5">
        <h3 className="flex items-center gap-2 pa-h3 text-ink">{title}</h3>
        {right}
      </header>
      <div className="px-4">{children}</div>
    </section>
  );
}

/** Lista com a divisória "Sessões anteriores" onde a sessão atual termina. */
function Split<T extends { earlier: boolean }>({ items, row }: { items: T[]; row: (x: T) => ReactNode }) {
  const cut = items.findIndex((x) => x.earlier);
  const now = cut === -1 ? items : items.slice(0, cut);
  const before = cut === -1 ? [] : items.slice(cut);
  return (
    <>
      {now.length > 0 && <ul className="divide-y divide-line-subtle">{now.map(row)}</ul>}
      {before.length > 0 && (
        <>
          <p className={`flex items-center gap-2 pb-1 text-xs font-semibold text-ink-2 ${now.length ? 'border-t border-line-subtle pt-3' : 'pt-3'}`}>
            Sessões anteriores{now.length === 0 && <span className="font-normal text-mute">· nada novo desde que a conta entrou</span>}
          </p>
          <ul className="divide-y divide-line-subtle opacity-85">{before.map(row)}</ul>
        </>
      )}
    </>
  );
}

/** Vazio que explica e leva ao que resolve: a lista guarda o histórico, então vazio = nunca capturou/dropou com o app. */
function Empty({ icon, title, children, action }: { icon: string | null; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
      <span className="pa-slot grid size-14 place-items-center rounded-lg"><GameImg src={icon} size={32} /></span>
      <div className="max-w-xs">
        <p className="text-sm font-bold text-ink">{title}</p>
        <p className="mt-1 text-pretty text-body text-mute">{children}</p>
      </div>
      {action}
    </div>
  );
}

export function LootFeed({ snap, multi, onOpenAutopilot }: { snap: Snapshot; multi: boolean; onOpenAutopilot?: () => void }) {
  const now = useNow();
  const [onlyWorth, setOnlyWorth] = useState(false);
  const caps = useMemo(() => gather<CaptureView>(snap, capturesOf), [snap]);
  const drops = useMemo(() => gather<DropView>(snap, dropsOf), [snap]);
  const shownCaps = caps ? (onlyWorth ? caps.filter((c) => c.market?.worth) : caps) : null;
  const capWorth = caps?.reduce((s, c) => s + marketValue(c.market), 0) ?? 0;
  const dropWorth = drops?.reduce((s, d) => s + dropValue(d), 0) ?? 0;
  const worthCount = caps?.filter((c) => c.market?.worth).length ?? 0;

  return (
    <div className="grid gap-4 @min-[52rem]:grid-cols-2">
      <Panel
        title={<><GameImg src={POKEBALL} size={18} />Capturas<MarketTip /></>}
        right={caps && caps.length > 0 && (
          <div className="flex items-center gap-3">
            <Total value={capWorth} label="em Coins no market" />
            <button
              type="button"
              aria-pressed={onlyWorth}
              onClick={() => setOnlyWorth((v) => !v)}
              className={`inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors ${onlyWorth ? 'border-gold/50 bg-gold/10 text-gold' : 'border-line text-ink-2 hover:bg-hover hover:text-ink'}`}
            >Só as que valem · {worthCount}</button>
          </div>
        )}
      >
        {!shownCaps || shownCaps.length === 0 ? (
          onlyWorth && caps?.length
            ? <p className="py-5 text-body text-mute">Nenhuma captura recente vale anunciar.</p>
            : (
              <Empty
                icon={ballIcon(1)}
                title="Nenhuma captura ainda"
                action={onOpenAutopilot && <Button small onClick={onOpenAutopilot}>Ver captura no Autopilot</Button>}
              >
                Cada captura aparece aqui com nota, IVs e quanto vale no market. A lista guarda as últimas 50 de cada conta, mesmo depois de fechar o app.
              </Empty>
            )
        ) : (
          <Split items={shownCaps.slice(0, SHOW)} row={(c) => <CaptureRow key={`${c.account}-${c.ts}-${c.speciesId}`} c={c} now={now} account={multi ? c.account : undefined} farm={c.farm} />} />
        )}
      </Panel>

      <Panel
        title={<><GameImg src={assetUrl(GENERIC_ITEM_ICON)} size={18} />Drops</>}
        right={drops && drops.length > 0 && <Total value={dropWorth} label="em Coins somados" />}
      >
        {!drops || drops.length === 0 ? (
          <Empty icon={assetUrl(GENERIC_ITEM_ICON)} title="Nenhum drop ainda">
            Os itens que caem na hunt aparecem aqui com raridade e valor no market ou na NPC. O mesmo item em 10 min soma numa linha só.
          </Empty>
        ) : (
          <Split items={drops.slice(0, SHOW)} row={(d) => <DropRow key={`${d.account}-${d.ts}-${d.itemId}`} d={d} now={now} account={multi ? d.account : undefined} farm={d.farm} />} />
        )}
      </Panel>
    </div>
  );
}
