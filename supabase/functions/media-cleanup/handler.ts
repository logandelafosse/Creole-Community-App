// media-cleanup: removes photos that nothing uses. Cron calls it once a day.
// One run: record the run, list uploads older than the grace period that no
// profile, post or group refers to, delete their files from Storage, then
// forget the records whose files are gone. A failed delete leaves the record,
// so the next run tries again.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface Orphan {
  media_id: string;
  bucket: 'media' | 'claims' | 'posts';
  /** Folder of the files: <account>/<media id>. */
  path: string;
}

export interface CleanupStats {
  found: number;
  removed: number;
  failed: number;
}

export interface CleanupAdapter {
  startRun(): Promise<Result<number>>;
  orphans(): Promise<Result<Orphan[]>>;
  removeFiles(bucket: Orphan['bucket'], files: string[]): Promise<Result<null>>;
  forget(ids: string[]): Promise<Result<number>>;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: CleanupStats,
    error?: string,
  ): Promise<Result<null>>;
}

/** File names under each upload's folder, by bucket. */
export const FILES: Readonly<Record<Orphan['bucket'], readonly string[]>> = {
  media: ['thumb.jpg', 'feed.jpg', 'full.jpg'],
  claims: ['full.jpg'],
  posts: ['thumb.jpg', 'feed.jpg', 'full.jpg'],
};

export function filesOf(orphan: Orphan): string[] {
  return FILES[orphan.bucket].map((file) => `${orphan.path}/${file}`);
}

export function parse(body: unknown): Result<Record<string, never>> {
  if (body === null || (typeof body === 'object' && !Array.isArray(body))) return ok({});
  return err('invalid');
}

export async function handle(
  _input: Record<string, never>,
  adapter: CleanupAdapter,
): Promise<Result<CleanupStats>> {
  const run = await adapter.startRun();
  if (!run.ok) return run;

  const stats: CleanupStats = { found: 0, removed: 0, failed: 0 };
  const found = await adapter.orphans();
  if (!found.ok) {
    await adapter.finishRun(run.value, 'failed', stats, `orphans:${found.code}`);
    return found;
  }
  stats.found = found.value.length;

  const gone: string[] = [];
  for (const bucket of ['media', 'claims', 'posts'] as const) {
    const batch = found.value.filter((o) => o.bucket === bucket);
    if (batch.length === 0) continue;
    let removed: Result<null>;
    try {
      removed = await adapter.removeFiles(bucket, batch.flatMap(filesOf));
    } catch {
      removed = err('unknown');
    }
    if (removed.ok) gone.push(...batch.map((o) => o.media_id));
    else stats.failed += batch.length;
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

  await adapter.finishRun(run.value, stats.failed > 0 ? 'failed' : 'ok', stats);
  return ok(stats);
}

export const spec: FunctionSpec<Record<string, never>, CleanupStats, CleanupAdapter> = {
  name: 'media-cleanup',
  callers: ['cron', 'service'],
  parse,
  handle,
};
