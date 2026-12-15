// Caller check. Every function names the callers it accepts, and `serve` refuses
// anyone else before the handler runs. Functions are deployed with JWT
// verification off at the gateway (cron calls carry no JWT), so this check is
// the only gate.
//
// Kinds:
// - cron:    the `x-kv-cron-secret` header equals the KV_CRON_SECRET function secret.
// - service: the bearer token equals the service-role key.
// - member:  the bearer token is a signed-in member's JWT (checked by Supabase Auth).

import { err, ok, type Result } from './result.ts';

export type CallerKind = 'cron' | 'service' | 'member';

export const CALLER_KINDS: readonly CallerKind[] = ['cron', 'service', 'member'];

export const CRON_HEADER = 'x-kv-cron-secret';

export type Caller = { kind: 'cron' } | { kind: 'service' } | { kind: 'member'; accountId: string };

export interface CallerDeps {
  cronSecret: string | undefined;
  serviceKey: string | undefined;
  /** Returns the account id for a valid member JWT, or null. */
  verifyMember(token: string): Promise<string | null>;
}

/** Compares two strings in time that depends only on their lengths. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function bearer(headers: Headers): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(headers.get('authorization') ?? '');
  return m?.[1] ?? null;
}

export async function checkCaller(
  headers: Headers,
  allowed: readonly CallerKind[],
  deps: CallerDeps,
): Promise<Result<Caller>> {
  if (allowed.length === 0) return err('forbidden');

  const cron = headers.get(CRON_HEADER);
  if (cron !== null) {
    if (!allowed.includes('cron') || !deps.cronSecret) return err('forbidden');
    return sameSecret(cron, deps.cronSecret) ? ok({ kind: 'cron' }) : err('unauthenticated');
  }

  const token = bearer(headers);
  if (token === null) return err('unauthenticated');

  if (deps.serviceKey && sameSecret(token, deps.serviceKey)) {
    return allowed.includes('service') ? ok({ kind: 'service' }) : err('forbidden');
  }

  if (allowed.includes('member')) {
    const accountId = await deps.verifyMember(token);
    if (accountId) return ok({ kind: 'member', accountId });
  }
  return err('unauthenticated');
}
