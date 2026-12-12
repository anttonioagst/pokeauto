import type { FarmView } from '../../../shared/farm';
import type { AccountView } from '../../../shared/types';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { Banner } from '../kit';
import { BossScenarioCard } from './Boss';
import { EvidenceGroup } from './Evidence';
import { ProjectionList } from './Projections';
import { clockLabel, groupPrices, nameBook, nameSourcesOf, panelState } from './model';
import './farm-market.css';

export { EvidenceCard, EvidenceGroup, EvidenceInline } from './Evidence';
export { ProjectionList } from './Projections';
export { BossScenarioCard } from './Boss';
export * from './model';

/** Seção que abre resumida: o título e a contagem ficam à vista; o detalhe fica no DOM, recolhido. */
function Section({ title, hint, count, children }: { title: string; hint?: string; count?: string; children: React.ReactNode }) {
  return (
    <Collapsible asChild className="group/fm">
      <section className="fm-section">
        <CollapsibleTrigger className="fm-section-head cursor-pointer text-left transition-colors hover:text-ink">
          <h3 className="flex items-center gap-1.5">
            <ChevronDown size={14} aria-hidden className="-rotate-90 text-mute transition-transform group-data-[state=open]/fm:rotate-0" />
            {title}
            {count && <span className="pa-num font-normal text-mute">{count}</span>}
          </h3>
          {hint && <span>{hint}</span>}
        </CollapsibleTrigger>
        <CollapsibleContent forceMount className="grid gap-3 data-[state=closed]:hidden">{children}</CollapsibleContent>
      </section>
    </Collapsible>
  );
}

/**
 * Preços por moeda, projeções de drops e cenários do Bronze Boss Token de UMA conta.
 * Só lê `account.farm`. Nenhum controle daqui chama a ponte do app.
 */
export function MarketFarmPanel({ account }: { account: Pick<AccountView, 'automation' | 'recentDrops' | 'recentCaptures' | 'farm'> }) {
  const farm = account.farm;
  const state = panelState(farm);
  const book = nameBook(nameSourcesOf(account));
  if (state.kind === 'no-farm') {
    return (
      <div className="fm-root" data-state="no-farm">
        <Banner tone="info" title="Leitura de preços por moeda ainda não disponível">
          Esta conta não recebeu a leitura do farm. O valor resumido do market continua nas listas de capturas e drops.
        </Banner>
      </div>
    );
  }
  if (state.kind === 'unavailable' || state.kind === 'warming') {
    return (
      <div className="fm-root" data-state={state.kind}>
        <Banner tone={state.kind === 'warming' ? 'info' : 'warn'} title={state.kind === 'warming' ? 'Aquecendo a leitura' : 'Leitura do farm indisponível'}>
          {state.kind === 'warming' ? 'Faltam vendas e abates para exibir preço e projeção. Nada é estimado antes disso.' : 'Sem preços, projeções nem cenários de boss nesta conta agora.'}
        </Banner>
      </div>
    );
  }
  const f = farm as FarmView;
  const groups = groupPrices(f.prices);
  return (
    <div className="fm-root" data-state={state.partial ? 'partial' : 'ready'}>
      {(state.stale || state.partial) && (
        <Banner tone="warn" title={state.stale ? `Último retrato${state.asOf ? ` das ${clockLabel(state.asOf)}` : ''}` : 'Leitura parcial'}>
          {state.stale ? 'A leitura atual não chegou: estes números não são de agora.' : 'Parte dos números está ausente; cada ausência vem explicada no cartão.'}
        </Banner>
      )}
      <Section title="Preço por moeda" count={f.prices.length ? String(f.prices.length) : undefined} hint={f.prices.length ? 'Coins, Gemas e Diamantes nunca se somam' : 'Sem preço lido'}>
        {!f.capabilities.prices && <p className="fm-note">O runtime ainda não consulta preços por moeda.</p>}
        {groups.length === 0 ? <p className="fm-note">Nenhum preço lido para esta conta.</p> : groups.map((g) => <EvidenceGroup key={g.key} group={g} book={book} />)}
      </Section>
      <Section title="Projeção de drops por hora" count={f.projections.length ? String(f.projections.length) : undefined} hint={f.projections.length ? 'Esperado e observado, separados' : 'Sem projeção'}>
        <ProjectionList items={f.projections} book={book} />
      </Section>
      <Section title="Boss" count={f.boss.length ? String(f.boss.length) : undefined} hint={f.boss.length ? 'Vender tokens × usar em boss' : 'Sem cenário'}>
        {f.boss.length === 0 ? <p className="fm-note">Sem cenário de boss nesta leitura.</p> : f.boss.map((s, i) => <BossScenarioCard key={`${s.bossLevel}-${s.editionKey}-${i}`} s={s} book={book} />)}
      </Section>
    </div>
  );
}
