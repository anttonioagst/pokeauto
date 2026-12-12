import type { AccountView, Snapshot } from '../../shared/types';
import { fmt, fmtDur } from '../lib/store';
import { Button, Empty, StatusBadge } from './ui';

/** Horas: só o que o snapshot realmente tem. Sessão = desde o início das métricas da conta conectada; lives = tempo assistido no farming. */
export function GameHoursTab({ snap }: { snap: Snapshot }) {
  if (!snap.accounts.length) return <div className="p-4"><Empty>Nenhuma conta ainda.</Empty></div>;
  const connected = (a: AccountView) => a.mode === 'light' && a.status === 'online';
  const now = Date.now();
  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-4">
      <div className="mx-auto max-w-5xl">
      <div className="overflow-x-auto rounded-lg border border-line-subtle bg-panel">
        <table className="w-full text-body">
          <caption className="sr-only">Tempo por conta</caption>
          <thead>
            <tr className="border-b border-line-subtle text-left text-xs text-mute">
              <th scope="col" className="px-4 py-2.5 font-medium">Conta</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Estado</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">Sessão atual</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">XP/h</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">Lives assistidas</th>
            </tr>
          </thead>
          <tbody>
            {snap.accounts.map((a) => (
              <tr key={a.id} className="border-b border-line-subtle last:border-b-0">
                <th scope="row" className="max-w-[16rem] truncate px-4 py-3 text-left font-medium text-ink" title={a.label}>{a.label}</th>
                <td className="px-4 py-3"><StatusBadge status={a.status} /></td>
                <td className="pa-num px-4 py-3 text-right text-ink">{connected(a) ? fmtDur(now - a.metrics.startedAt) : <span className="text-mute" title="A sessão é medida só com a conta conectada em Modo Leve">—</span>}</td>
                <td className="pa-num px-4 py-3 text-right text-ink">{connected(a) ? fmt(a.metrics.xpPerHour) : <span className="text-mute">—</span>}</td>
                <td className="pa-num px-4 py-3 text-right text-ink">{fmtDur(snap.lives.watchedMsByAccount[a.id] ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-mute">O jogo não informa o tempo total jogado; o PokeAuto mostra apenas a sessão em curso e o tempo de lives assistidas por ele.</p>
      </div>
    </div>
  );
}

const EXTENSIONS = [
  { id: 'huntBar', label: 'Barra de hunt', description: 'Troca de hunt por comando, sem abrir o menu do jogo.' },
  { id: 'rotomSniper', label: 'Rotom Sniper', description: 'Compra itens abaixo do preço máximo, com teto diário.' },
] as const;

/** Extensões ligadas nas contas deste jogo; sem nenhuma, estado vazio com atalho para a página Extensões. */
export function GameExtensionsTab({ snap, onOpenExtensions }: { snap: Snapshot; onOpenExtensions?: () => void }) {
  const on = snap.accounts.flatMap((a) => EXTENSIONS.filter((e) => a.extensions[e.id]).map((e) => ({ account: a, ext: e })));
  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-4">
      {on.length === 0 ? (
        <p className="text-sm text-ink">Nenhuma extensão ligada nas contas deste jogo. Ligue na página Extensões.</p>
      ) : (
        <ul className="mx-auto max-w-3xl divide-y divide-line-subtle rounded-lg border border-line-subtle bg-panel">
          {on.map(({ account, ext }) => (
            <li key={`${account.id}:${ext.id}`} className="flex items-center justify-between gap-4 px-4 py-3">
              <span className="min-w-0">
                <span className="block text-body font-medium text-ink">{ext.label} <span className="font-normal text-mute">· {account.label}</span></span>
                <span className="block text-xs text-mute">{ext.description}</span>
              </span>
              <Button small onClick={() => void window.pokeauto.extensions.set(account.id, { [ext.id]: false })}>Desligar</Button>
            </li>
          ))}
        </ul>
      )}
      {onOpenExtensions && <div className="mx-auto mt-4 max-w-3xl"><Button onClick={onOpenExtensions}>Abrir Extensões</Button></div>}
    </div>
  );
}
