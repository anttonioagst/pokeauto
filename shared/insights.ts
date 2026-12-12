// Visão derivada do estado do jogo por conta: bônus ativos, inventário com preço e o que rendeu no dia.
// Só dados que o app já recebe (estado e catálogo do ws-client, eventos de batalha). Sem Electron: testável em Node.

export type BoostKey = 'xp' | 'pokexp' | 'loot' | 'captura' | 'shiny';
export type BoostSource = 'loja' | 'twitch' | 'kick';

export interface BoostInfo {
  key: BoostKey;
  source: BoostSource;
  /** Fim do bônus no relógio local (ms). */
  until: number;
}

export interface ItemStack {
  id: string;
  name: string;
  qty: number;
  /** Preço no NPC (gold); 0 quando o catálogo não informa. */
  npcPrice: number;
  category: string;
  /** Caminho de imagem como o jogo usa (relativo ao site ou absoluto); `null` sem ícone no catálogo. */
  icon: string | null;
}

export interface DropTally {
  id: string;
  name: string;
  qty: number;
  npcPrice: number;
  icon: string | null;
}

export interface SaleTally { description: string; value: number; currency: string; ts: number }

export interface DayTally {
  /** Dia local (AAAA-MM-DD). */
  day: string;
  gold: number;
  kills: number;
  captures: number;
  shinies: string[];
  drops: DropTally[];
  sales: SaleTally[];
  /** Desde quando o app conta (o dia só vale a partir daqui se o app abriu no meio dele). */
  since: number;
  observedMs: number;
  sessionMs: number;
  coverage: number;
}

export interface AccountInsights {
  id: string;
  /** Há estado do jogo lido (Modo Leve conectado ao menos uma vez nesta execução). */
  hasState: boolean;
  gold: number | null;
  boosts: BoostInfo[];
  /** Plataformas vinculadas a esta conta no jogo (só uma conta do PokeIdle recebe os prêmios de cada uma). */
  livesLinked?: ('twitch' | 'kick')[];
  /** Multiplicadores de XP vigentes (1 = sem bônus). */
  xpMult: { trainer: number; pokemon: number } | null;
  /** Pokémon na conta e quantos são shiny (do estado do jogo). */
  owned: { total: number; shiny: number } | null;
  /** Itens de maior valor total no NPC (sem insumos de caça). */
  topItems: ItemStack[];
  /** Valor no NPC dos itens listados em `topItems` + demais vendáveis. */
  inventoryValue: number;
  today: DayTally;
}

export interface InsightsView {
  accounts: Record<string, AccountInsights>;
  /** Base das imagens do jogo (ícones de item). */
  assetBase: string;
}

export const GAME_ASSET_BASE = 'https://pokeidle.io';

/** Imagem do item como o jogo monta: caminho com `/` na frente é do site; relativo vai em `/assets/`. */
export function itemIconUrl(icon: string | null | undefined, base: string = GAME_ASSET_BASE): string | null {
  if (!icon) return null;
  if (/^https:\/\//i.test(icon)) return icon;
  if (/^[a-z]+:/i.test(icon) || icon.includes('..')) return null;
  return icon.startsWith('/') ? `${base}${icon}` : `${base}/assets/${icon}`;
}

export const BOOST_LABEL: Record<BoostKey, string> = {
  xp: 'XP do treinador',
  pokexp: 'XP dos Pokémon',
  loot: 'Loot',
  captura: 'Captura',
  shiny: 'Shiny',
};

export const SOURCE_LABEL: Record<BoostSource, string> = { loja: 'Loja', twitch: 'Twitch', kick: 'Kick' };
