// Checks shared by the request parsers and the feed reader.

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : fallback;

export const isLink = (s: string | undefined): s is string =>
  s !== undefined && /^https?:\/\/\S+$/i.test(s) && s.length <= 2048;

export const isHttps = (s: string) => isLink(s) && /^https:\/\//i.test(s);

const VALIDATOR_MAX = 255;

/** An ETag or Last-Modified that can be kept and sent back as a header, else undefined. */
export const validatorOf = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length <= VALIDATOR_MAX && /^[\x21-\x7e][\x20-\x7e]*$/.test(v)
    ? v
    : undefined;
