import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button as ShButton } from '@/components/shadcn/button';
import { Banner, Skeleton, Tip } from './kit';
import { BrandMark, Button } from './ui';

/** Depois disso sem snapshot, o carregamento vira erro com "Recarregar". */
const STALL_MS = 10_000;

/**
 * Primeira abertura: o esqueleto da sidebar e do Início no lugar do texto "Carregando…".
 * Se o processo principal não responder em 10 s, mostra o erro com uma ação.
 */
export function AppLoading() {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setStalled(true), STALL_MS);
    return () => window.clearTimeout(t);
  }, []);

  if (stalled) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
        <BrandMark size={36} />
        <div>
          <p className="text-md font-medium text-ink">Não deu para falar com o PokeAuto</p>
          <p className="mt-1 text-body text-mute">A interface abriu, mas o app não mandou o estado das contas.</p>
        </div>
        <Button variant="primary" onClick={() => window.location.reload()}><RotateCcw size={14} aria-hidden />Recarregar</Button>
      </div>
    );
  }

  return (
    <div className="flex h-full bg-bg" aria-busy="true" aria-label="Carregando o PokeAuto">
      <div className="m-2 flex w-[215px] shrink-0 flex-col gap-2 rounded-xl border border-line-subtle bg-sidebar p-4">
        <div className="mb-4 flex items-center gap-2"><BrandMark size={22} /><Skeleton className="h-4 w-24" /></div>
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
        <Skeleton className="mt-6 h-3 w-20" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-2.5 py-1.5"><Skeleton className="h-7 w-7 rounded-full" /><div className="flex flex-1 flex-col gap-1.5"><Skeleton className="h-3 w-24" /><Skeleton className="h-2.5 w-16" /></div></div>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-4 p-10 pt-12">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-72" />
        <div className="mt-4 grid grid-cols-4 gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>
        <div className="mt-4 grid grid-cols-2 gap-3">{[0, 1].map((i) => <Skeleton key={i} className="h-56 rounded-lg" />)}</div>
      </div>
    </div>
  );
}

const shortTime = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export function ReadingStatus({ label, reading, incomplete = false }: {
  label: string;
  reading: { failed: boolean; at: number | null; retry: () => void };
  incomplete?: boolean;
}) {
  if (!reading.failed && reading.at === null) return <p role="status" className="text-body text-mute">Carregando {label}…</p>;
  if (!reading.failed && !incomplete) return null;
  return (
    <Banner
      tone={reading.failed ? 'danger' : 'warn'}
      title={reading.failed ? `Não foi possível atualizar ${label}.` : `Faltam dados para mostrar ${label}.`}
      action={<ShButton variant="outline" size="sm" aria-label={`Repetir leitura de ${label}`} onClick={reading.retry}>Repetir</ShButton>}
    >
      {reading.failed && reading.at !== null && `Última leitura às ${shortTime(reading.at)}.`}
    </Banner>
  );
}

export function Coverage({ accounts, view }: {
  accounts: { id: string; label: string }[];
  view: import('../../shared/insights').InsightsView;
}) {
  const days = accounts.map((a) => view.accounts[a.id]?.today);
  const since = days.reduce<number | null>((m, d) => (d && (m === null || d.since < m) ? d.since : m), null);
  const missing = days.filter((d) => !d).length;
  return (
    <p className="mb-2 flex items-center gap-1.5 text-xs text-mute">
      {since !== null ? `Contado desde ${shortTime(since)}` : 'Sem leitura de hoje'}
      {missing > 0 && since !== null && <span className="text-warn">· {missing} sem leitura</span>}
      <Tip label="Cobertura por conta">
        {accounts.map((a, i) => {
          const day = days[i];
          return day ? `${a.label} desde ${shortTime(day.since)}, conectada em ${Math.round(day.coverage * 100)}% desse tempo` : `${a.label} sem leitura`;
        }).join(' · ')}
      </Tip>
    </p>
  );
}
