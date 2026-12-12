export const OFFICIAL_ACTION = 'A Twitch pediu verificação de integridade. Use a interface oficial da Twitch antes de retomar.';
export class RedemptionDenied extends Error {}

/** Inspect only error fields, never arbitrary reward or channel text. */
export function integrityDenied(body: unknown): boolean {
  if (Array.isArray(body)) return body.some(integrityDenied);
  if (!body || typeof body !== 'object') return false;
  const o = body as Record<string, unknown>;
  return !!(o.extensions as { challenge?: unknown })?.challenge
    || [o.message, o.code].some(v => typeof v === 'string' && /integrity/i.test(v))
    || [o.errors, o.error, o.extensions, o.data, o.claimCommunityPoints, o.redeemCommunityPointsCustomReward].some(integrityDenied);
}
