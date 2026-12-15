/** How well a member knows Kouri-Vini. */
export const KV_LEVELS = ['learning', 'conversational', 'fluent', 'native'] as const;
export type KvLevel = (typeof KV_LEVELS)[number];
