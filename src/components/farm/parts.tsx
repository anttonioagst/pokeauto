import type { ReactNode } from 'react';
import type { Currency } from '../../../shared/farm';
import { CURRENCY_ICON, CURRENCY_LABEL, type ReadingText, moneyEntries } from '../../lib/farm';
import { currencyIcon } from '../../lib/gameIcons';
import { GameImg, ItemImage } from '../GameIcon';
import { Chip, toneText, type Tone } from '../kit';
import { Card } from '../ui';
import './farm.css';

function Title({ children, side, icon }: { children: ReactNode; side?: ReactNode; icon?: ReactNode }) {
  return (
    <header className="title">
      <h2>{icon}{children}</h2>
      <div className="side">{side}</div>
    </header>
  );
}

/** Onde o painel mora: tela do treinador (Journey) ou cartão do Autopilot. O conteúdo é o mesmo. */
export type FarmVariant = 'journey' | 'card';

export function FarmSection({ variant, title, icon, side, children, label }: {
  variant: FarmVariant; title: string; icon?: ReactNode; side?: ReactNode; children: ReactNode; label?: string;
}) {
  if (variant === 'journey') {
    return (
      <section className="panel" aria-label={label ?? title}>
        <Title icon={icon} side={side}>{title}</Title>
        <div className="farm-body">{children}</div>
      </section>
    );
  }
  return (
    <Card title={title} icon={icon} right={side}>
      <div className="farm-body-flat">{children}</div>
    </Card>
  );
}

/** Número grande com rótulo curto. Ausente fica em traço mudo com o motivo; zero medido aparece como 0. */
export function Num({ label, r, tone, icon }: { label: string; r: ReadingText; tone?: Tone; icon?: ReactNode; lead?: boolean }) {
  const color = r.kind === 'missing' ? 'text-mute' : tone ? toneText(tone) : 'text-ink';
  return (
    <div className="min-w-0" data-kind={r.kind}>
      <div className="farm-num-label">
        {icon && <span className="flex shrink-0 items-center" aria-hidden>{icon}</span>}
        <span className="truncate">{label}</span>
      </div>
      <div className={`farm-num-value ${color}`}>
        <span aria-label={r.kind === 'missing' ? `${label}: sem leitura` : undefined}>{r.text}</span>
        {r.kind !== 'missing' && r.unit && <span className="farm-num-unit">{r.unit}</span>}
      </div>
      {r.note && <div className="farm-num-note">{r.note}</div>}
    </div>
  );
}

export function CurrencyMark({ currency, size = 14 }: { currency: Currency; size?: number }) {
  return <GameImg src={currencyIcon(CURRENCY_ICON[currency])} size={size} label={CURRENCY_LABEL[currency]} />;
}

/** Um chip por moeda, nunca somadas. Desconhecido vira traço. */
export function MoneyChips({ money, empty = '—' }: { money: ReturnType<typeof moneyEntries>; empty?: string }) {
  if (money.length === 0) return <span className="text-mute">{empty}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {money.map((m) => (
        <Chip key={m.currency} tone={m.known ? 'neutral' : 'warn'} icon={<CurrencyMark currency={m.currency} size={13} />} title={`${CURRENCY_LABEL[m.currency]}${m.known ? '' : ': custo desconhecido'}`}>{m.text}</Chip>
      ))}
    </span>
  );
}

export function ItemMark({ id, size = 24 }: { id: number | null; size?: number }) {
  return id == null
    ? <span className="grid shrink-0 place-items-center rounded-sm bg-strong text-mute" style={{ width: size, height: size }} aria-hidden>?</span>
    : <ItemImage id={id} size={size} />;
}

/** Aviso de estado do painel: legado, parcial, último retrato, indisponível. */
export function StateNote({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <Chip tone={tone} className="!whitespace-normal !py-1">{children}</Chip>;
}
