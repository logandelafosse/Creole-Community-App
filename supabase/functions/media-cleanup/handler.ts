// media-cleanup: removes photos that nothing uses. Cron calls it once a day.
// One run: record the run, list uploads older than the grace period that no
// profile, post, group or feedback item refers to, delete their files from
// Storage, then forget the records whose files are gone. A failed delete
// leaves the record, so the next run tries again. It then removes uploads that
// were never registered (no media record, older than the grace period) by
// name, whatever their shape; one that fails to delete is listed again next
// run. The objects of another shape still left are counted.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface Orphan {
  media_id: string;
  bucket: 'media' | 'claims' | 'posts' | 'feedback';
  /** Folder of the files: <account>/<media id>. */
  path: string;
}

/** A Storage object nobody registered. */
export interface Upload {
  bucket: Orphan['bucket'];
  name: string;
}

export interface CleanupStats {
  found: number;
  removed: number;
  failed: number;
  unregistered_found: number;
  unregistered_removed: number;
  /** Old objects that are not <account>/<media id>/..., left after this run. */
  unrecognised: number;
}

/** Orphans or names per Storage `remove` call; an orphan has up to 3 files, and Storage caps a call at 1000. */
const REMOVE_BATCH = 100;

export interface CleanupAdapter {
  startRun(): Promise<Result<number>>;
  orphans(): Promise<Result<Orphan[]>>;
  removeFiles(bucket: Orphan['bucket'], files: string[]): Promise<Result<null>>;
  unregistered(): Promise<Result<Upload[]>>;
  unrecognised(): Promise<Result<number>>;
  forget(ids: string[]): Promise<Result<number>>;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: CleanupStats,
    error?: string,
  ): Promise<Result<null>>;
}

/**
 * File names under each upload's folder, by bucket. Photos in `media` and `posts` have
 * no full.jpg since 0088, but older ones do; Storage ignores a name that isn't there.
 */
export const FILES: Readonly<Record<Orphan['bucket'], readonly string[]>> = {
  media: ['thumb.jpg', 'feed.jpg', 'full.jpg'],
  claims: ['full.jpg'],
  posts: ['thumb.jpg', 'feed.jpg', 'full.jpg'],
  feedback: ['full.jpg'],
};

export function filesOf(orphan: Orphan): string[] {
  return FILES[orphan.bucket].map((file) => `${orphan.path}/${file}`);
}

export function parse(body: unknown): Result<Record<string, never>> {
  if (body === null || (typeof body === 'object' && !Array.isArray(body))) {
    return ok({});
  }
  return err('invalid');
}

export async function handle(
  _input: Record<string, never>,
  adapter: CleanupAdapter,
): Promise<Result<CleanupStats>> {
  const run = await adapter.startRun();
  if (!run.ok) return run;

  const stats: CleanupStats = {
    found: 0,
    removed: 0,
    failed: 0,
    unregistered_found: 0,
    unregistered_removed: 0,
    unrecognised: 0,
  };
  const found = await adapter.orphans();
  if (!found.ok) {
    await adapter.finishRun(run.value, 'failed', stats, `orphans:${found.code}`);
    return found;
  }
  stats.found = found.value.length;

  const gone: string[] = [];
  for (const bucket of ['media', 'claims', 'posts', 'feedback'] as const) {
    const all = found.value.filter((o) => o.bucket === bucket);
    for (let at = 0; at < all.length; at += REMOVE_BATCH) {
      const batch = all.slice(at, at + REMOVE_BATCH);
      let removed: Result<null>;
      try {
        removed = await adapter.removeFiles(bucket, batch.flatMap(filesOf));
      } catch {
        removed = err('unknown');
      }
      if (removed.ok) gone.push(...batch.map((o) => o.media_id));
      else stats.failed += batch.length;
    }
  }

  if (gone.length > 0) {
    const forgotten = await adapter.forget(gone);
    if (!forgotten.ok) {
      // The files are gone; the records come back as orphans and are retried.
      await adapter.finishRun(run.value, 'failed', stats, `forget:${forgotten.code}`);
      return forgotten;
    }
    stats.removed = forgotten.value;
  }

  const lost = await adapter.unregistered();
  if (!lost.ok) {
    await adapter.finishRun(run.value, 'failed', stats, `unregistered:${lost.code}`);
    return lost;
  }
  stats.unregistered_found = lost.value.length;
  for (const bucket of ['media', 'claims', 'posts', 'feedback'] as const) {
    const names = lost.value.filter((u) => u.bucket === bucket).map((u) => u.name);
    for (let at = 0; at < names.length; at += REMOVE_BATCH) {
      const batch = names.slice(at, at + REMOVE_BATCH);
      let removed: Result<null>;
      try {
        removed = await adapter.removeFiles(bucket, batch);
      } catch {
        removed = err('unknown');
      }
      if (removed.ok) stats.unregistered_removed += batch.length;
      else stats.failed += batch.length;
    }
  }

  const odd = await adapter.unrecognised();
  if (!odd.ok) {
    await adapter.finishRun(run.value, 'failed', stats, `unrecognised:${odd.code}`);
    return odd;
  }
  stats.unrecognised = odd.value;

  await adapter.finishRun(run.value, stats.failed > 0 ? 'failed' : 'ok', stats);
  return ok(stats);
}

export const spec: FunctionSpec<Record<string, never>, CleanupStats, CleanupAdapter> = {
  name: 'media-cleanup',
  callers: ['cron', 'service'],
  parse,
  handle,
};
