// Outside calls for feedback-erase: the job and erasure RPCs, and GitHub
// through the App client in _shared/github.ts.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import { appGitHub, type GitHubAppConfig, type GitHubClient } from '../_shared/github.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok } from '../_shared/result.ts';
import type { EraseAdapter, EraseStats, Erasure } from './handler.ts';

/** One GitHub call (feedback.github_timeout_ms's default, as in send-feedback). */
const GITHUB_TIMEOUT_MS = 8_000;
/** No GitHub call runs past this, well inside the 150-second run. */
export const RUN_LIMIT_MS = 130_000;
/**
 * The least time between the end of one write (PATCH, PUT) and the start of the
 * next. GitHub's secondary rate limits ask clients that make many writes to send
 * them one at a time with at least a second between them (and cap content
 * writes at about 80 a minute and 500 an hour); one a second, two per item,
 * keeps a run of at most 90 seconds of starts well under both.
 */
export const WRITE_GAP_MS = 1_000;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The App client; every call waits at most 8 seconds and ends by the run's
 * limit, and writes are paced WRITE_GAP_MS apart. Requests say kv-feedback-erase.
 */
export function makeGitHub(
  fetchFn: typeof fetch,
  config: GitHubAppConfig,
  elapsed: () => number,
  now: () => number,
  wait: (ms: number) => Promise<void> = sleep,
): GitHubClient {
  const timeoutMs = () => Math.max(0, Math.min(GITHUB_TIMEOUT_MS, RUN_LIMIT_MS - elapsed()));
  const gh = appGitHub(
    fetchFn,
    config,
    timeoutMs,
    () => Math.floor(now() / 1000),
    'kv-feedback-erase',
  );
  let lastWrite: number | null = null;
  const paced = async <T>(write: () => Promise<T>): Promise<T> => {
    const gap = lastWrite === null ? 0 : lastWrite + WRITE_GAP_MS - elapsed();
    if (gap > 0) await wait(gap);
    try {
      return await write();
    } finally {
      lastWrite = elapsed();
    }
  };
  return {
    ...gh,
    updateIssue: (issue, patch) => paced(() => gh.updateIssue(issue, patch)),
    lockIssue: (issue) => paced(() => gh.lockIssue(issue)),
  };
}

function readErasure(v: unknown): Erasure | null {
  const r = v as Record<string, unknown> | null;
  if (
    typeof r?.erasure_id !== 'number' ||
    typeof r.reference !== 'string' ||
    (r.issue_number !== null && typeof r.issue_number !== 'number') ||
    typeof r.since !== 'string'
  ) {
    return null;
  }
  return {
    erasure_id: r.erasure_id,
    reference: r.reference,
    issue_number: r.issue_number as number | null,
    since: r.since,
  };
}

export interface AdapterDeps {
  github: GitHubClient | null;
  call: RpcCall;
  log: Logger;
  elapsed: () => number;
}

export function makeAdapter(deps: AdapterDeps): EraseAdapter {
  const { call } = deps;
  return {
    github: deps.github,
    startRun: () => callRpc<number>(call, 'job_start', { job: 'feedback-erase' }),
    next: async () => {
      const rows = await callRpc<unknown[] | null>(call, 'next_feedback_erasures', {});
      if (!rows.ok) return rows;
      const list = (rows.value ?? []).map(readErasure);
      return list.every((e) => e !== null) ? ok(list as Erasure[]) : err('unknown');
    },
    record: async (erasureId, done) => {
      const r = await callRpc<null>(call, 'record_feedback_erasure', {
        erasure: erasureId,
        outcome: 'outcome' in done ? done.outcome : null,
        error: 'error' in done ? done.error : null,
      });
      return r.ok ? ok(null) : r;
    },
    finishRun: async (runId, status, stats: EraseStats, error?: string) => {
      const done = await callRpc<null>(call, 'job_finish', {
        run_id: runId,
        status,
        stats,
        error: error ?? null,
      });
      return done.ok ? ok(null) : done;
    },
    elapsed: deps.elapsed,
    log: deps.log,
  };
}
