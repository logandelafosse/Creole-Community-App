// Every kernel call returns a Result instead of throwing. `code` is a stable
// string that doubles as the i18n key `errors.<code>`.

export type Result<T> =
  { ok: true; value: T } | { ok: false; code: string; params?: Record<string, unknown> };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T = never>(code: string, params?: Record<string, unknown>): Result<T> {
  return params ? { ok: false, code, params } : { ok: false, code };
}

/** Shape of a PostgREST / Postgres error as supabase-js reports it. */
export type DbError = {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
};

/**
 * RPCs report a domain failure with `raise exception 'kv:<code>'`, for example
 * `kv:rules_not_accepted`. Anything else maps from its Postgres or PostgREST code.
 */
const REASON = /^kv:([a-z][a-z0-9_]*)$/;

const BY_CODE: Record<string, string> = {
  '42501': 'forbidden',
  '23505': 'conflict',
  '23503': 'not_found',
  '23502': 'invalid',
  '23514': 'invalid',
  '22001': 'invalid',
  '22P02': 'invalid',
  '22023': 'invalid',
  '57014': 'timeout',
  '40001': 'retry',
  '40P01': 'retry',
  PGRST116: 'not_found',
  PGRST202: 'not_found',
  PGRST205: 'not_found',
  PGRST301: 'unauthenticated',
  PGRST302: 'unauthenticated',
  PGRST303: 'unauthenticated',
};

export function errorCode(error: DbError | null | undefined): string {
  if (!error) return 'unknown';
  const reason = REASON.exec((error.message ?? '').trim());
  if (reason?.[1]) return reason[1];
  const mapped = error.code ? BY_CODE[error.code] : undefined;
  if (mapped) return mapped;
  if (error.code?.startsWith('22')) return 'invalid';
  // supabase-js reports a failed fetch as an error with no code: "TypeError: ...".
  if (!error.code) {
    const message = error.message ?? '';
    if (message.startsWith('AbortError:')) return 'timeout';
    if (/^(TypeError|FetchError):/.test(message)) return 'network';
  }
  return 'unknown';
}

/** A thrown value (network failure, abort) as a Result code. */
export function thrownCode(thrown: unknown): string {
  if (thrown instanceof Error && thrown.name === 'AbortError') return 'timeout';
  if (thrown instanceof TypeError) return 'network';
  return 'unknown';
}
