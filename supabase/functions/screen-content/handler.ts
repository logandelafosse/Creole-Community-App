// screen-content: checks a new or edited post or comment with the outside
// moderation provider. dispatch-events calls it (as the server) for
// post.published, post.edited and comment.created. It asks the database for
// the text (none when there is nothing to send: no text, gone, or the text
// already has its answer), sends the text to the provider, and stores the
// answer with record_screening, which decides what happens: hide and queue on
// a flag, release a low-trust-tier hold on a pass. Any other event, messages
// above all, is ignored without a call.
//
// Only the provider's `flagged` outcome hides content; category names alone
// never do. Kouri-Vini is not covered by any provider (and French coverage is
// unverified), so screening adds to the word filter and reports, no more.
//
// A provider failure is stored as `error` (visibility unchanged) and returned
// as a failure, so the dispatcher retries the event with backoff. Text the
// provider refuses outright is stored as skipped (never a pass), which puts
// held content in front of a moderator. With no provider set up, screening is
// off: nothing is sent or stored, and held content waits for a moderator.
//
// Sweep: cron calls it with {"sweep": true} to screen the backlog (content
// still pending or in error past a wait, after a long outage or while the
// provider was off) through the same path. A sweep stops taking subjects
// after SWEEP_BUDGET_MS and at the first outage; the rest waits for the next.
// Every sweep is recorded in kernel.job_runs as `screening-sweep` (counts
// only): ok, also with screening off; failed when it stops at an outage or
// cannot read the backlog. ops.expectations watches those rows.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export type SubjectType = 'post' | 'comment';

/** The events this function screens, and where each keeps its subject's id. */
export const SCREENED: Readonly<Record<string, readonly [SubjectType, string]>> = {
  'post.published': ['post', 'post_id'],
  'post.edited': ['post', 'post_id'],
  'comment.created': ['comment', 'comment_id'],
};

/** Failures that mean the provider can't be reached now: a sweep stops at the first. */
export const OUTAGES: ReadonlySet<string> = new Set([
  'timeout',
  'network',
  'provider_unavailable',
  'provider_config',
]);

/** How long a sweep keeps taking new subjects (an edge function may run about 150 s). */
export const SWEEP_BUDGET_MS = 100_000;

/** What to screen: the text, its hash (sent back with the answer) and the time limit. */
export interface Subject {
  text: string;
  textHash: string;
  timeoutMs: number;
}

export interface Verdict {
  /** The provider's own verdict; the only thing that hides content. */
  flagged: boolean;
  /** The provider's category names that applied, kept for the moderator. */
  categories: string[];
}

export interface ScreeningResult {
  outcome: 'pass' | 'flag' | 'skip' | 'error';
  categories: string[];
  reason?: string;
  provider: string;
}

export interface BacklogItem {
  type: SubjectType;
  id: string;
}

export interface ScreenAdapter {
  /** The provider's name, or null when none is set up (screening is off). */
  readonly provider: string | null;
  /** The text to screen, or null when there is nothing to send. */
  subject(type: SubjectType, id: string): Promise<Result<Subject | null>>;
  /**
   * Asks the provider. Never throws; an outage is an error Result, and text
   * the provider will never take is err('provider_rejected').
   */
  screen(text: string, timeoutMs: number): Promise<Result<Verdict>>;
  /** Stores the answer; returns the subject's screening state, or 'stale'. */
  record(
    type: SubjectType,
    id: string,
    textHash: string,
    result: ScreeningResult,
  ): Promise<Result<string>>;
  /** Content left unscreened past the wait, longest untried first. */
  backlog(): Promise<Result<BacklogItem[]>>;
  /** Milliseconds, for the sweep's time budget. */
  now(): number;
  /** Starts the sweep's kernel.job_runs row; returns its id. */
  startRun(): Promise<Result<number>>;
  /** Ends the sweep's row; a failure here is logged, never retried. */
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: SweepStats,
    error?: string,
  ): Promise<Result<null>>;
}

/** A sweep's counts, as job_runs keeps them. */
export interface SweepStats {
  /** Screening was off: nothing was listed or sent. */
  off: boolean;
  listed: number;
  screened: number;
  failed: number;
}

export type Input =
  { kind: 'event'; eventType: string; payload: Record<string, unknown> } | { kind: 'sweep' };

/**
 * One event: ignored (not a screened event), off (no provider), nothing (nothing
 * to send), else the stored state. A sweep: off or swept, with counts.
 */
export type Output =
  { state: string } | { state: 'off' | 'swept'; listed: number; screened: number; failed: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parse(body: unknown): Result<Input> {
  const b = body as { event_type?: unknown; payload?: unknown; sweep?: unknown } | null;
  if (b?.sweep === true && b.event_type === undefined) return ok({ kind: 'sweep' });
  if (
    typeof b?.event_type !== 'string' ||
    typeof b.payload !== 'object' ||
    b.payload === null ||
    Array.isArray(b.payload)
  ) {
    return err('invalid');
  }
  return ok({
    kind: 'event',
    eventType: b.event_type,
    payload: b.payload as Record<string, unknown>,
  });
}

/** Screens one subject and stores the answer. */
async function screenOne(
  type: SubjectType,
  id: string,
  adapter: ScreenAdapter,
  provider: string,
): Promise<Result<{ state: string }>> {
  const subject = await adapter.subject(type, id);
  if (!subject.ok) return subject;
  if (subject.value === null) return ok({ state: 'nothing' });
  const { text, textHash, timeoutMs } = subject.value;

  const verdict = await adapter.screen(text, timeoutMs);
  if (!verdict.ok && verdict.code === 'provider_rejected') {
    // Asking again won't help: leave it for a moderator, never as a pass.
    const skipped = await adapter.record(type, id, textHash, {
      outcome: 'skip',
      categories: [],
      reason: 'rejected',
      provider,
    });
    return skipped.ok ? ok({ state: skipped.value }) : skipped;
  }
  if (!verdict.ok) {
    // Best effort: the failure below already makes the dispatcher retry.
    await adapter.record(type, id, textHash, { outcome: 'error', categories: [], provider });
    return verdict;
  }

  // Only the provider's own flag hides; categories are kept for the moderator.
  const recorded = await adapter.record(type, id, textHash, {
    outcome: verdict.value.flagged ? 'flag' : 'pass',
    categories: verdict.value.categories,
    provider,
  });
  return recorded.ok ? ok({ state: recorded.value }) : recorded;
}

async function sweep(adapter: ScreenAdapter): Promise<Result<Output>> {
  const run = await adapter.startRun();
  if (!run.ok) return run;
  const stats: SweepStats = { off: false, listed: 0, screened: 0, failed: 0 };
  let result: Result<Output>;
  let stopped: string | null = null;
  try {
    [result, stopped] = await sweepBacklog(adapter, stats);
  } catch (e) {
    // serve() answers with the throw; the row still shows the sweep failed.
    await adapter.finishRun(run.value, 'failed', stats, 'unknown');
    throw e;
  }
  if (!result.ok) await adapter.finishRun(run.value, 'failed', stats, `backlog:${result.code}`);
  else if (stopped !== null) await adapter.finishRun(run.value, 'failed', stats, stopped);
  else await adapter.finishRun(run.value, 'ok', stats);
  return result;
}

/** The sweep's work; returns its answer and the outage it stopped at, if any. */
async function sweepBacklog(
  adapter: ScreenAdapter,
  stats: SweepStats,
): Promise<[Result<Output>, string | null]> {
  const provider = adapter.provider;
  if (provider === null) {
    stats.off = true;
    return [ok({ state: 'off', listed: 0, screened: 0, failed: 0 }), null];
  }
  const start = adapter.now();
  const backlog = await adapter.backlog();
  if (!backlog.ok) return [backlog, null];
  stats.listed = backlog.value.length;
  let stopped: string | null = null;
  for (const item of backlog.value) {
    if (adapter.now() - start >= SWEEP_BUDGET_MS) break;
    const res = await screenOne(item.type, item.id, adapter, provider);
    if (res.ok) {
      stats.screened++;
      continue;
    }
    stats.failed++;
    // The provider is down: stop here; the next sweep tries again.
    if (OUTAGES.has(res.code)) {
      stopped = res.code;
      break;
    }
  }
  const { listed, screened, failed } = stats;
  return [ok({ state: 'swept', listed, screened, failed }), stopped];
}

export function handle(input: Input, adapter: ScreenAdapter): Promise<Result<Output>> {
  if (input.kind === 'sweep') return sweep(adapter);
  const screened = SCREENED[input.eventType];
  if (!screened) return Promise.resolve(ok({ state: 'ignored' }));
  const [type, idKey] = screened;
  const id = input.payload[idKey];
  if (typeof id !== 'string' || !UUID.test(id)) return Promise.resolve(err('invalid'));
  if (adapter.provider === null) return Promise.resolve(ok({ state: 'off' }));
  return screenOne(type, id, adapter, adapter.provider);
}

export const spec: FunctionSpec<Input, Output, ScreenAdapter> = {
  name: 'screen-content',
  callers: ['service', 'cron'],
  parse,
  handle,
};
