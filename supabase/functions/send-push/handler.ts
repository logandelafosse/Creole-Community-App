// send-push: pushes what the inbox queued (K71). The dispatcher calls it as
// the server after delivering an event that may notify someone; cron may
// call it too. One run:
//   1. Receipts: reads Expo's receipts for tickets that are due and records
//      them, which removes tokens of devices no longer registered. A failure
//      here is left for the next run and does not stop the pushes.
//   2. Claims the queue (leased in the database), renders each push in the
//      recipient's UI language from the shared catalogs (English unless the
//      text is checked), and sends one message per device in chunks of 100.
//   3. Reports what was sent, the tickets, dead tokens, and the pushes it
//      hands back unsent, with the claim's lease token (their lease is
//      dropped only while this run's claim still holds it, so the next run
//      takes them).
// A token is dead only when Expo says so: a DeviceNotRegistered ticket, or
// a single message refused with that code. A chunk Expo refuses outright
// (HTTP 400) is sent again one message at a time; a message Expo still
// refuses for another reason counts as failed and keeps its token, so one
// bad row never blocks the queue. A reply whose ticket count doesn't match
// the request is not sent again (Expo may have sent it) and counts as
// failed. An outage ends the run with its code, and every push not sent is
// handed back. A push Expo asks to slow down for (MessageRateExceeded) is
// handed back too. No request starts after SEND_BUDGET_MS: the rest are
// handed back, well inside the claim's lease (push_lease_seconds, 120).
// pg_cron calls this function each minute (notifications.push_tick), so
// handed-back pushes and due receipts never wait for new events.
//
// Every run is recorded in kernel.job_runs as `send-push` (counts only): ok,
// or failed with the code that ended it. ops.expectations watches those rows
// (no run for 5 minutes warns, 10 fails; 3 failed runs in a row fail).
//
// Delivery is at least once: a push can go twice (see docs/agents/functions.md).
//
// Push text is made here and goes only to Expo: never into a log, the
// database or the report. A message push names the sender, never the message.

import { renderMessage } from '../_shared/catalog.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

/** One queued notification, as api.push_claim returns it. */
export interface PushJob {
  notification_id: string;
  queued_at: string;
  type: string;
  /** The recipient's saved UI language; null when none is saved. */
  lang: string | null;
  tokens: string[];
  /** Names the text needs: `name` (the actor) and `group`. Never member text. */
  params: Record<string, string>;
  /** Ids the app opens on a tap. */
  data: Record<string, unknown>;
  /** The claim's lease token, the same for every row of one claim. */
  lease: string;
}

/** One message to the Expo push service. */
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sound: 'default';
  priority: 'high';
}

/** Expo's answer for one message: a ticket id, or an error code. */
export type Ticket = { ok: true; id: string } | { ok: false; error: string | null };

export interface Receipt {
  ticket_id: string;
  status: 'ok' | 'error';
  error: string | null;
}

export interface PushReport {
  sent: Array<{ notification_id: string; queued_at: string }>;
  tickets: Array<{ ticket_id: string; token: string }>;
  dead: string[];
  /** Claimed but not sent: their lease is dropped. */
  release: string[];
  /** The claim's lease token: only rows this claim still holds are released. */
  lease: string | null;
}

export interface PushStats {
  claimed: number;
  sent: number;
  failed: number;
  dead: number;
  skipped: number;
  /** Pushes handed back unsent. */
  released: number;
  receipts: number;
}

export interface PushAdapter {
  /** Milliseconds, for the run's time budget. */
  now(): number;
  /** Starts this run's kernel.job_runs row; returns its id. */
  startRun(): Promise<Result<number>>;
  /** Ends the run's row; a failure here is logged, never retried. */
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: PushStats,
    error?: string,
  ): Promise<Result<null>>;
  receiptsDue(): Promise<Result<string[]>>;
  getReceipts(ids: string[]): Promise<Result<Receipt[]>>;
  /** Returns how many tokens were removed. */
  recordReceipts(receipts: Receipt[]): Promise<Result<number>>;
  claim(): Promise<Result<PushJob[]>>;
  /** At most SEND_CHUNK messages; tickets in the same order. */
  send(messages: PushMessage[]): Promise<Result<Ticket[]>>;
  /** Returns how many tokens were removed. */
  done(report: PushReport): Promise<Result<number>>;
}

/** Expo takes at most 100 messages in one request. */
export const SEND_CHUNK = 100;

/**
 * No request to Expo starts after this long into a run (an edge function may
 * run about 150 s; each request waits at most EXPO_TIMEOUT_MS, 10 s).
 */
export const SEND_BUDGET_MS = 90_000;

/** Expo's code for a device that is gone; its token is removed. */
const DEAD = 'DeviceNotRegistered';
/** Expo's code for too many messages to one device: try again later. */
const SLOW_DOWN = 'MessageRateExceeded';

/** What became of one message: done (sent, dead or failed for good) or try again. */
type Outcome = 'done' | 'retry';

export function parse(body: unknown): Result<Record<string, never>> {
  if (body === null) return ok({});
  if (typeof body !== 'object' || Array.isArray(body)) return err('invalid');
  return ok({});
}

async function readReceipts(adapter: PushAdapter, stats: PushStats): Promise<void> {
  const due = await adapter.receiptsDue();
  if (!due.ok || due.value.length === 0) return;
  const receipts = await adapter.getReceipts(due.value);
  if (!receipts.ok) return;
  const recorded = await adapter.recordReceipts(receipts.value);
  if (!recorded.ok) return;
  stats.receipts = receipts.value.length;
  stats.dead += recorded.value;
}

export async function handle(
  _input: Record<string, never>,
  adapter: PushAdapter,
): Promise<Result<PushStats>> {
  const run = await adapter.startRun();
  if (!run.ok) return run;
  const stats: PushStats = {
    claimed: 0,
    sent: 0,
    failed: 0,
    dead: 0,
    skipped: 0,
    released: 0,
    receipts: 0,
  };
  let result: Result<PushStats>;
  try {
    result = await push(adapter, stats);
  } catch (e) {
    // serve() answers with the throw; the row still shows the run failed.
    await adapter.finishRun(run.value, 'failed', stats, 'unknown');
    throw e;
  }
  if (result.ok) await adapter.finishRun(run.value, 'ok', stats);
  else await adapter.finishRun(run.value, 'failed', stats, result.code);
  return result;
}

/** One run's work; fills stats as it goes, so a failed run still records them. */
async function push(adapter: PushAdapter, stats: PushStats): Promise<Result<PushStats>> {
  const started = adapter.now();
  await readReceipts(adapter, stats);

  const claimed = await adapter.claim();
  if (!claimed.ok) return claimed;
  const jobs = claimed.value;
  stats.claimed = jobs.length;

  const report: PushReport = {
    sent: [],
    tickets: [],
    dead: [],
    release: [],
    lease: jobs[0]?.lease ?? null,
  };
  const messages: PushMessage[] = [];
  // For each message, its job's index.
  const owner: number[] = [];
  jobs.forEach((job, i) => {
    const text = renderMessage(job.lang, job.type, job.params);
    if (text === null || job.tokens.length === 0) {
      // Nothing to send (no text for the type): it leaves the queue.
      stats.skipped++;
      return;
    }
    for (const to of job.tokens) {
      messages.push({ to, ...text, data: job.data, sound: 'default', priority: 'high' });
      owner.push(i);
    }
  });

  const outcome: Array<Outcome | undefined> = new Array(messages.length);
  const record = (k: number, ticket: Ticket | undefined) => {
    const to = messages[k]!.to;
    if (ticket?.ok) {
      stats.sent++;
      report.tickets.push({ ticket_id: ticket.id, token: to });
      outcome[k] = 'done';
    } else if (ticket?.error === SLOW_DOWN) {
      outcome[k] = 'retry';
    } else {
      if (ticket?.error === DEAD) {
        if (!report.dead.includes(to)) report.dead.push(to);
      } else {
        stats.failed++;
      }
      outcome[k] = 'done';
    }
  };

  const outOfTime = () => adapter.now() - started >= SEND_BUDGET_MS;
  // Expo may have sent these: failed for good, not sent again, token kept.
  const unknown = (from: number, count: number) => {
    for (let k = from; k < from + count; k++) record(k, { ok: false, error: null });
  };

  let failure: string | null = null;
  chunks: for (let start = 0; start < messages.length; start += SEND_CHUNK) {
    if (outOfTime()) break;
    const chunk = messages.slice(start, start + SEND_CHUNK);
    const tickets = await adapter.send(chunk);
    if (tickets.ok) {
      chunk.forEach((_m, k) => record(start + k, tickets.value[k]));
      continue;
    }
    if (tickets.code === 'provider_mismatch') {
      unknown(start, chunk.length);
      continue;
    }
    if (tickets.code !== 'provider_refused' && tickets.code !== 'provider_bad_token') {
      failure = tickets.code;
      break;
    }
    // One bad message refuses the whole request: send each on its own.
    for (let k = 0; k < chunk.length; k++) {
      if (outOfTime()) break chunks;
      const one = await adapter.send([chunk[k]!]);
      if (one.ok) {
        record(start + k, one.value[0]);
      } else if (one.code === 'provider_bad_token') {
        // Expo refuses this message alone and says its token is not registered.
        record(start + k, { ok: false, error: DEAD });
      } else if (one.code === 'provider_refused' || one.code === 'provider_mismatch') {
        // Refused for another reason, or an answer that doesn't fit: failed, token kept.
        unknown(start + k, 1);
      } else {
        failure = one.code;
        break chunks;
      }
    }
  }

  // A push is sent once every message for it is done; any other is handed back.
  const unsent = new Set<number>();
  owner.forEach((i, k) => {
    if (outcome[k] !== 'done') unsent.add(i);
  });
  jobs.forEach((job, i) => {
    if (unsent.has(i)) {
      report.release.push(job.notification_id);
    } else {
      report.sent.push({ notification_id: job.notification_id, queued_at: job.queued_at });
    }
  });
  stats.released = report.release.length;

  if (
    report.sent.length > 0 ||
    report.tickets.length > 0 ||
    report.dead.length > 0 ||
    report.release.length > 0
  ) {
    const done = await adapter.done(report);
    if (!done.ok) return done;
    stats.dead += done.value;
  }
  return failure === null ? ok(stats) : err(failure);
}

export const spec: FunctionSpec<Record<string, never>, PushStats, PushAdapter> = {
  name: 'send-push',
  callers: ['service', 'cron'],
  parse,
  handle,
};
