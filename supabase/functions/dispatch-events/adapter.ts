// Outside calls for dispatch-events: the outbox RPCs and the routes.
// notifications.deliver calls api.deliver_notifications with the event's id
// (the database decides who is told and records each event once). screen-content calls that
// function as the server with the event's type and payload (ids only), and
// waits INVOKE_MARGIN_MS past the provider time limit
// (moderation.screening_timeout_ms, read once per run) for the RPCs around the
// provider call. notifications.forget_devices calls api.drop_push_tokens with
// the event's id. sendPushes calls send-push as the server with no body (it
// pushes whatever the inbox queued) and logs a failure without failing any
// event.
// Each route must be idempotent: delivery is at least once.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Invoke } from '../_shared/invoke.ts';
import type { Logger } from '../_shared/log.ts';
import { ok, type Result } from '../_shared/result.ts';
import type {
  DispatchAdapter,
  DispatchStats,
  FailOutcome,
  OutboxEvent,
  RouteName,
} from './handler.ts';

export type RouteImpl = (event: OutboxEvent) => Promise<Result<null>>;

/** What screen-content may take beyond the provider's own time limit. */
export const INVOKE_MARGIN_MS = 7_000;
/** The provider time limit when it can't be read. */
export const DEFAULT_SCREENING_TIMEOUT_MS = 8_000;
/** What send-push may take: a receipts check and a few Expo requests. */
export const SEND_PUSH_TIMEOUT_MS = 30_000;

export function makeRoutes(
  invoke: Invoke,
  screeningTimeoutMs: () => Promise<Result<number>>,
  deliver: (eventId: number) => Promise<Result<unknown>>,
  dropTokens: (eventId: number) => Promise<Result<unknown>>,
): Record<RouteName, RouteImpl> {
  let limit: Promise<number> | null = null;
  return {
    'notifications.deliver': async (event) => {
      const res = await deliver(event.id);
      return res.ok ? ok(null) : res;
    },
    'screen-content': async (event) => {
      limit ??= screeningTimeoutMs().then((r) => (r.ok ? r.value : DEFAULT_SCREENING_TIMEOUT_MS));
      const res = await invoke(
        'screen-content',
        { event_type: event.event_type, payload: event.payload },
        (await limit) + INVOKE_MARGIN_MS,
      );
      return res.ok ? ok(null) : res;
    },
    'notifications.forget_devices': async (event) => {
      const res = await dropTokens(event.id);
      return res.ok ? ok(null) : res;
    },
  };
}

export function makeAdapter(
  call: RpcCall,
  log: Logger,
  routes: Record<RouteName, RouteImpl>,
  invoke: Invoke,
): DispatchAdapter {
  return {
    now: () => Date.now(),
    startRun: () => callRpc<number>(call, 'job_start', { job: 'dispatch-events' }),
    claim: async () => {
      const rows = await callRpc<OutboxEvent[] | null>(call, 'outbox_claim', {});
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    callRoute: (route, event) => routes[route](event),
    delivered: (ids) => callRpc<number>(call, 'outbox_delivered', { ids }),
    failed: async (event, code) => {
      const outcome = await callRpc<FailOutcome>(call, 'outbox_failed', {
        event_id: event.id,
        error: code,
      });
      if (outcome.ok && outcome.value === 'parked') {
        log('warn', 'event_parked', { id: event.id, event_type: event.event_type, code });
      }
      return outcome;
    },
    release: (ids) => callRpc<number>(call, 'outbox_release', { ids }),
    sendPushes: async () => {
      const res = await invoke('send-push', {}, SEND_PUSH_TIMEOUT_MS);
      if (!res.ok) log('warn', 'send_push_failed', { code: res.code });
    },
    finishRun: async (runId, status, stats: DispatchStats, error?: string) => {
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
