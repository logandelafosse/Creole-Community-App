// photo-backup: keeps a copy of members' photos outside Supabase, whose own daily backup
// leaves files out. Cron calls it once a day. One run: record the run, copy the photos
// that have no copy yet, delete the copies whose photo has been gone for
// media.backup_keep_days, then ask the database what is late or gone. The run is `failed`,
// so an alert goes out, when a copy or a delete failed, or media.backup_state() counts
// anything late, missing or lost.
//
// With {"restore": true} it looks for the file of every photo that has a copy, puts back
// those that are gone, and records no run. What it doesn't finish, the next call goes on
// with, until `left` is 0.
//
// Off until its secrets are set (docs/runbook/photo-backup.md): the run is `ok`, `off`. Once
// there are copies, `off` is a failure: nothing would delete them.
// The database decides which files; nothing here chooses.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

/** A file in Storage. The copy has the name <bucket>/<name>. */
export interface PhotoFile {
  bucket: 'media' | 'posts';
  name: string;
}

/** media.backup_state(), which says what each counts. */
export interface State {
  copies: number;
  overdue: number;
  stale: number;
  missing: number;
  lost: number;
  unchecked: number;
}

/** Any of these above 0 fails the run. */
const LATE_OR_GONE = ['overdue', 'stale', 'missing', 'lost'] as const;

export interface BackupStats extends Pick<State, (typeof LATE_OR_GONE)[number]> {
  off: boolean;
  copied: number;
  removed: number;
  failed: number;
}

export interface RestoreStats {
  /** Files looked for, and there now. */
  checked: number;
  /** Of those, the ones put back. */
  restored: number;
  failed: number;
  /** Files still to look for. */
  left: number;
}

/** What became of a batch: the files done, and the code of a failure if any wasn't. */
export interface Batch {
  done: PhotoFile[];
  code: string | null;
  /** For a restore: how many of `done` were gone and are back. */
  restored?: number;
}

export interface BackupAdapter {
  /** False while neither secret is set. */
  on: boolean;
  now(): number;
  startRun(): Promise<Result<number>>;
  /** Signs in, and checks that the key opens one private bucket, the one the copies are in. */
  open(): Promise<Result<null>>;
  claim(): Promise<Result<PhotoFile[]>>;
  copy(files: PhotoFile[]): Promise<Batch>;
  markCopied(files: PhotoFile[]): Promise<Result<number>>;
  expired(): Promise<Result<PhotoFile[]>>;
  remove(files: PhotoFile[]): Promise<Batch>;
  forget(files: PhotoFile[]): Promise<Result<number>>;
  state(): Promise<Result<State>>;
  unchecked(): Promise<Result<PhotoFile[]>>;
  restore(files: PhotoFile[]): Promise<Batch>;
  markChecked(files: PhotoFile[]): Promise<Result<number>>;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: BackupStats,
    error?: string,
  ): Promise<Result<null>>;
}

export interface BackupInput {
  restore: boolean;
}

/** Files between two notes to the database, so a run that dies loses little. */
export const BATCH = 20;
/** No new batch after this long; an edge function may run about 150 seconds. */
export const BUDGET_MS = 75_000;
/** Codes the next file would meet too, so work stops at once. */
const STOPS = new Set(['cap_exceeded', 'provider_config']);
export const stops = (code: string) => STOPS.has(code);
/** Codes that say nothing about the next file, however many files they meet. */
const ONE_FILE = new Set(['photo_gone', 'copy_damaged', 'http_404']);

export function parse(body: unknown): Result<BackupInput> {
  if (body === null) return ok({ restore: false });
  if (typeof body !== 'object' || Array.isArray(body)) return err('invalid');
  const restore = (body as { restore?: unknown }).restore ?? false;
  return typeof restore === 'boolean' ? ok({ restore }) : err('invalid');
}

interface Tally {
  done: number;
  failed: number;
  code: string | null;
}

/** Works through the files in batches until the time is up or the provider lets us down. */
async function each(
  files: PhotoFile[],
  adapter: BackupAdapter,
  until: number,
  act: (batch: PhotoFile[]) => Promise<Batch>,
  record: (done: PhotoFile[]) => Promise<Result<number>>,
): Promise<Tally> {
  const tally: Tally = { done: 0, failed: 0, code: null };
  for (let at = 0; at < files.length && adapter.now() < until; at += BATCH) {
    const batch = files.slice(at, at + BATCH);
    const { done, code } = await act(batch);
    let kept = done.length;
    // A batch with nothing done is an outage, unless those files are simply gone.
    let stop = code !== null && (stops(code) || (kept === 0 && !ONE_FILE.has(code)));
    if (code && (!tally.code || tally.code === 'photo_gone')) tally.code = code;
    if (kept > 0) {
      const recorded = await record(done);
      if (!recorded.ok) {
        // Copied or deleted, but not noted: the next run does it again.
        kept = 0;
        stop = true;
        tally.code = recorded.code;
      }
    }
    tally.done += kept;
    tally.failed += batch.length - kept;
    if (stop) break;
  }
  return tally;
}

async function restore(adapter: BackupAdapter): Promise<Result<RestoreStats>> {
  if (!adapter.on) return err('not_configured');
  const until = adapter.now() + BUDGET_MS;
  const opened = await adapter.open();
  if (!opened.ok) return opened;
  const files = await adapter.unchecked();
  if (!files.ok) return files;
  let restored = 0;
  const looked = await each(
    files.value,
    adapter,
    until,
    async (batch) => {
      const result = await adapter.restore(batch);
      restored += result.restored ?? 0;
      return result;
    },
    (done) => adapter.markChecked(done),
  );
  const state = await adapter.state();
  if (!state.ok) return state;
  return ok({
    checked: looked.done,
    restored,
    failed: looked.failed,
    left: state.value.unchecked,
  });
}

async function backUp(adapter: BackupAdapter): Promise<Result<BackupStats>> {
  const start = adapter.now();
  const run = await adapter.startRun();
  if (!run.ok) return run;
  const stats: BackupStats = {
    off: !adapter.on,
    copied: 0,
    removed: 0,
    failed: 0,
    overdue: 0,
    stale: 0,
    missing: 0,
    lost: 0,
  };
  const stopped = async (step: string, code: string): Promise<Result<never>> => {
    await adapter.finishRun(run.value, 'failed', stats, `${step}:${code}`);
    return err(code);
  };
  if (!adapter.on) {
    const state = await adapter.state();
    if (!state.ok) return await stopped('state', state.code);
    if (state.value.copies > 0) return await stopped('open', 'not_configured');
    const done = await adapter.finishRun(run.value, 'ok', stats);
    return done.ok ? ok(stats) : done;
  }

  const opened = await adapter.open();
  if (!opened.ok) return await stopped('open', opened.code);

  const errors: string[] = [];
  // Deletes first, in up to half the time: erasing on time is a promise to members.
  const old = await adapter.expired();
  if (!old.ok) return await stopped('expired', old.code);
  const removed = await each(
    old.value,
    adapter,
    start + BUDGET_MS / 2,
    (batch) => adapter.remove(batch),
    (done) => adapter.forget(done),
  );
  stats.removed = removed.done;
  if (removed.code) errors.push(`remove:${removed.code}`);

  const fresh = await adapter.claim();
  if (!fresh.ok) return await stopped('claim', fresh.code);
  const copied = await each(
    fresh.value,
    adapter,
    start + BUDGET_MS,
    (batch) => adapter.copy(batch),
    (done) => adapter.markCopied(done),
  );
  stats.copied = copied.done;
  stats.failed = removed.failed + copied.failed;
  if (copied.code) errors.push(`copy:${copied.code}`);

  const state = await adapter.state();
  if (!state.ok) return await stopped('state', state.code);
  for (const what of LATE_OR_GONE) {
    stats[what] = state.value[what];
    if (stats[what] > 0) errors.push(what);
  }

  const done = await adapter.finishRun(
    run.value,
    errors.length > 0 ? 'failed' : 'ok',
    stats,
    errors.length > 0 ? errors.join(',') : undefined,
  );
  return done.ok ? ok(stats) : done;
}

export function handle(
  input: BackupInput,
  adapter: BackupAdapter,
): Promise<Result<BackupStats | RestoreStats>> {
  return input.restore ? restore(adapter) : backUp(adapter);
}

export const spec: FunctionSpec<BackupInput, BackupStats | RestoreStats, BackupAdapter> = {
  name: 'photo-backup',
  callers: ['cron', 'service'],
  parse,
  handle,
};
