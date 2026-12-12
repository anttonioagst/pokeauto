// Medição por visita (F2). Ponto de entrada para F6.
export { AccountFarmRecorder, contextKey, createFarmRecorder, type FarmRecorderOptions } from './recorder';
export { FarmNormalizer, batchFromWire, readContext } from './normalize';
export { FarmTrail, attachTrail, type TrailListener, type TrailOrigin } from './trail';
export { compareSegments, divergence } from './compare';
export * from './events';
