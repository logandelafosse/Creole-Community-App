// Outside calls for apple-token: Apple's token endpoint and the one RPC.

import { type AppleConfig, exchangeCode } from '../_shared/apple.ts';
import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok } from '../_shared/result.ts';
import type { AppleTokenAdapter } from './handler.ts';

export function makeAdapter(
  config: AppleConfig | null,
  fetchFn: typeof fetch,
  call: RpcCall,
  log: Logger,
  now: () => number = Date.now,
): AppleTokenAdapter {
  return {
    configured: config !== null,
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
