// Outside calls for dispatch-events: the outbox RPCs and the routes.
// The first routes are no-ops. notifications.deliver (K71) and screen-content
// attach here later; each must be idempotent because delivery is at least once.

import { callRpc, type RpcCall } from '../_shared/db.ts';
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

const noop: RouteImpl = () => Promise.resolve(ok(null));

export const ROUTE_IMPLS: Record<RouteName, RouteImpl> = {
  'notifications.deliver': noop,
  'screen-content': noop,
};

export function makeAdapter(
  call: RpcCall,
  log: Logger,
  routes: Record<RouteName, RouteImpl> = ROUTE_IMPLS,
): DispatchAdapter {
  return {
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
