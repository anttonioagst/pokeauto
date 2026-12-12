import type { ReactNode } from 'react';

/*
 * Ícones próprios do PokeAuto. Regras do desenho (para os próximos seguirem igual):
 * - grade 24 × 24, área útil de 3 a 21, traço 1.75 com ponta e junção arredondadas, sempre currentColor;
 * - assinatura: UMA área por ícone ganha um preenchimento translúcido (20%) da mesma cor, como tinta por baixo
 *   do traço. É ela que dá o "peso" do item ativo sem precisar de versão cheia.
 * Marca real (PokeIdle, Twitch, Kick, Discord) e imagem do jogo (itens, bolas, pokémon) não entram aqui.
 */

type Glyph = { tint?: ReactNode; line: ReactNode };

const G = {
  home: {
    tint: <path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1Z" />,
    line: <path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1Z" />,
  },
  activity: {
    tint: <rect x="3" y="5" width="18" height="14" rx="3" />,
    line: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M6.5 12H9l1.5-3 3 6 1.5-3h2.5" /></>,
  },
  catalog: {
    tint: <circle cx="16.5" cy="16.5" r="3.5" />,
    line: <><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><circle cx="16.5" cy="16.5" r="3.5" /></>,
  },
  vote: {
    tint: <path d="M4 14h16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />,
    line: <><path d="M4 14h16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" /><path d="M8.5 14V4.5h7V14" /><path d="m10.2 8.6 1.3 1.3 2.4-2.6" /></>,
  },
  extensions: {
    tint: <path d="m16.5 3.5 3.5 3.5-3.5 3.5L13 7Z" />,
    line: <><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /><path d="m16.5 3.5 3.5 3.5-3.5 3.5L13 7Z" /></>,
  },
  settings: {
    tint: <><circle cx="15" cy="7" r="2.25" /><circle cx="9" cy="17" r="2.25" /></>,
    line: <><path d="M4 7h8.75M17.25 7H20M4 17h2.75M11.25 17H20" /><circle cx="15" cy="7" r="2.25" /><circle cx="9" cy="17" r="2.25" /></>,
  },
  panel: {
    tint: <path d="M6 4.5h3.5v15H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5Z" />,
    line: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>,
  },
  games: {
    tint: <circle cx="12" cy="12" r="3" />,
    line: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12H9M15 12h5.5" /><circle cx="12" cy="12" r="3" /></>,
  },
  // extensões
  autopilot: {
    tint: <circle cx="6" cy="18" r="2.25" />,
    line: <><path d="M6 15.75c0-3.5 2.6-4.3 6-5.75s6-2.6 6-5.5" /><circle cx="6" cy="18" r="2.25" /><path d="m15.5 4.5 2.5-.5.5 2.5" /></>,
  },
  market: {
    tint: <path d="M5 15.5 9 11.5l3 2.5 7-7V19H5Z" />,
    line: <><path d="M4 19.5h16" /><path d="m5 15.5 4-4 3 2.5 7-7" /><path d="M15 7h4v4" /></>,
  },
  hunt: {
    tint: <rect x="3" y="5" width="18" height="14" rx="3" />,
    line: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m7.5 15.5 3.5-7M13 15.5h3.5" /></>,
  },
  sniper: {
    tint: <circle cx="12" cy="12" r="2" />,
    line: <><circle cx="12" cy="12" r="6.5" /><path d="M12 3v4M12 17v4M3 12h4M17 12h4" /><circle cx="12" cy="12" r="2" /></>,
  },
  // tipos de acontecimento
  shiny: {
    tint: <path d="M11 4c.6 4.2 1.8 5.4 6 6-4.2.6-5.4 1.8-6 6-.6-4.2-1.8-5.4-6-6 4.2-.6 5.4-1.8 6-6Z" />,
    line: <><path d="M11 4c.6 4.2 1.8 5.4 6 6-4.2.6-5.4 1.8-6 6-.6-4.2-1.8-5.4-6-6 4.2-.6 5.4-1.8 6-6Z" /><path d="M18 15.5c.3 1.5.7 1.9 2.2 2.2-1.5.3-1.9.7-2.2 2.2-.3-1.5-.7-1.9-2.2-2.2 1.5-.3 1.9-.7 2.2-2.2Z" /></>,
  },
  drop: {
    tint: <path d="M7 4.5h10L20.5 9 12 20 3.5 9Z" />,
    line: <><path d="M7 4.5h10L20.5 9 12 20 3.5 9Z" /><path d="M3.5 9h17M9.5 9 12 20l2.5-11" /></>,
  },
  level: {
    tint: <path d="m7 12.5 5-5 5 5Z" />,
    line: <path d="m7 12.5 5-5 5 5M7 18l5-5 5 5" />,
  },
  sale: {
    tint: <ellipse cx="12" cy="8" rx="7" ry="2.5" />,
    line: <><ellipse cx="12" cy="8" rx="7" ry="2.5" /><path d="M5 8v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V8M5 12v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-4" /></>,
  },
  buy: {
    tint: <path d="M5.5 8h13l-1 11.5h-11Z" />,
    line: <><path d="M5.5 8h13l-1 11.5h-11Z" /><path d="M9 8V6.5a3 3 0 0 1 6 0V8" /></>,
  },
  routine: {
    tint: <rect x="4.5" y="4" width="15" height="16" rx="2.5" />,
    line: <><rect x="4.5" y="4" width="15" height="16" rx="2.5" /><path d="m8 9.5 1.5 1.5L12 8.5M14 10h2.5M8 15.5 9.5 17l2.5-2.5M14 16h2.5" /></>,
  },
  route: {
    tint: <path d="M12 20.5s-6-5.2-6-10.5a6 6 0 0 1 12 0c0 5.3-6 10.5-6 10.5Z" />,
    line: <><path d="M12 20.5s-6-5.2-6-10.5a6 6 0 0 1 12 0c0 5.3-6 10.5-6 10.5Z" /><circle cx="12" cy="10" r="2" /></>,
  },
  lives: {
    tint: <circle cx="12" cy="12" r="2" />,
    line: <><circle cx="12" cy="12" r="2" /><path d="M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.4 18.6a9.3 9.3 0 0 1 0-13.2M18.6 5.4a9.3 9.3 0 0 1 0 13.2" /></>,
  },
  message: {
    tint: <path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8.5A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5Z" />,
    line: <path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8.5A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5Z" />,
  },
  alert: {
    tint: <path d="M10.3 4.6a2 2 0 0 1 3.4 0l7 12A2 2 0 0 1 19 19.6H5a2 2 0 0 1-1.7-3Z" />,
    line: <><path d="M10.3 4.6a2 2 0 0 1 3.4 0l7 12A2 2 0 0 1 19 19.6H5a2 2 0 0 1-1.7-3Z" /><path d="M12 9.5v4M12 16.5h.01" /></>,
  },
  system: {
    tint: <rect x="7" y="7" width="10" height="10" rx="2" />,
    line: <><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3" /></>,
  },
  wipe: {
    tint: <path d="M12 19.5S4 14.8 4 9.4a4 4 0 0 1 8-1.8 4 4 0 0 1 8 1.8c0 5.4-8 10.1-8 10.1Z" />,
    line: <><path d="M12 19.5S4 14.8 4 9.4a4 4 0 0 1 8-1.8 4 4 0 0 1 8 1.8c0 5.4-8 10.1-8 10.1Z" /><path d="m12 7.6-1.5 3.4 3 2-1.5 3" /></>,
  },
  stalled: {
    tint: <path d="M9.5 18.5c0-1.4 2.5-2.6 2.5-3.6 0 1 2.5 2.2 2.5 3.6Z" />,
    line: <path d="M7 4h10M7 20h10M8 4v2.5c0 2 4 3.5 4 5.5s-4 3.5-4 5.5V20M16 4v2.5c0 2-4 3.5-4 5.5s4 3.5 4 5.5V20" />,
  },
  lock: {
    tint: <rect x="5" y="10.5" width="14" height="9.5" rx="2" />,
    line: <><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2" /></>,
  },
  clock: {
    tint: <circle cx="12" cy="12" r="8.5" />,
    line: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  },
  bolt: {
    tint: <path d="M13 3.5 5.5 13.5H11l-1 7 7.5-10H12Z" />,
    line: <path d="M13 3.5 5.5 13.5H11l-1 7 7.5-10H12Z" />,
  },
} satisfies Record<string, Glyph>;

export type PaIconName = keyof typeof G;

export function PaIcon({ name, size = 18, className, title, tint = 0.2 }: { name: PaIconName; size?: number; className?: string; title?: string; tint?: number }) {
  const g: Glyph = G[name];
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" className={className}
      fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
      role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false"
    >
      {g.tint && tint > 0 && <g fill="currentColor" stroke="none" opacity={tint}>{g.tint}</g>}
      {g.line}
    </svg>
  );
}
