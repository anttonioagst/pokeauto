import { RefreshCw } from 'lucide-react';
import type { LiveChannel, LivePlatform, Snapshot } from '../../shared/types';
import { PlatformIcon } from './BrandIcons';
import { Button, Empty } from './ui';

const NAMES: Record<LivePlatform, string> = { twitch: 'Twitch', kick: 'Kick' };

type Row = { ch: LiveChannel; watching: boolean; live: boolean | null };

/**
 * Estado real do canal, na ordem: "No farming" (o farmer está assistindo agora), "Ao vivo" (a plataforma informou que está no ar)
 * e "Fora do farming". `live` fica null enquanto o canal não foi medido, e aí não afirmamos nada.
 */
function ChannelRow({ row }: { row: Row }) {
  const { ch, watching, live } = row;
  const state = watching ? 'No farming' : live === true ? 'Ao vivo' : 'Fora do farming';
  return (
    <li className="flex min-w-0 items-center gap-3 border-b border-r border-line-subtle px-4 py-2.5">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-strong text-body font-medium uppercase text-ink-2" aria-hidden>{ch.name.charAt(0)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-ink" title={ch.name}>{ch.name}</span>
        <span className={`block text-xs ${watching || live === true ? 'text-ok' : 'text-mute'}`}>{state}</span>
      </span>
    </li>
  );
}

function ChannelGrid({ rows }: { rows: Row[] }) {
  const sorted = [...rows].sort((a, b) => a.ch.name.localeCompare(b.ch.name, 'pt-BR', { sensitivity: 'base' }));
  // Colunas pela largura (auto-fill). As divisórias são bordas internas recortadas pelo overflow-hidden,
  // então valem para 1, 2 ou 5 colunas e para qualquer número de canais.
  return (
    <div className="overflow-hidden rounded-lg border border-line-subtle bg-panel">
      <ul className="-mb-px -mr-px grid [grid-template-columns:repeat(auto-fill,minmax(17rem,1fr))]">
        {sorted.map((r) => <ChannelRow key={`${r.ch.platform}:${r.ch.slug}`} row={r} />)}
      </ul>
    </div>
  );
}

function PlatformSection({ platform, snap }: { platform: LivePlatform; snap: Snapshot }) {
  const pcfg = snap.config.lives.platforms?.[platform];
  const status = new Map((snap.lives.platforms?.[platform]?.channels ?? []).map((c) => [c.slug, c]));
  const sessionSlugs = new Set(snap.lives.sessions.filter((x) => x.platform === platform).map((x) => x.slug));
  const toRow = (ch: LiveChannel): Row => {
    const st = status.get(ch.slug);
    return { ch, watching: st ? st.watching : sessionSlugs.has(ch.slug), live: st?.live ?? null };
  };
  const all = snap.lives.channels.filter((c) => c.platform === platform);
  const official = all.filter((c) => c.source !== 'custom').map(toRow);
  const custom = all.filter((c) => c.source === 'custom').map(toRow);
  const following = !!pcfg?.enabled && !!pcfg.followOfficial;
  const name = NAMES[platform];

  const header = (title: string, n: number, withAction: boolean) => (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <h2 className="pa-h3 flex items-center gap-2 text-ink">
        <PlatformIcon platform={platform} size={16} />{title}<span className="font-normal text-mute">· <span className="pa-mono">{n}</span></span>
      </h2>
      {withAction && (
        <button
          type="button"
          aria-pressed={following}
          title={following ? `Farmando os canais oficiais da ${name}. Clique para parar de seguir.` : `Liga o farming da ${name} e segue a lista oficial do jogo`}
          onClick={() => void window.pokeauto.lives.setPlatform(platform, following ? { followOfficial: false } : { enabled: true, followOfficial: true })}
          className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-body font-medium transition-colors ${following ? 'border border-line bg-strong text-ink hover:bg-hover' : 'bg-brand text-bg hover:opacity-90'}`}
        >
          {following ? 'Seguindo no farming' : 'Seguir no farming'}
        </button>
      )}
    </div>
  );

  return (
    <section aria-label={`Canais na ${name}`}>
      {header(`Canais oficiais na ${name}`, official.length, true)}
      {official.length > 0 ? <ChannelGrid rows={official} /> : (
        <p className="rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-sm text-mute">Nenhum canal oficial da {name} sincronizado ainda.</p>
      )}
      {custom.length > 0 && (
        <div className="mt-5">
          {header(`Seus canais na ${name}`, custom.length, false)}
          <ChannelGrid rows={custom} />
        </div>
      )}
    </section>
  );
}

export function GameChannelsTab({ snap }: { snap: Snapshot }) {
  const total = snap.lives.channels.length;
  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-4">
      <div className="mx-auto max-w-[88rem]">
      {total === 0 ? (
        <Empty>
          <div className="flex flex-col gap-3">
            <p>{snap.lives.lastSyncAt ? 'Nenhum canal oficial veio na última sincronização.' : 'Os canais oficiais chegam quando uma conta entra no Modo Leve e sincroniza com o jogo.'}</p>
            <Button onClick={() => void window.pokeauto.lives.sync()}><RefreshCw size={14} aria-hidden />Sincronizar agora</Button>
          </div>
        </Empty>
      ) : (
        <div className="flex flex-col gap-8">
          <PlatformSection platform="twitch" snap={snap} />
          <PlatformSection platform="kick" snap={snap} />
        </div>
      )}
      </div>
    </div>
  );
}
