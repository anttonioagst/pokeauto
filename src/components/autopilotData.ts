import type { HuntMetric, HuntRisk } from '../../shared/types';
import { fmt, fmtCompact } from '../lib/store';

export type HuntRow = {
  slug: string; name: string; xph: number; gold: number | null; extra?: string; risk: HuntRisk; viable: boolean; sub?: string;
  /** Linhas curtas abaixo do ouro (consumíveis e XP líquido). */
  goldDetail?: string[];
  /** Nome do número do ouro, para leitor de tela e dica. */
  goldLabel?: string;
};

const known = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const perHour = (v: number | null | undefined) => (known(v) ? `${fmt(v)}/h` : '—');
const compact = (v: number | null | undefined) => (known(v) ? `${fmtCompact(v)}/h` : '—');

/** Linha do ranking medido: ouro líquido é o número; consumíveis e XP líquido ficam como detalhe. Sem dado, "—". */
export function routeRow(h: HuntMetric): HuntRow {
  const net = known(h.netGoldPerHour) ? h.netGoldPerHour : null;
  const source = h.goldSource === 'wallet' ? 'ouro pela carteira (sem contador de abates)' : null;
  return {
    slug: h.slug, name: h.slug, xph: h.xpPerHour, gold: net, risk: h.risk, viable: true,
    goldLabel: 'Ouro líquido/h',
    goldDetail: [`cons. ${compact(h.consumablesPerHour)}`, `XP líq. ${compact(h.netXpPerHour)}`],
    extra: [
      `${fmt(h.killsPerHour)} abates/h · ${h.deathsPerHour} mortes/h`,
      `ouro bruto ${perHour(h.goldPerHour)} · consumíveis ${perHour(h.consumablesPerHour)} · ouro líquido ${perHour(h.netGoldPerHour)}`,
      `XP líquido das mortes ${perHour(h.netXpPerHour)}`,
      source,
    ].filter(Boolean).join(' · '),
  };
}
