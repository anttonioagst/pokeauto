import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import type { NavSection, Snapshot } from '../../shared/types';
import { EXTENSIONS, GameCover, activeSummary, type ExtensionMeta } from './ExtensionCovers';
import { PokeIdleIcon } from './BrandIcons';
import { Coverage, ReadingStatus } from './AppStates';
import { currentInsights, InsightsContext, useInsightsReading } from '../lib/insights';
import { PokeIdleDetails } from './PokeIdleDetails';
import { Badge } from '@/components/shadcn/badge';
import { Button } from '@/components/shadcn/button';
import { cn } from '@/lib/utils';

const IDLEHUB_URL = 'https://idlehub.io/?lang=pt';

function SectionTitle({ title, description }: { title: string; description?: string }) {
  return (
    <div className="mb-4">
      <h2 className="pa-h2 text-ink">{title}</h2>
      {description && <p className="mt-1 text-body text-mute">{description}</p>}
    </div>
  );
}

function CardMeta({ icon, name, description }: { icon: ReactNode; name: string; description: string }) {
  return (
    <div className="mt-4 flex items-start gap-3">
      <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-md bg-strong text-ink-2">{icon}</span>
      <div className="min-w-0">
        <div className="pa-h3 text-ink">{name}</div>
        <p className="mt-0.5 line-clamp-2 text-pretty text-body leading-snug text-mute" title={description}>{description}</p>
      </div>
    </div>
  );
}

function ExtensionCard({ ext, snap, onOpen }: { ext: ExtensionMeta; snap: Snapshot; onOpen?: (s: NavSection) => void }) {
  const body = (
    <>
      <div className="relative">
        <ext.Cover />
        <Badge variant="neutral" className="absolute bottom-2 left-2 bg-background/90">{activeSummary(ext, snap.accounts)}</Badge>
        {ext.preview && <Badge variant="neutral" className="absolute left-2 top-2 bg-background/90">Prévia</Badge>}
      </div>
      <CardMeta icon={<ext.Icon size={16} strokeWidth={1.75} />} name={ext.name} description={ext.description} />
    </>
  );
  if (!onOpen) return <div className="w-full">{body}</div>;
  return (
    <button type="button" onClick={() => onOpen('extensions')} aria-label={`${ext.name}: abrir em Extensões`} className="group block w-full rounded-xl text-left">
      {body}
    </button>
  );
}

export function CatalogView({ snap, onOpen, onAddAccount }: {
  snap: Snapshot;
  /** Navega pela sidebar (ex.: abrir Extensões). Sem isso, os cartões ficam só informativos. */
  onOpen?: (s: NavSection) => void;
  /** Abre o modal de nova conta. Sem isso, a ação some. */
  onAddAccount?: () => void;
}) {
  const added = snap.accounts.length > 0;
  const n = EXTENSIONS.length;
  const reading = useInsightsReading(added);
  const view = currentInsights(reading.data, snap.accounts);

  return (
    <div>
      <header className="border-b border-line-subtle pb-6 pt-3">
        <div className="pa-page">
          <h1 className="pa-h1 text-ink">Catálogo</h1>
          <p className="mt-1 text-body text-mute">1 jogo e {n} extensões</p>
        </div>
      </header>

      <div className="pa-page flex flex-col gap-12 py-8">
        <section aria-labelledby="cat-games">
          <div id="cat-games"><SectionTitle title="Jogos parceiros" /></div>
          <div className="w-full max-w-[300px]">
            <div className="relative">
              <GameCover />
              {/* selos embaixo: em cima fica o logo da capa */}
              <Badge variant="neutral" className="absolute bottom-2 right-2 bg-background/90">Suportado</Badge>
              <Badge variant="neutral" className="absolute bottom-2 left-2 bg-background/90">
                <span aria-hidden className={cn('size-2 rounded-full', added ? 'bg-brand' : 'bg-dim')} />
                {added ? 'Adicionado' : 'Sem contas'}
              </Badge>
            </div>
            <CardMeta
              icon={<PokeIdleIcon size={24} />}
              name="PokeIdle"
              description={`Modo leve, canais oficiais e várias contas. ${snap.accounts.length} de ${snap.maxAccounts} contas.`}
            />
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-2 text-body text-mute">
            <span className="mr-1">Joga outro?</span>
            {onAddAccount && (
              <Button variant="outline" onClick={onAddAccount}>Adicionar conta</Button>
            )}
            <Button variant="outline" onClick={() => window.pokeauto.ui.openExternal(IDLEHUB_URL)}>
              Ver os jogos do IdleHub <ExternalLink data-icon="inline-end" aria-hidden />
            </Button>
          </div>
        </section>

        <section aria-labelledby="cat-ext">
          <div id="cat-ext"><SectionTitle title="Extensões" description="Opcionais, por conta." /></div>
          <div className="grid items-start gap-8 [grid-template-columns:repeat(auto-fill,minmax(240px,300px))]">
            {EXTENSIONS.map((ext) => <ExtensionCard key={ext.id} ext={ext} snap={snap} onOpen={onOpen} />)}
          </div>
        </section>

        <section aria-labelledby="cat-detail">
          <div id="cat-detail"><SectionTitle title="Suas contas no PokeIdle" /></div>
          {added && <ReadingStatus label="o resumo das contas" reading={reading} incomplete={!view} />}
          {added && view && <Coverage accounts={snap.accounts} view={view} />}
          {(!added || view) && (
            <InsightsContext.Provider value={view}>
              <div className="@container max-w-[72rem]"><PokeIdleDetails snap={snap} /></div>
            </InsightsContext.Provider>
          )}
        </section>
      </div>
    </div>
  );
}
