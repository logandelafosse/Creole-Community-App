// delete-account: the daily purge (K98). Cron calls it once a day.
// One run: record the run, read the accounts whose purge is due
// (api.due_purges: deletions past purge_at, age_ineligible accounts past their
// retention), and for each one, in this order:
//   1. revoke its Sign in with Apple token, while the auth user still exists;
//   2. delete everything under `<account_id>/` in the media and claims buckets;
//   3. call api.purge_account, which erases every module's rows and the auth
//      user in one transaction.
// The SQL purge is last because it is what takes the account off the due
// list: a step that fails stops that account, is reported, and the whole
// account is tried again by the next run (every step is idempotent). One
// account's failure never stops the others.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export const BUCKETS = ['media', 'claims'] as const;
export type Bucket = (typeof BUCKETS)[number];

/** revoked: Apple revoked the token; skipped: an Apple sign-in we could not revoke; none: no Apple sign-in. */
export type AppleOutcome = 'revoked' | 'skipped' | 'none';

export type Step = 'apple' | 'storage' | 'purge';

export interface PurgeFailure {
  account_id: string;
  step: Step;
  code: string;
}

/** Counts only: job_runs keeps them after the accounts are gone. */
export interface PurgeStats {
  due: number;
  purged: number;
  failed: number;
  /** Due accounts not started because the run ran out of time. */
  left: number;
  files: number;
  apple_revoked: number;
  apple_skipped: number;
}

export interface PurgeSummary extends PurgeStats {
  /** Accounts that failed are still due, so their ids may be returned. */
  failures: PurgeFailure[];
}

export interface DeleteAdapter {
  /** Milliseconds, for the run's time budget. */
  now(): number;
  startRun(): Promise<Result<number>>;
  due(): Promise<Result<string[]>>;
  revokeApple(account: string): Promise<Result<AppleOutcome>>;
  /** Deletes every object under `<account>/` in the bucket; returns how many. */
  removeFolder(bucket: Bucket, account: string): Promise<Result<number>>;
  purge(account: string): Promise<Result<null>>;
  /** Logs a failed account. */
  failed(failure: PurgeFailure): void;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: PurgeStats,
    error?: string,
  ): Promise<Result<null>>;
}

/** No account starts after this; an edge function may run about 150 seconds. */
export const RUN_BUDGET_MS = 100_000;

export function parse(body: unknown): Result<Record<string, never>> {
  if (body === null || (typeof body === 'object' && !Array.isArray(body))) return ok({});
  return err('invalid');
}

async function attempt<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch {
    return err('unknown');
  }
}

/** Runs the three steps for one account; the first failure stops it. */
async function purgeOne(
  account: string,
  adapter: DeleteAdapter,
  stats: PurgeStats,
): Promise<PurgeFailure | null> {
  const apple = await attempt(() => adapter.revokeApple(account));
  if (!apple.ok) return { account_id: account, step: 'apple', code: apple.code };

  let files = 0;
  for (const bucket of BUCKETS) {
    const removed = await attempt(() => adapter.removeFolder(bucket, account));
    if (!removed.ok) return { account_id: account, step: 'storage', code: removed.code };
    files += removed.value;
  }

  const purged = await attempt(() => adapter.purge(account));
  if (!purged.ok) return { account_id: account, step: 'purge', code: purged.code };

  stats.purged += 1;
  stats.files += files;
  if (apple.value === 'revoked') stats.apple_revoked += 1;
  if (apple.value === 'skipped') stats.apple_skipped += 1;
  return null;
}

export async function handle(
  _input: Record<string, never>,
  adapter: DeleteAdapter,
): Promise<Result<PurgeSummary>> {
  const started = adapter.now();
  const run = await adapter.startRun();
  if (!run.ok) return run;

  const stats: PurgeStats = {
    due: 0,
    purged: 0,
    failed: 0,
    left: 0,
    files: 0,
    apple_revoked: 0,
    apple_skipped: 0,
  };
  const due = await adapter.due();
  if (!due.ok) {
    await adapter.finishRun(run.value, 'failed', stats, `due:${due.code}`);
    return due;
  }
  stats.due = due.value.length;

  const failures: PurgeFailure[] = [];
  for (const [i, account] of due.value.entries()) {
    if (adapter.now() - started >= RUN_BUDGET_MS) {
      stats.left = due.value.length - i;
      break;
    }
    const failure = await purgeOne(account, adapter, stats);
    if (failure) {
      failures.push(failure);
      stats.failed += 1;
      adapter.failed(failure);
    }
  }

  await adapter.finishRun(
    run.value,
    failures.length > 0 ? 'failed' : 'ok',
    stats,
    failures.length > 0 ? `${failures.length} account(s) failed` : undefined,
  );
  return ok({ ...stats, failures });
}

export const spec: FunctionSpec<Record<string, never>, PurgeSummary, DeleteAdapter> = {
  name: 'delete-account',
  callers: ['cron', 'service'],
  parse,
  handle,
};
