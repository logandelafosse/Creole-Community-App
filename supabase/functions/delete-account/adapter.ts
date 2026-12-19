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

/** api.apple_refresh_token: the stored token, and whether the retries are over. */
export interface StoredToken {
  token: string | null;
  /** identity.apple_revoke_retry_days have passed since the account's purge_at. */
  giveUp: boolean;
}

/** The stored Apple token (api.apple_refresh_token), and Apple's revoke call. */
export interface AppleTokens {
  read(account: string): Promise<Result<StoredToken>>;
  /** Null unless every Apple secret is set: then nothing is sent to Apple. */
  revoke: ((refreshToken: string) => Promise<Result<null>>) | null;
}

/**
 * Sign in with Apple revocation. The apple-token function stored Apple's
 * refresh token at sign-in (iOS); it is revoked here, before the purge
 * deletes it. Outcomes: revoked; skipped (an Apple sign-in with no stored
 * token); none (no Apple sign-in). Any failure to revoke a stored token (Apple
 * down or refusing, a wrong key, the Apple secrets unset) fails the account,
 * which the next run retries with the token still stored, until
 * identity.apple_revoke_retry_days after its purge_at; after that the outcome
 * is failed: logged at error level with the code, and the purge goes on.
 */
export function makeAppleRevoker(getUser: GetUser, log: Logger, tokens: AppleTokens): RevokeApple {
  return async (account) => {
    try {
      const stored = await tokens.read(account);
      if (!stored.ok) return err(stored.code);
      const { token, giveUp } = stored.value;
      if (token !== null) {
        const done = tokens.revoke
          ? await tokens.revoke(token)
          : err<null>('provider_config', { reason: 'not_configured' });
        if (done.ok) return ok('revoked');
        const fields = { account_id: account, code: done.code, ...done.params };
        if (giveUp) {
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

type TokenRow = { refresh_token: string | null; give_up: boolean | null };

/** AppleTokens over the RPC and Apple's endpoint. */
export function appleTokens(
  call: RpcCall,
  config: AppleConfig | null,
  fetchFn: typeof fetch,
  now: () => number = Date.now,
): AppleTokens {
  return {
    read: async (account) => {
      const rows = await callRpc<TokenRow[] | null>(call, 'apple_refresh_token', { account });
      if (!rows.ok) return rows;
      const row = rows.value?.[0];
      return ok({ token: row?.refresh_token ?? null, giveUp: row?.give_up === true });
    },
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
