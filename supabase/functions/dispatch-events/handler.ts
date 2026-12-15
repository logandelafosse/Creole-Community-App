// dispatch-events: delivers domain events to the modules that react to them.
// Cron calls it each minute. One run: record the run, claim a batch (leased in
// the database, so two runs never share a row), call every route for each
// event, mark the delivered rows, record failures for retry or parking, and
// finish the run. Delivery is at least once; routes must be idempotent.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export interface OutboxEvent {
  id: number;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  created_at: string;
}

export type RouteName = 'notifications.deliver' | 'screen-content';

/** Every event goes to notifications; some also go to content screening. */
export const DEFAULT_ROUTES: readonly RouteName[] = ['notifications.deliver'];

export const ROUTES: Readonly<Record<string, readonly RouteName[]>> = {
  'post.published': ['notifications.deliver', 'screen-content'],
  'post.edited': ['notifications.deliver', 'screen-content'],
  'comment.created': ['notifications.deliver', 'screen-content'],
};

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

export interface DispatchAdapter {
  startRun(): Promise<Result<number>>;
  claim(): Promise<Result<OutboxEvent[]>>;
  callRoute(route: RouteName, event: OutboxEvent): Promise<Result<null>>;
  delivered(ids: number[]): Promise<Result<number>>;
  failed(event: OutboxEvent, code: string): Promise<Result<FailOutcome>>;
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

/** Calls every route for one event. Returns null when all succeed, else the first failure code. */
async function deliver(event: OutboxEvent, adapter: DispatchAdapter): Promise<string | null> {
  let failure: string | null = null;
  for (const route of routesFor(event.event_type)) {
    let result: Result<null>;
    try {
      result = await adapter.callRoute(route, event);
    } catch {
      result = err('unknown');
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

  const done: number[] = [];
  for (const event of claimed.value) {
    const failure = await deliver(event, adapter);
    if (failure === null) {
      done.push(event.id);
      continue;
    }
    // A failed event waits for its retry; later events still go out.
    const marked = await adapter.failed(event, failure);
    if (marked.ok && marked.value === 'parked') stats.parked++;
    else stats.retried++;
  }

  if (done.length > 0) {
    const delivered = await adapter.delivered(done);
    if (!delivered.ok) {
      // The leases run out and the rows are claimed again: at least once.
      await adapter.finishRun(run.value, 'failed', stats, `delivered:${delivered.code}`);
      return delivered;
    }
    stats.delivered = delivered.value;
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
