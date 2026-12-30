// feedback-erase: erases a deleted account's feedback in the public code repo. Cron
// calls it twice a day (09:10 and 21:10 UTC), after the account purge, which
// queued each of the account's items (feedback.erasures, 0084). One run: record
// the run, then take batches (api.next_feedback_erasures) until the queue is
// empty, the time budget is spent or GitHub fails. Before the first item it
// checks that the repo has Issues on (GitHub answers 404 or 410 for every issue
// otherwise); if not, it stops and changes nothing. For each item it finds the
// issue (by number, or by reference for an item that was still pending),
// checks that the issue is that item's, replaces its title and body with fixed
// text, takes off the labels that only meant something for the member, closes
// it and locks it (unless it is locked already), then records the outcome
// (api.record_feedback_erasure).
//
// A 404 or 410 for a numbered issue is not proof that it is gone: the issue is
// looked up by reference once, and only when none is found is it `gone`. The
// first outage or refusal (token, timeout, 5xx, 401) stops the run: that item
// records its code and the rest wait for the next run. A mismatch, and a
// look-up that reads too many pages, fail only that item. Logs carry ids,
// issue numbers and codes, never the reference, a title or a body.

import {
  type GitHubClient,
  type IssuePatch,
  matchesReference,
  titleStart,
} from '../_shared/github.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface Erasure {
  erasure_id: number;
  reference: string;
  /** Null for an item that was pending: its issue is looked up by reference. */
  issue_number: number | null;
  /** The item's admission; the look-up starts there. */
  since: string;
}

export type Outcome = 'erased' | 'gone' | 'not_filed';

export interface EraseStats {
  configured: boolean;
  taken: number;
  erased: number;
  gone: number;
  not_filed: number;
  failed: number;
  /** Taken but not tried: the run stopped (an outage, Issues off) or ran out of time. */
  left: number;
  /** GitHub was changed but the outcome was not recorded; the next run repeats it. */
  not_recorded: number;
}

export interface EraseAdapter {
  /** Null unless the four GitHub secrets are set. */
  github: GitHubClient | null;
  startRun(): Promise<Result<number>>;
  next(): Promise<Result<Erasure[]>>;
  record(erasureId: number, done: { outcome: Outcome } | { error: string }): Promise<Result<null>>;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: EraseStats,
    error?: string,
  ): Promise<Result<null>>;
  /** Milliseconds since the run started. */
  elapsed(): number;
  log: Logger;
}

/** No batch is taken and no item starts after this; a run may last about 150 seconds. */
export const START_BUDGET_MS = 90_000;

/** Labels taken off an erased issue: they spoke of what was sent, or ask for work. */
export const DROPPED_LABELS: readonly string[] = ['has-screenshots', 'needs-triage'];

export const erasedTitle = (reference: string) => `${titleStart(reference)} erased`;

/** Public, so it doesn't say that somebody deleted their account. */
export const ERASED_BODY = [
  '### Erased',
  '',
  'What this feedback said and the details the app added were erased.',
  '',
].join('\n');

export function erasedPatch(reference: string, labels: readonly string[]): IssuePatch {
  return {
    title: erasedTitle(reference),
    body: ERASED_BODY,
    labels: labels.filter((l) => !DROPPED_LABELS.includes(l)),
    state: 'closed',
    state_reason: 'not_planned',
  };
}

export function parse(body: unknown): Result<Record<string, never>> {
  if (body === null || (typeof body === 'object' && !Array.isArray(body))) return ok({});
  return err('invalid');
}

/** The code kept on the row: the Result code, with GitHub's status when it gave one. */
export function errorCode(r: { code: string; params?: Record<string, unknown> }): string {
  const status = r.params?.status;
  const code = /^[a-z_]{1,40}$/.test(r.code) ? r.code : 'unknown';
  return typeof status === 'number' && status >= 100 && status <= 599 ? `${code}:${status}` : code;
}

/** One numbered issue: 'erased', or 'gone' when GitHub answers 404 or 410 before the edit. */
async function eraseIssue(
  github: GitHubClient,
  issue: number,
  reference: string,
): Promise<Result<'erased' | 'gone'>> {
  const read = await github.getIssue(issue);
  if (!read.ok) return read;
  if (read.value === null) return ok('gone');
  // A number recorded by hand may be wrong: never blank another item's issue.
  if (!matchesReference(reference)(read.value)) return err('mismatch', { step: 'read' });
  const updated = await github.updateIssue(issue, erasedPatch(reference, read.value.labels));
  if (!updated.ok) return updated;
  if (updated.value === 'gone') return ok('gone');
  // The text is blank now; a 404 on the lock means it was deleted since.
  if (!read.value.locked) {
    const locked = await github.lockIssue(issue);
    if (!locked.ok) return locked;
  }
  return ok('erased');
}

/** One item: its outcome, or the failure that stops it. */
async function eraseOne(github: GitHubClient, e: Erasure): Promise<Result<Outcome>> {
  let lookedUp = false;
  const lookUp = () => {
    lookedUp = true;
    return github.findIssue(matchesReference(e.reference), e.since);
  };
  let issue = e.issue_number;
  if (issue === null) {
    const found = await lookUp();
    if (!found.ok) return found;
    if (found.value === null) return ok('not_filed');
    issue = found.value;
  }
  for (;;) {
    const done = await eraseIssue(github, issue, e.reference);
    if (!done.ok || done.value === 'erased') return done;
    // 404 or 410: the number may be wrong. Look the issue up by reference once.
    if (lookedUp) return ok('gone');
    const found = await lookUp();
    if (!found.ok) return found;
    if (found.value === null) return ok('gone');
    issue = found.value;
  }
}

/** Failures that are about this item, not GitHub or the run: the run goes on. */
const itemOnly = (r: { code: string; params?: Record<string, unknown> }) =>
  r.code === 'mismatch' || r.params?.reason === 'too_many';

export async function handle(
  _input: Record<string, never>,
  a: EraseAdapter,
): Promise<Result<EraseStats>> {
  const run = await a.startRun();
  if (!run.ok) return run;
  const stats: EraseStats = {
    configured: a.github !== null,
    taken: 0,
    erased: 0,
    gone: 0,
    not_filed: 0,
    failed: 0,
    left: 0,
    not_recorded: 0,
  };
  // Without the secrets nothing is taken, so no attempt is counted; the queue
  // check (feedback_unerased) shows the items waiting.
  if (a.github === null) {
    await a.finishRun(run.value, 'ok', stats);
    return ok(stats);
  }
  // Batches until the queue is empty, the budget is spent or a failure stops
  // the run. Taken rows stay leased for 10 minutes, so no batch takes one again.
  let checked = false;
  let stopped = false;
  while (!stopped && a.elapsed() < START_BUDGET_MS) {
    const batch = await a.next();
    if (!batch.ok) {
      await a.finishRun(run.value, 'failed', stats, `next:${batch.code}`);
      return batch;
    }
    if (batch.value.length === 0) break;
    stats.taken += batch.value.length;

    if (!checked) {
      // With Issues off GitHub answers 404 or 410 for every issue: change nothing.
      const on = await a.github.issuesOn();
      if (!on.ok || !on.value) {
        stats.left += batch.value.length;
        const code = on.ok ? 'provider_config:issues_off' : errorCode(on);
        a.log(on.ok || on.code === 'provider_config' ? 'error' : 'warn', 'feedback_erase_stopped', {
          code: on.ok ? 'provider_config' : on.code,
          ...(on.ok ? { reason: 'issues_off' } : on.params),
        });
        await a.finishRun(run.value, 'failed', stats, `repo:${code}`);
        return ok(stats);
      }
      checked = true;
    }

    for (const e of batch.value) {
      if (stopped || a.elapsed() >= START_BUDGET_MS) {
        stats.left++;
        continue;
      }
      let result: Result<Outcome>;
      try {
        result = await eraseOne(a.github, e);
      } catch {
        result = err('unknown');
      }
      if (result.ok) {
        stats[result.value]++;
        a.log('info', 'feedback_erased', { erasure_id: e.erasure_id, outcome: result.value });
      } else {
        stats.failed++;
        stopped = !itemOnly(result);
        a.log(
          result.code === 'provider_config' || result.code === 'mismatch' ? 'error' : 'warn',
          'feedback_erase_failed',
          { erasure_id: e.erasure_id, code: result.code, ...result.params },
        );
      }
      const recorded = await a.record(
        e.erasure_id,
        result.ok ? { outcome: result.value } : { error: errorCode(result) },
      );
      if (!recorded.ok) {
        stats.not_recorded++;
        a.log('warn', 'feedback_erasure_not_recorded', {
          erasure_id: e.erasure_id,
          code: recorded.code,
        });
      }
    }
  }

  const status = stats.failed > 0 || stats.not_recorded > 0 ? 'failed' : 'ok';
  await a.finishRun(run.value, status, stats);
  return ok(stats);
}

export const spec: FunctionSpec<Record<string, never>, EraseStats, EraseAdapter> = {
  name: 'feedback-erase',
  callers: ['cron', 'service'],
  parse,
  handle,
};
