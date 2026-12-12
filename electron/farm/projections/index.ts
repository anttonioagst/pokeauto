// F5 · projeções puras. F6 injeta `netForLot` de F4 e os DTOs de F1; nada aqui executa ação.
export { projectDrops, projectDropsDetailed } from './drops';
export type { DropProjectionF5, ProjectDropsInputF5, StoneFacts } from './drops';
export { BRONZE_BOSS_TOKEN_ID, bossEditionKey, compareBoss, compareBossDetailed } from './boss';
export type { BossObservationF5, BossOdds, BossOddsEntry, BossPrizeKind, BossPrizeLine, BossScenarioF5, CompareBossInputF5 } from './boss';
export { F5_MAX_PRICE_AGE_MS, F5_MIN_PRICE_SALES, F5_VERSION, judgePrice } from './common';
