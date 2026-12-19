// Outside calls for delete-account: the purge and job RPCs, Storage, the
// Auth admin API and Apple's revoke endpoint (for Sign in with Apple).

import { type AppleConfig, revokeToken } from '../_shared/apple.ts';
import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { AppleOutcome, DeleteAdapter, PurgeStats } from './handler.ts';

/** One level of a Storage folder; Supabase Storage's `list`. A folder has no id. */
export type ListFiles = (
  bucket: string,
  prefix: string,
  offset: number,
) => PromiseLike<{
  data: Array<{ name: string; id: string | null }> | null;
  error: { message?: string } | null;
}>;

/** Deletes files from one bucket; Supabase Storage's `remove`. */
export type RemoveFiles = (
  bucket: string,
  files: string[],
) => PromiseLike<{ error: { message?: string } | null }>;

/** The auth user's sign-in identities; Supabase's `auth.admin.getUserById`. */
export type GetUser = (id: string) => PromiseLike<{
  data: { user: { identities?: Array<{ provider: string }> | null } | null };
  error: { status?: number; message?: string } | null;
}>;

export type RevokeApple = (account: string) => Promise<Result<AppleOutcome>>;

/** Page size of `list`, and the most files one `remove` takes. */
export const PAGE = 1000;
/** The upload policy checks only the first folder, so every level is searched;
 * deeper than this, the account fails with `storage` rather than being skipped. */
export const MAX_DEPTH = 32;

class StorageFailed extends Error {}

async function filesUnder(list: ListFiles, bucket: string, prefix: string, depth: number) {
  if (depth > MAX_DEPTH) throw new StorageFailed();
  const files: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await list(bucket, prefix, offset);
    if (error || !data) throw new StorageFailed();
    for (const item of data) {
      const path = `${prefix}/${item.name}`;
      if (item.id !== null) files.push(path);
      else files.push(...(await filesUnder(list, bucket, path, depth + 1)));
    }
    if (data.length < PAGE) return files;
  }
}

/** The stored Apple token (api.apple_refresh_token), and Apple's revoke call. */
export interface AppleTokens {
  read(account: string): Promise<Result<string | null>>;
  /** Null unless every Apple secret is set: then nothing is sent to Apple. */
  revoke: ((refreshToken: string) => Promise<Result<null>>) | null;
}

/** Apple refused this request for good: retrying would not help, so the purge goes on. */
const REFUSED = 'provider_refused';

/**
 * Sign in with Apple revocation. The apple-token function stored Apple's
 * refresh token at sign-in (iOS); it is revoked here, before the purge
 * deletes it. Outcomes: revoked; failed (Apple refused the request: logged
 * at error level, the purge goes on); skipped (an Apple sign-in with no
 * stored token, or no Apple secrets); none (no Apple sign-in). An outage or a
 * wrong key (provider_config) fails the account, which the next run retries
 * with the token still stored.
 */
export function makeAppleRevoker(getUser: GetUser, log: Logger, tokens: AppleTokens): RevokeApple {
  return async (account) => {
    try {
      const stored = await tokens.read(account);
      if (!stored.ok) return err(stored.code);
      if (stored.value !== null) {
        if (!tokens.revoke) {
          log('warn', 'apple_revoke_skipped', { account_id: account, reason: 'not_configured' });
          return ok('skipped');
        }
        const done = await tokens.revoke(stored.value);
        if (done.ok) return ok('revoked');
        const fields = { account_id: account, code: done.code, ...done.params };
        if (done.code === REFUSED) {
          log('error', 'apple_revoke_failed', fields);
          return ok('failed');
        }
        log('warn', 'apple_revoke_retry', fields);
        return err(done.code);
      }
      const { data, error } = await getUser(account);
      if (error) return error.status === 404 ? ok('none') : err('provider_unavailable');
      const apple = (data.user?.identities ?? []).some((i) => i.provider === 'apple');
      if (!apple) return ok('none');
      log('warn', 'apple_revoke_skipped', { account_id: account, reason: 'no_stored_token' });
      return ok('skipped');
    } catch {
      return err('network');
    }
  };
}

/** AppleTokens over the RPC and Apple's endpoint. */
export function appleTokens(
  call: RpcCall,
  config: AppleConfig | null,
  fetchFn: typeof fetch,
  now: () => number = Date.now,
): AppleTokens {
  return {
    read: (account) => callRpc<string | null>(call, 'apple_refresh_token', { account }),
    revoke: config
      ? (token) => revokeToken(fetchFn, config, token, Math.floor(now() / 1000))
      : null,
  };
}

export function makeAdapter(
  call: RpcCall,
  list: ListFiles,
  remove: RemoveFiles,
  revokeApple: RevokeApple,
  log: Logger,
): DeleteAdapter {
  return {
    now: () => Date.now(),
    startRun: () => callRpc<number>(call, 'job_start', { job: 'delete-account' }),
    due: async () => {
      const rows = await callRpc<Array<{ account_id: string }> | null>(call, 'due_purges', {});
      return rows.ok ? ok((rows.value ?? []).map((r) => r.account_id)) : rows;
    },
    revokeApple,
    removeFolder: async (bucket, account) => {
      try {
        const files = await filesUnder(list, bucket, account, 0);
        for (let i = 0; i < files.length; i += PAGE) {
          const { error } = await remove(bucket, files.slice(i, i + PAGE));
          if (error) throw new StorageFailed();
        }
        return ok(files.length);
      } catch (e) {
        if (!(e instanceof StorageFailed)) return err('network');
        log('warn', 'storage_remove_failed', { bucket, account_id: account });
        return err('storage');
      }
    },
    purge: async (account) => {
      const done = await callRpc<null>(call, 'purge_account', { account });
      return done.ok ? ok(null) : done;
    },
    failed: (failure) => log('warn', 'account_failed', { ...failure }),
    finishRun: async (runId, status, stats: PurgeStats, error?: string) => {
      const done = await callRpc<null>(call, 'job_finish', {
        run_id: runId,
        status,
        stats,
        error: error ?? null,
      });
      if (!done.ok) log('error', 'run_not_recorded', { run_id: runId, code: done.code });
      return done.ok ? ok(null) : done;
    },
  };
}
