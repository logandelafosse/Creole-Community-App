// Outside calls for media-cleanup: the media and job RPCs, and Storage.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok } from '../_shared/result.ts';
import type { CleanupAdapter, CleanupStats, Orphan, Upload } from './handler.ts';

/** Deletes files from one bucket; Supabase Storage's `remove`. */
export type RemoveFiles = (
  bucket: string,
  files: string[],
) => PromiseLike<{ error: { message?: string } | null }>;

export function makeAdapter(call: RpcCall, remove: RemoveFiles, log: Logger): CleanupAdapter {
  return {
    startRun: () => callRpc<number>(call, 'job_start', { job: 'media-cleanup' }),
    orphans: async () => {
      const rows = await callRpc<Orphan[] | null>(call, 'media_orphans', { n: 500 });
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    removeFiles: async (bucket, files) => {
      try {
        const { error } = await remove(bucket, files);
        if (!error) return ok(null);
        log('warn', 'media_remove_failed', { bucket, count: files.length });
        return err('storage');
      } catch {
        return err('network');
      }
    },
    unregistered: async () => {
      const rows = await callRpc<Upload[] | null>(call, 'media_unregistered_uploads', { n: 500 });
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    unrecognised: async () => {
      const total = await callRpc<number | null>(call, 'media_unrecognised_uploads', {});
      return total.ok ? ok(total.value ?? 0) : total;
    },
    forget: (ids) => callRpc<number>(call, 'media_forget', { ids }),
    finishRun: async (runId, status, stats: CleanupStats, error?: string) => {
      const done = await callRpc<null>(call, 'job_finish', {
        run_id: runId,
        status,
        stats,
        error: error ?? null,
      });
      return done.ok ? ok(null) : done;
    },
  };
}
