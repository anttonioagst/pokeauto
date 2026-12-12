// F6 · Runtime integration of the farm reading (entry point for runtime.ts, main.ts and store.ts).
export { AccountFarm, FARM_PERSIST_MS, FARM_VIEW_MS, FARM_VIEW_SUMMARIES, fitView, summarize, type AccountFarmDeps, type FarmWireSource } from './account-farm';
export { DEFAULT_BOSS_LOTS, EMPTY_EXTRAS, buildFarmExtras, openSegment, type FarmExtras, type FarmExtrasInput } from './extras';
export { cleanContext, cleanReading, cleanSegment, fitHistory, historyBytes, sanitizeFarmHistory } from './history';
export { checkResetArgs, isAccountId, isAutopilotMode, isVisitId, mergeAutopilotPatch, normalizeStoredAutopilot, resetError } from './ipc';
export { FarmMarketQueries, runtimePriceBook, type ReplyVerdict, type RuntimePriceSources } from './market';
