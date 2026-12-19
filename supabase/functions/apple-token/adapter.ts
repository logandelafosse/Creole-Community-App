// Outside calls for apple-token: the Auth admin API (the caller's identities),
// Apple's token endpoint, and the RPCs api.admit_apple_token and
// api.store_apple_token.

import { type AppleConfig, exchangeCode } from '../_shared/apple.ts';
import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok } from '../_shared/result.ts';
import type { AppleTokenAdapter } from './handler.ts';

/** The auth user's sign-in identities; Supabase's `auth.admin.getUserById`. */
export type GetUser = (id: string) => PromiseLike<{
  data: { user: { identities?: Array<{ provider: string }> | null } | null };
  error: { status?: number; message?: string } | null;
}>;

export function makeAdapter(
  config: AppleConfig | null,
  fetchFn: typeof fetch,
  call: RpcCall,
  getUser: GetUser,
  log: Logger,
  now: () => number = Date.now,
): AppleTokenAdapter {
  return {
    configured: config !== null,
    hasAppleIdentity: async (account) => {
      try {
        const { data, error } = await getUser(account);
        if (error) return error.status === 404 ? ok(false) : err('provider_unavailable');
        return ok((data.user?.identities ?? []).some((i) => i.provider === 'apple'));
      } catch {
        return err('network');
      }
    },
    admit: async (account) => {
      const done = await callRpc<boolean>(call, 'admit_apple_token', { account });
      if (!done.ok) return done;
      if (done.value !== true) log('warn', 'apple_token_limited', { account_id: account });
      return ok(done.value === true);
    },
    exchange: async (code) => {
      if (!config) return err('provider_config');
      const res = await exchangeCode(fetchFn, config, code, Math.floor(now() / 1000));
      if (!res.ok) {
        // The code, status and Apple's error word only; never the code or a token.
        log(res.code === 'provider_config' ? 'error' : 'warn', 'apple_exchange_failed', {
          code: res.code,
          ...res.params,
        });
      }
      return res;
    },
    store: async (account, refreshToken) => {
      const done = await callRpc<null>(call, 'store_apple_token', {
        account,
        refresh_token: refreshToken,
      });
      if (!done.ok) log('warn', 'apple_token_not_stored', { account_id: account, code: done.code });
      return done.ok ? ok(null) : done;
    },
  };
}
