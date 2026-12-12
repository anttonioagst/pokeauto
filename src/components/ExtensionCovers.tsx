import type { ComponentType, ReactNode } from 'react';
import type { AccountView } from '../../shared/types';
import { PokeIdleIcon } from './BrandIcons';
import { PaIcon, type PaIconName } from './PaIcons';

/** Moldura 16:9 das capas do Catálogo. As extensões usam arte própria com SVG de reserva. */
export function CoverFrame({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`relative aspect-video w-full overflow-hidden rounded-xl border border-line bg-recess ${className}`}>
      {children}
    </div>
  );
}

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 320 180" className="absolute inset-0 h-full w-full" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {children}
    </svg>
  );
}

function DotGrid() {
  const dots: ReactNode[] = [];
  for (let x = 20; x < 320; x += 20) for (let y = 20; y < 180; y += 20) dots.push(<circle key={`${x}-${y}`} cx={x} cy={y} r="1" className="fill-line-strong" />);
  return <>{dots}</>;
}

export function GameCover() {
  return (
    <CoverFrame>
      <Svg>
        <DotGrid />
      </Svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pb-4">
        <PokeIdleIcon size={72} className="drop-shadow-[0_8px_24px_rgb(0_0_0/0.5)]" />
        <span className="pa-mono text-md font-medium text-ink">pokeidle.io</span>
      </div>
    </CoverFrame>
  );
}

function AutopilotCover() {
  return (
    <CoverFrame>
      <Svg>
        <DotGrid />
        <path d="M30 140 C 90 140, 80 60, 150 70 S 240 150, 290 40" className="fill-none stroke-line-strong" strokeWidth="2" strokeDasharray="5 6" />
        <path d="M30 140 C 90 140, 80 60, 150 70" className="fill-none stroke-brand" strokeWidth="3" strokeLinecap="round" />
        <circle cx="30" cy="140" r="7" className="fill-strong stroke-line-strong" strokeWidth="2" />
        <circle cx="150" cy="70" r="9" className="fill-brand" />
        <circle cx="290" cy="40" r="7" className="fill-strong stroke-line-strong" strokeWidth="2" />
        <rect x="176" y="86" width="86" height="28" rx="8" className="fill-raised stroke-line-strong" />
        <rect x="186" y="96" width="34" height="8" rx="4" className="fill-brand" />
        <rect x="226" y="96" width="26" height="8" rx="4" className="fill-strong" />
      </Svg>
    </CoverFrame>
  );
}

function MarketCover() {
  return (
    <CoverFrame>
      <Svg>
        <DotGrid />
        <rect x="56" y="38" width="208" height="104" rx="12" className="fill-raised stroke-line-strong" />
        <path d="M76 120 L112 96 L140 108 L182 70 L212 84 L246 54" className="fill-none stroke-brand" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="76" y1="126" x2="244" y2="126" className="stroke-line-strong" strokeWidth="1.5" />
        <circle cx="246" cy="54" r="6" className="fill-brand" />
        <circle cx="46" cy="140" r="14" className="fill-strong stroke-line-strong" strokeWidth="2" />
        <circle cx="274" cy="140" r="14" className="fill-strong stroke-line-strong" strokeWidth="2" />
        <circle cx="274" cy="140" r="6" className="fill-brand" opacity="0.8" />
      </Svg>
    </CoverFrame>
  );
}

function HuntCover() {
  return (
    <CoverFrame>
      <Svg>
        <DotGrid />
        <rect x="46" y="62" width="228" height="56" rx="14" className="fill-raised stroke-line-strong" strokeWidth="1.5" />
        <rect x="62" y="76" width="112" height="28" rx="8" className="fill-brand" />
        <text x="118" y="96" textAnchor="middle" className="fill-bg font-mono" fontSize="17" fontWeight="700">/hunt</text>
        <rect x="186" y="82" width="22" height="16" rx="5" className="fill-strong" />
        <rect x="214" y="82" width="22" height="16" rx="5" className="fill-strong" />
        <rect x="242" y="82" width="18" height="16" rx="5" className="fill-strong" />
      </Svg>
    </CoverFrame>
  );
}

function SniperCover() {
  return (
    <CoverFrame>
      <Svg>
        <DotGrid />
        <rect x="64" y="40" width="64" height="100" rx="10" className="fill-raised stroke-line-strong" opacity="0.7" />
        <rect x="192" y="40" width="64" height="100" rx="10" className="fill-raised stroke-line-strong" opacity="0.7" />
        <rect x="116" y="30" width="88" height="120" rx="12" className="fill-strong stroke-line-strong" strokeWidth="1.5" />
        <circle cx="160" cy="76" r="22" className="fill-none stroke-brand" strokeWidth="3" />
        <circle cx="160" cy="76" r="6" className="fill-brand" />
        <line x1="160" y1="44" x2="160" y2="56" className="stroke-brand" strokeWidth="3" strokeLinecap="round" />
        <line x1="160" y1="96" x2="160" y2="108" className="stroke-brand" strokeWidth="3" strokeLinecap="round" />
        <rect x="132" y="122" width="56" height="14" rx="7" className="fill-brand" opacity="0.85" />
      </Svg>
    </CoverFrame>
  );
}

/** Capas em arte própria (src/assets/extensions/<id>.webp). Sem o arquivo, fica o desenho em SVG. */
const COVER_ART = import.meta.glob<string>('../assets/extensions/*.webp', { eager: true, import: 'default' });
const coverArt = (id: string): string | null => COVER_ART[`../assets/extensions/${id}.webp`] ?? null;

function withArt(id: ExtensionId, Fallback: ComponentType): ComponentType {
  const src = coverArt(id);
  if (!src) return Fallback;
  return function ArtCover() {
    return (
      <CoverFrame>
        <img src={src} alt="" aria-hidden draggable={false} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover object-center" />
      </CoverFrame>
    );
  };
}

const icon = (name: PaIconName) => function ExtIcon({ size = 16, className }: { size?: number; className?: string }) {
  return <PaIcon name={name} size={size} className={className} />;
};

export type ExtensionId = 'autopilot' | 'market' | 'huntBar' | 'rotomSniper';

export interface ExtensionMeta {
  id: ExtensionId;
  name: string;
  description: string;
  Cover: ComponentType;
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  preview?: boolean;
  /** Ativa nesta conta? Vem sempre da configuração real da conta. */
  enabledOn: (a: AccountView) => boolean;
  /** O que fez, o que vai fazer ou por que parou (vem do main). */
  status: (a: AccountView) => string;
}

export const EXTENSIONS: ExtensionMeta[] = [
  {
    id: 'autopilot', name: 'Autopilot', Cover: withArt('autopilot', AutopilotCover), Icon: icon('autopilot'),
    description: 'Faz sozinho as diárias e semanais (passe, Prey, conferência das automações, Raid, Showdown) e escolhe a hunt por XP/h ou Outland.',
    enabledOn: (a) => a.autopilot.mode !== 'manual' || a.automation.routinesConfig.enabled,
    status: (a) => a.automation.status.autopilot,
  },
  {
    id: 'market', name: 'Mercado inteligente', Cover: withArt('market', MarketCover), Icon: icon('market'),
    description: 'Vende drops pelo preço das vendas reais e repõe suprimentos, com trava anti-prejuízo, teto por dia e modo simulação.',
    enabledOn: (a) => a.market.enabled,
    status: (a) => a.automation.status.market,
  },
  {
    id: 'huntBar', name: '/hunt', Cover: withArt('huntBar', HuntCover), Icon: icon('hunt'),
    description: 'Escolher onde caçar no PokeIdle fica fácil: um clique na barra /hunt. No Modo Leve a troca é confirmada pelo jogo; no visual abre a hunt na janela do jogo.',
    enabledOn: (a) => a.extensions.huntBar,
    status: (a) => a.automation.status.hunt,
  },
  {
    id: 'rotomSniper', name: 'Rotom Sniper', Cover: withArt('rotomSniper', SniperCover), Icon: icon('sniper'),
    description: 'Compra no mercado os itens que você escolher quando aparecem abaixo do seu preço máximo, com teto de ouro por dia.',
    enabledOn: (a) => a.automation.sniper.enabled,
    status: (a) => a.automation.status.sniper,
  },
];

/** "Ativa em 2 de 3 contas" a partir das contas reais. */
export function activeSummary(ext: ExtensionMeta, accounts: AccountView[]): string {
  if (accounts.length === 0) return 'Sem contas';
  const n = accounts.filter(ext.enabledOn).length;
  if (n === 0) return 'Desligada';
  return `Ativa em ${n} de ${accounts.length} ${accounts.length === 1 ? 'conta' : 'contas'}`;
}
