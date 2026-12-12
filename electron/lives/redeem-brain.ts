// Cérebro do resgate de bônus do PokeIdle com pontos de canal (opção "Automático (inteligente)").
// Modelo explicável, sem LLM: cada tipo de bônus (XP, Captura, Shiny…) ganha um valor pelo que a conta vinculada está
// fazendo agora (objetivo da Progressão, alvo da Pokédex, caça de shiny, evento de XP do jogo) e esse valor é dividido
// pelo custo em pontos. Resgata o de maior valor por ponto que não está ativo; guarda pontos quando o que dá para
// resgatar agora vale pouco perto do melhor. Cada decisão sai com um "porquê" curto em português.
// Regras do jogo (wiki 2026-12-11): +15% por 60 min por resgate; as horas se somam; Twitch e Kick multiplicam entre si.
// Puro: sem Electron, testável em Node.

/** Valor da opção no seletor "Resgatar bônus do PokeIdle". */
export const REDEEM_AUTO = 'auto';

/** O que a conta do jogo vinculada está fazendo (runtime + Progressão). */
export interface RedeemGoal {
  /** Nome da conta no PokeAuto (para o porquê). */
  account?: string | null;
  /** Objetivo do bloco atual da Progressão; null = sem Autopilot completo. */
  objective: 'capture' | 'xp' | 'gold' | 'idle' | null;
  /** Espécie da Pokédex sendo caçada agora. */
  captureTarget: string | null;
  /** Lançar sem Parar ligado: arremessa em todo corpo (o brilho é sorteado no arremesso). */
  shinyHunt: boolean;
  level?: number | null;
  /** Arremessos de bola por hora medidos na conta (eventos {k:'bola'}); null = sem medida. */
  throwsPerHour?: number | null;
}

/** Evento do jogo (estado.evento): buff de XP por cima de tudo. */
export interface GameEvent { xpPct: number; until: number }

export interface RedeemOption {
  type: string;
  title: string;
  cost: number;
  /** Maior saldo entre os canais oficiais com esta recompensa (null = nenhum lido). */
  balance: number | null;
  /** Pontos por hora no canal desse saldo (ranking medido); null = sem medida. */
  gainPerHour: number | null;
  /** gainPerHour é o ritmo típico da plataforma, não o medido no canal. */
  gainEstimated?: boolean;
  /** Fim do bônus ativo deste tipo no jogo (0 = inativo). */
  activeUntil: number;
}

export interface RedeemScore {
  type: string;
  title: string;
  cost: number;
  /** Relevância para o que a conta faz agora (0 = não rende). */
  value: number;
  /** Valor por 1.000 pontos. */
  perPoint: number;
  note: string;
  active: boolean;
  affordable: boolean;
}

export type RedeemDecision =
  /** `why` completo (UI); `reason` sem o nome do bônus, para frases como "Resgatei XP em canal: reason". */
  | { action: 'redeem'; type: string; why: string; reason: string; scores: RedeemScore[] }
  | { action: 'save'; type: string | null; why: string; scores: RedeemScore[] };

/** Uma alternativa só vale o resgate se render pelo menos isso do melhor por ponto. */
export const KEEP_SHARE = 0.6;
/** Guarda pontos para o melhor se ele fica pagável em até tantas horas no ritmo medido. */
export const SAVE_MAX_HOURS = 6;
/** Arremessos por hora em que o bônus de Shiny vale o mesmo que o de XP para quem sobe de nível (1,0). */
export const SHINY_FULL_THROWS = 600;

const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const fmt = (n: number, d = 0) => n.toLocaleString('pt-BR', { maximumFractionDigits: d });
const SHORT: Record<string, string> = { xp: 'XP', captura: 'Captura', shiny: 'Shiny' };
export const short = (type: string, title: string) => SHORT[type] ?? title;

/** Quanto cada bônus rende para o que a conta faz agora, com a nota que explica. */
export function bonusValue(type: string, goal: RedeemGoal | null, event: GameEvent | null, now: number): { value: number; note: string } {
  const obj = goal?.objective ?? null;
  const ev = event && event.until > now && event.xpPct > 0 ? event : null;
  switch (type) {
    case 'xp': {
      let value = obj === 'capture' ? 0.4 : obj === 'gold' ? 0.8 : 1;
      let note = obj === 'capture' ? `conta caçando ${goal?.captureTarget ?? 'espécie nova'} (o XP entra, mas não é o foco)`
        : obj === 'xp' ? 'conta subindo de nível'
          : obj === 'gold' ? 'conta no farm de gold (o XP entra junto)'
            : 'XP rende em qualquer hunt';
      // O buff do evento multiplica tudo: os 15% valem sobre um XP maior.
      if (ev) { value *= 1 + ev.xpPct / 100; note += `, evento de XP +${fmt(ev.xpPct)}% ligado`; }
      return { value, note };
    }
    case 'captura':
      if (obj === 'capture' && goal?.captureTarget) return { value: 1.6, note: `caçando ${goal.captureTarget} para a Pokédex` };
      if (goal?.shinyHunt) return { value: 0.4, note: 'Lançar sem Parar arremessa em todo corpo' };
      return { value: 0, note: 'sem alvo de captura: o bônus não rende' };
    case 'shiny': {
      // O brilho é sorteado no arremesso (1 em 24.000): o bônus rende na proporção dos arremessos medidos.
      const throws = goal?.throwsPerHour ?? null;
      if (goal?.shinyHunt && throws !== null && throws > 0) {
        return { value: Math.min(1.5, Math.max(0.25, throws / SHINY_FULL_THROWS)), note: `caça de shiny com ${fmt(throws)} arremessos/h medidos` };
      }
      if (goal?.shinyHunt) return { value: 1, note: 'caça de shiny (Lançar sem Parar em todo corpo)' };
      if (obj === 'capture') return { value: 0.1, note: 'só nos arremessos da captura (1 em 24.000)' };
      return { value: 0, note: 'sem arremessos: o bônus de shiny não rende' };
    }
    default:
      return { value: 0.2, note: 'tipo novo, sem medida de valor' };
  }
}

export function scoreRedeems(options: RedeemOption[], goal: RedeemGoal | null, event: GameEvent | null, now: number): RedeemScore[] {
  return options.map((o) => {
    const { value, note } = bonusValue(o.type, goal, event, now);
    return {
      type: o.type, title: o.title, cost: o.cost, value, perPoint: o.cost > 0 ? (value / o.cost) * 1000 : 0, note,
      active: o.activeUntil > now, affordable: o.balance !== null && o.balance >= o.cost,
    };
  }).sort((a, b) => b.perPoint - a.perPoint || a.cost - b.cost);
}

const pace = (o: RedeemOption | undefined) => (o?.gainEstimated ? 'no ritmo típico da plataforma' : 'no ritmo atual');
const hoursTo = (o: RedeemOption | undefined): number | null => {
  if (!o || o.balance === null || !o.gainPerHour || o.gainPerHour <= 0) return null;
  return Math.max(0, (o.cost - o.balance) / o.gainPerHour);
};

/**
 * Decide o bônus: o de maior valor por ponto que não está ativo (não sobrepõe). Se o melhor está ativo, uma
 * alternativa só sai se render ≥ 60% dele por ponto; senão guarda. Se o escolhido ainda não cabe no saldo e fica
 * pagável em até 6 h, guarda os pontos para ele em vez de gastar numa alternativa que vale pouco.
 */
export function decideRedeem(input: { now: number; options: RedeemOption[]; goal: RedeemGoal | null; event: GameEvent | null }): RedeemDecision {
  const { now } = input;
  const scores = scoreRedeems(input.options, input.goal, input.event, now);
  const opt = (type: string) => input.options.find((o) => o.type === type);
  const useful = scores.filter((s) => s.value > 0);
  if (!useful.length) return { action: 'save', type: null, why: 'Nenhum bônus rende para o que a conta faz agora: guardo os pontos.', scores };
  const best = useful[0];
  const who = input.goal?.account ? ` (${input.goal.account})` : '';
  let pick = best;
  let because = '';
  if (best.active) {
    const alt = useful.find((s) => !s.active && s.perPoint >= best.perPoint * KEEP_SHARE);
    if (!alt) {
      const next = useful.find((s) => !s.active);
      const share = next ? ` ${short(next.type, next.title)} renderia só ${Math.round((next.perPoint / best.perPoint) * 100)}% dele por ponto agora` : '';
      return { action: 'save', type: best.type, why: `${best.title} ativo até ${hhmm(opt(best.type)!.activeUntil)} (${best.note}):${share || ' nada mais rende'}; guardo os pontos.`, scores };
    }
    pick = alt;
    because = `; ${best.title} já ativo até ${hhmm(opt(best.type)!.activeUntil)}`;
  }
  if (!pick.affordable) {
    const o = opt(pick.type);
    const h = hoursTo(o);
    const missing = o && o.balance !== null ? Math.max(0, pick.cost - o.balance) : pick.cost;
    const alt = useful.find((s) => s !== pick && !s.active && s.affordable && s.perPoint >= pick.perPoint * KEEP_SHARE);
    if (alt && h !== null && h > SAVE_MAX_HOURS) {
      const reason = `${alt.note}; ${pick.title} vale mais, mas faltam ${fmt(missing)} pontos (~${fmt(h, 1)} h ${pace(o)})${because}`;
      return { action: 'redeem', type: alt.type, scores, reason, why: `${short(alt.type, alt.title)}${who}: ${reason}.` };
    }
    const when = h !== null ? ` (~${fmt(h, 1)} h ${pace(o)})` : '';
    return { action: 'save', type: pick.type, why: `Guardo pontos para ${pick.title}${who}: ${pick.note}; faltam ${fmt(missing)} pontos${when}${because}.`, scores };
  }
  const reason = `${pick.note}${because || `; sem bônus de ${short(pick.type, pick.title)} ativo`}`;
  return { action: 'redeem', type: pick.type, scores, reason, why: `${short(pick.type, pick.title)}${who}: ${reason}.` };
}

/** Evento do jogo a partir do estado (estado.evento: xpTreinadorPct, xpPokemonPct, terminaEm; app.js pintarFaixaDeEvento). */
export function parseGameEvent(evento: unknown): GameEvent | null {
  if (typeof evento !== 'object' || evento === null) return null;
  const e = evento as Record<string, unknown>;
  const xp = Math.max(Number(e.xpTreinadorPct) || 0, Number(e.xpPokemonPct) || 0);
  const until = Number(e.terminaEm) || 0;
  return xp > 0 && until > 0 ? { xpPct: xp, until } : null;
}
