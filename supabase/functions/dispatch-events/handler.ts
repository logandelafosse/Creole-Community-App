// dispatch-events: delivers domain events to the modules that react to them.
// Cron calls it each minute. One run: record the run, claim a batch (leased in
// the database, so two runs never share a row), call every route for each
// event, mark the delivered rows, record failures for retry or parking, and
// finish the run. Delivery is at least once; routes must be idempotent.
//
// A route may call another function (screen-content waits on the provider),
// so a run guards its time:
// - It takes no new event after RUN_BUDGET_MS. The rest are released
//   (api.outbox_release: lease dropped, the claim's attempt taken back), so
//   the next run takes them; if that fails, they go out once the lease ends.
// - Delivered rows are marked every DELIVER_CHUNK events, not only at the end,
//   so a run cut short re-delivers little.
// - After a route fails with an outage (a timeout, the network, or a provider
//   that is down or refuses the key), later events skip that route for the
//   rest of the run and fail with `circuit_open`, so they wait for their retry
//   instead of waiting on the outage one by one.
//
// Push is not a route: once a run has delivered an event that may notify
// someone, it calls send-push once, after the loop, if time is left. A push
// failure never fails an event (its inbox rows are already made), and
// send-push's own cron tick sends anything left within a minute.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface OutboxEvent {
  id: number;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  created_at: string;
}

export type RouteName = 'notifications.deliver' | 'screen-content' | 'notifications.forget_devices';

/**
 * Every event goes to notifications; some also go to content screening; a
 * deletion request also forgets the account's devices.
 */
export const DEFAULT_ROUTES: readonly RouteName[] = ['notifications.deliver'];

export const ROUTES: Readonly<Record<string, readonly RouteName[]>> = {
  'post.published': ['notifications.deliver', 'screen-content'],
  'post.edited': ['notifications.deliver', 'screen-content'],
  'comment.created': ['notifications.deliver', 'screen-content'],
  'account.deletion_requested': ['notifications.deliver', 'notifications.forget_devices'],
};

/** Events that may queue a push: a run that delivers one calls send-push once. */
export const PUSH_EVENTS: ReadonlySet<string> = new Set([
  'message.sent',
  'comment.created',
  'follow.created',
  'group.join_requested',
]);

export function routesFor(eventType: string): readonly RouteName[] {
  return ROUTES[eventType] ?? DEFAULT_ROUTES;
}

export interface DispatchStats {
  claimed: number;
  delivered: number;
  retried: number;
  parked: number;
}

export type FailOutcome = 'retry' | 'parked' | null;

/** How long a run keeps taking new events (an edge function may run about 150 s). */
export const RUN_BUDGET_MS = 100_000;

/** Delivered rows are marked in chunks of this size as the run goes. */
export const DELIVER_CHUNK = 20;

const OUTAGES = new Set(['timeout', 'network', 'provider_unavailable', 'provider_config']);

/** Whether a route's failure means what it calls can't be reached now. */
export function isOutage(code: string): boolean {
  return OUTAGES.has(code) || /^http_5\d\d$/.test(code);
}

export interface DispatchAdapter {
  /** Milliseconds, for the run's time budget. */
  now(): number;
  startRun(): Promise<Result<number>>;
  claim(): Promise<Result<OutboxEvent[]>>;
  callRoute(route: RouteName, event: OutboxEvent): Promise<Result<null>>;
  delivered(ids: number[]): Promise<Result<number>>;
  failed(event: OutboxEvent, code: string): Promise<Result<FailOutcome>>;
  /** Hands back claimed events the run never tried; returns how many. */
  release(ids: number[]): Promise<Result<number>>;
  /** Asks send-push to send what the inbox queued. Best effort; the adapter logs a failure. */
  sendPushes(): Promise<void>;
  finishRun(
    runId: number,
    status: 'ok' | 'failed',
    stats: DispatchStats,
    error?: string,
  ): Promise<Result<null>>;
}

export function parse(body: unknown): Result<Record<string, never>> {
  if (body === null) return ok({});
  if (typeof body !== 'object' || Array.isArray(body)) return err('invalid');
  return ok({});
}

/**
 * Calls every route for one event, skipping routes in `tripped`. Returns null
 * when all succeed, else the first failure code. An outage trips its route.
 */
async function deliver(
  event: OutboxEvent,
  adapter: DispatchAdapter,
  tripped: Set<RouteName>,
): Promise<string | null> {
  let failure: string | null = null;
  for (const route of routesFor(event.event_type)) {
    let result: Result<null>;
    if (tripped.has(route)) {
      result = err('circuit_open');
    } else {
      try {
        result = await adapter.callRoute(route, event);
      } catch {
        result = err('unknown');
      }
      if (!result.ok && isOutage(result.code)) tripped.add(route);
    }
    if (!result.ok && failure === null) failure = `${route}:${result.code}`;
  }
  return failure;
}

export async function handle(
  _input: Record<string, never>,
  adapter: DispatchAdapter,
): Promise<Result<DispatchStats>> {
  const run = await adapter.startRun();
  if (!run.ok) return run;

  const stats: DispatchStats = { claimed: 0, delivered: 0, retried: 0, parked: 0 };
  const claimed = await adapter.claim();
  if (!claimed.ok) {
    await adapter.finishRun(run.value, 'failed', stats, `claim:${claimed.code}`);
    return claimed;
  }
  stats.claimed = claimed.value.length;

  const started = adapter.now();
  const tripped = new Set<RouteName>();
  let done: number[] = [];
  /** Marks the rows delivered so far; returns the failure code, if any. */
  const markDone = async (): Promise<string | null> => {
    if (done.length === 0) return null;
    const delivered = await adapter.delivered(done);
    if (!delivered.ok) return delivered.code;
    stats.delivered += delivered.value;
    done = [];
    return null;
  };

  let markFailure: string | null = null;
  let tried = 0;
  let pushes = false;
  for (const event of claimed.value) {
    if (adapter.now() - started >= RUN_BUDGET_MS) break;
    tried++;
    const failure = await deliver(event, adapter, tripped);
    if (failure !== null) {
      // A failed event waits for its retry; later events still go out.
      const marked = await adapter.failed(event, failure);
      if (marked.ok && marked.value === 'parked') stats.parked++;
      else stats.retried++;
      continue;
    }
    done.push(event.id);
    if (PUSH_EVENTS.has(event.event_type)) pushes = true;
    if (done.length >= DELIVER_CHUNK) {
      markFailure = await markDone();
      if (markFailure !== null) break;
    }
  }
  if (markFailure === null) markFailure = await markDone();
  const untried = claimed.value.slice(tried).map((e) => e.id);
  // Best effort: if this fails, the leases run out and the rows go out later.
  if (untried.length > 0) await adapter.release(untried);
  // Once per run, and only with time left; the cron tick covers the rest.
  if (pushes && adapter.now() - started < RUN_BUDGET_MS) await adapter.sendPushes();
  if (markFailure !== null) {
    // The leases run out and the rows are claimed again: at least once.
    await adapter.finishRun(run.value, 'failed', stats, `delivered:${markFailure}`);
    return err(markFailure);
  }

  await adapter.finishRun(run.value, 'ok', stats);
  return ok(stats);
}

export const spec: FunctionSpec<Record<string, never>, DispatchStats, DispatchAdapter> = {
  name: 'dispatch-events',
  callers: ['cron', 'service'],
  parse,
  handle,
};
