import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeLogger } from '../_shared/log.ts';
import type { RpcCall } from '../_shared/db.ts';
import { makeAdapter } from './adapter.ts';
import {
  type DispatchAdapter,
  type DispatchStats,
  type FailOutcome,
  handle,
  type OutboxEvent,
  parse,
  routesFor,
  type RouteName,
} from './handler.ts';

const event = (id: number, event_type: string, attempts = 1): OutboxEvent => ({
  id,
  event_type,
  payload: {},
  attempts,
  created_at: '2026-12-15T12:00:00Z',
});

interface Fake extends DispatchAdapter {
  routeCalls: string[];
  deliveredIds: number[][];
  failures: Array<[number, string]>;
  finished: Array<[string, DispatchStats, string | undefined]>;
}

function fake(opts: {
  events?: OutboxEvent[];
  claim?: Result<OutboxEvent[]>;
  route?: (route: RouteName, e: OutboxEvent) => Result<null>;
  outcome?: (e: OutboxEvent) => FailOutcome;
  delivered?: Result<number>;
}): Fake {
  const f: Fake = {
    routeCalls: [],
    deliveredIds: [],
    failures: [],
    finished: [],
    startRun: () => Promise.resolve(ok(7)),
    claim: () => Promise.resolve(opts.claim ?? ok(opts.events ?? [])),
    callRoute: (route, e) => {
      f.routeCalls.push(`${e.id}:${route}`);
      return Promise.resolve(opts.route ? opts.route(route, e) : ok(null));
    },
    delivered: (ids) => {
      f.deliveredIds.push(ids);
      return Promise.resolve(opts.delivered ?? ok(ids.length));
    },
    failed: (e, code) => {
      f.failures.push([e.id, code]);
      return Promise.resolve(ok(opts.outcome ? opts.outcome(e) : 'retry'));
    },
    finishRun: (_runId, status, stats, error) => {
      f.finished.push([status, { ...stats }, error]);
      return Promise.resolve(ok(null));
    },
  };
  return f;
}

Deno.test('every event goes to notifications; posts and comments also to screening', () => {
  assertEquals(routesFor('follow.created'), ['notifications.deliver']);
  assertEquals(routesFor('post.published'), ['notifications.deliver', 'screen-content']);
  assertEquals(routesFor('comment.created'), ['notifications.deliver', 'screen-content']);
});

Deno.test('a run delivers every claimed event and records the run', async () => {
  const f = fake({ events: [event(1, 'follow.created'), event(2, 'post.published')] });
  const stats = { claimed: 2, delivered: 2, retried: 0, parked: 0 };
  assertEquals(await handle({}, f), ok(stats));
  assertEquals(f.routeCalls, [
    '1:notifications.deliver',
    '2:notifications.deliver',
    '2:screen-content',
  ]);
  assertEquals(f.deliveredIds, [[1, 2]]);
  assertEquals(f.finished, [['ok', stats, undefined]]);
});

Deno.test('a failing route leaves its row for retry and does not block later rows', async () => {
  const f = fake({
    events: [event(1, 'post.published'), event(2, 'follow.created'), event(3, 'post.edited')],
    route: (route, e) => (e.id === 1 && route === 'screen-content' ? err('timeout') : ok(null)),
  });
  assertEquals(await handle({}, f), ok({ claimed: 3, delivered: 2, retried: 1, parked: 0 }));
  assertEquals(f.failures, [[1, 'screen-content:timeout']]);
  assertEquals(f.deliveredIds, [[2, 3]]);
});

Deno.test('a route that throws counts as a failure', async () => {
  const f = fake({
    events: [event(1, 'follow.created')],
    route: () => {
      throw new Error('boom');
    },
  });
  assertEquals(await handle({}, f), ok({ claimed: 1, delivered: 0, retried: 1, parked: 0 }));
  assertEquals(f.failures, [[1, 'notifications.deliver:unknown']]);
  assertEquals(f.deliveredIds, []);
});

Deno.test('a row past its attempts is counted as parked', async () => {
  const f = fake({
    events: [event(1, 'follow.created', 8)],
    route: () => err('unknown'),
    outcome: () => 'parked',
  });
  assertEquals(await handle({}, f), ok({ claimed: 1, delivered: 0, retried: 0, parked: 1 }));
});

Deno.test('a failed claim finishes the run as failed', async () => {
  const f = fake({ claim: err('timeout') });
  assertEquals(await handle({}, f), err('timeout'));
  assertEquals(f.finished, [
    ['failed', { claimed: 0, delivered: 0, retried: 0, parked: 0 }, 'claim:timeout'],
  ]);
});

Deno.test('a failed delivery mark finishes the run as failed', async () => {
  const f = fake({ events: [event(1, 'follow.created')], delivered: err('network') });
  assertEquals(await handle({}, f), err('network'));
  assertEquals(f.finished[0]?.[0], 'failed');
});

Deno.test('an empty outbox still records an ok run', async () => {
  const f = fake({});
  assertEquals(await handle({}, f), ok({ claimed: 0, delivered: 0, retried: 0, parked: 0 }));
  assertEquals(f.deliveredIds, []);
  assertEquals(f.finished[0]?.[0], 'ok');
});

Deno.test('parse accepts an empty or object body only', () => {
  assertEquals(parse(null), ok({}));
  assertEquals(parse({}), ok({}));
  assertEquals(parse([]), err('invalid'));
});

Deno.test('the adapter calls the outbox RPCs and logs parked rows', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const replies: Record<string, unknown> = {
    job_start: 7,
    outbox_claim: null,
    outbox_delivered: 2,
    outbox_failed: 'parked',
    job_finish: null,
  };
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: replies[fn], error: null });
  };
  const lines: string[] = [];
  const a = makeAdapter(
    call,
    makeLogger('dispatch-events', (l) => lines.push(l)),
  );

  assertEquals(await a.startRun(), ok(7));
  assertEquals(await a.claim(), ok([]));
  assertEquals(await a.delivered([1, 2]), ok(2));
  assertEquals(await a.failed(event(3, 'follow.created'), 'x:unknown'), ok('parked'));
  assertEquals(
    await a.finishRun(7, 'ok', { claimed: 0, delivered: 0, retried: 0, parked: 0 }),
    ok(null),
  );
  assertEquals(await a.callRoute('notifications.deliver', event(1, 'follow.created')), ok(null));

  assertEquals(
    calls.map(([fn]) => fn),
    ['job_start', 'outbox_claim', 'outbox_delivered', 'outbox_failed', 'job_finish'],
  );
  assertEquals(calls[3]?.[1], { event_id: 3, error: 'x:unknown' });
  const parked = JSON.parse(lines[0] ?? '{}');
  assertEquals([parked.event, parked.id, parked.event_type], ['event_parked', 3, 'follow.created']);
});
