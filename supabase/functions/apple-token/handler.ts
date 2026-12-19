// apple-token: keeps the Sign in with Apple refresh token, so that deleting
// the account can revoke it (App Store guideline 5.1.1(v)). The app calls it
// once after a Sign in with Apple on iOS, as the member just signed in, with
// Apple's one-time authorization code. The adapter exchanges the code at
// Apple and stores the refresh token with api.store_apple_token (service
// only). Without the Apple secrets nothing is sent and the outcome is
// `skipped`. Before Apple is called, a caller with no Apple identity is
// refused (`forbidden`), and so is a second try within
// identity.apple_token_min_seconds (`rate_limited`, api.admit_apple_token), so
// no member can use the function to send Apple strings with the app's secret.
// The app ignores every answer: a failure never stops a sign-in.
// The code and the token never appear in a response or a log.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface AppleTokenInput {
  code: string;
}

export type AppleTokenOutcome = 'stored' | 'skipped';

export interface AppleTokenAdapter {
  /** False unless every Apple secret is set; then nothing is sent to Apple. */
  configured: boolean;
  /** Whether the auth user has an `apple` identity (Auth admin getUserById). */
  hasAppleIdentity(account: string): Promise<Result<boolean>>;
  /** api.admit_apple_token: false within identity.apple_token_min_seconds of the last try. */
  admit(account: string): Promise<Result<boolean>>;
  /** Apple's refresh token for the code. */
  exchange(code: string): Promise<Result<string>>;
  /** api.store_apple_token: the account's newest token. */
  store(account: string, refreshToken: string): Promise<Result<null>>;
}

/** Apple's codes are short; anything longer or with spaces is not one. */
export const MAX_CODE_LENGTH = 1024;

export function parse(body: unknown): Result<AppleTokenInput> {
  const code = (body as { code?: unknown } | null)?.code;
  if (
    typeof body !== 'object' ||
    Array.isArray(body) ||
    typeof code !== 'string' ||
    code.length > MAX_CODE_LENGTH ||
    !/^[\x21-\x7e]+$/.test(code)
  ) {
    return err('invalid');
  }
  return ok({ code });
}

export const spec: FunctionSpec<
  AppleTokenInput,
  { outcome: AppleTokenOutcome },
  AppleTokenAdapter
> = {
  name: 'apple-token',
  callers: ['member'],
  parse,
  handle: async (input, adapter, caller) => {
    if (caller.kind !== 'member') return err('forbidden');
    if (!adapter.configured) return ok({ outcome: 'skipped' });
    const apple = await adapter.hasAppleIdentity(caller.accountId);
    if (!apple.ok) return err(apple.code);
    if (!apple.value) return err('forbidden');
    const admitted = await adapter.admit(caller.accountId);
    if (!admitted.ok) return err(admitted.code);
    if (!admitted.value) return err('rate_limited');
    const token = await adapter.exchange(input.code);
    if (!token.ok) return err(token.code);
    const stored = await adapter.store(caller.accountId, token.value);
    return stored.ok ? ok({ outcome: 'stored' }) : err(stored.code);
  },
};
