import type { LivePlatform, LivesConfig, LivesView } from './types';

/**
 * Em que pé está o farming de lives, lido só do snapshot (sem mexer na automação).
 * - off: plataforma desligada
 * - starting: ligada, mas o login ainda não foi checado ou a primeira leitura dos canais não voltou
 * - no-login: ligada e checada, sem conta conectada
 * - idle: conectada e lida, nenhum canal seguido no ar
 * - active: ao menos um player tocando
 */
export type LivesPhase = 'off' | 'starting' | 'no-login' | 'idle' | 'active';

export function platformPhase(lives: LivesView, cfg: LivesConfig, p: LivePlatform): LivesPhase {
  if (!cfg.platforms[p]?.enabled) return 'off';
  if (lives.today[p].activeSessions > 0 || lives.sessions.some((s) => s.platform === p)) return 'active';
  const auth = lives.auth[p];
  if (auth.checkedAt == null) return 'starting';
  if (!auth.connected) return 'no-login';
  if (lives.platforms[p].lastPollAt == null) return 'starting';
  return 'idle';
}

const ORDER: LivesPhase[] = ['active', 'starting', 'idle', 'no-login', 'off'];

/** Fase geral: a mais "viva" entre as plataformas. */
export function livesPhase(lives: LivesView, cfg: LivesConfig): LivesPhase {
  const phases = (['twitch', 'kick'] as const).map((p) => platformPhase(lives, cfg, p));
  return ORDER.find((ph) => phases.includes(ph)) ?? 'off';
}
