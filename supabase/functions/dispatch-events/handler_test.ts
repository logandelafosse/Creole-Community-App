import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeLogger } from '../_shared/log.ts';
import type { RpcCall } from '../_shared/db.ts';
import {
  DEFAULT_SCREENING_TIMEOUT_MS,
  INVOKE_MARGIN_MS,
  makeAdapter,
  makeRoutes,
  SEND_PUSH_TIMEOUT_MS,
} from './adapter.ts';
import {
  DELIVER_CHUNK,
  type DispatchAdapter,
  type DispatchStats,
  type FailOutcome,
  handle,
  type OutboxEvent,
  parse,
  PUSH_EVENTS,
  routesFor,
  RUN_BUDGET_MS,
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
  clock: number;
  routeCalls: string[];
  deliveredIds: number[][];
  failures: Array<[number, string]>;
  released: number[][];
  pushCalls: number;
  finished: Array<[string, DispatchStats, string | undefined]>;
}

function fake(opts: {
  events?: OutboxEvent[];
  claim?: Result<OutboxEvent[]>;
  route?: (route: RouteName, e: OutboxEvent) => Result<null>;
  outcome?: (e: OutboxEvent) => FailOutcome;
  delivered?: Result<number>;
  release?: Result<number>;
  /** Milliseconds the fake clock moves on each screen-content call. */
  screenMs?: number;
}): Fake {
  const f: Fake = {
    clock: 0,
    routeCalls: [],
    deliveredIds: [],
    failures: [],
    released: [],
    pushCalls: 0,
    finished: [],
    startRun: () => Promise.resolve(ok(7)),
    claim: () => Promise.resolve(opts.claim ?? ok(opts.events ?? [])),
    callRoute: (route, e) => {
      f.routeCalls.push(`${e.id}:${route}`);
      if (route === 'screen-content') f.clock += opts.screenMs ?? 0;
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
    release: (ids) => {
      f.released.push(ids);
      return Promise.resolve(opts.release ?? ok(ids.length));
    },
    sendPushes: () => {
      f.pushCalls++;
      return Promise.resolve();
    },
    finishRun: (_runId, status, stats, error) => {
      f.finished.push([status, { ...stats }, error]);
      return Promise.resolve(ok(null));
    },
    now: () => f.clock,
  };
  return f;
}

Deno.test('every event goes to notifications; posts and comments also to screening', () => {
  assertEquals(routesFor('post.published'), ['notifications.deliver', 'screen-content']);
  assertEquals(routesFor('post.edited'), ['notifications.deliver', 'screen-content']);
  assertEquals(routesFor('comment.created'), ['notifications.deliver', 'screen-content']);
});

Deno.test('push is not a route: an outage at Expo never fails an event', () => {
  for (const type of ['message.sent', 'follow.created', 'group.join_requested']) {
    assertEquals(routesFor(type), ['notifications.deliver'], type);
    assertEquals(PUSH_EVENTS.has(type), true, type);
  }
  assertEquals(PUSH_EVENTS.has('comment.created'), true);
  assertEquals(PUSH_EVENTS.has('post.published'), false);
});

Deno.test("a deletion request forgets the account's devices", () => {
  assertEquals(routesFor('account.deletion_requested'), [
    'notifications.deliver',
    'notifications.forget_devices',
  ]);
});

Deno.test('messages and other events never go to screening', () => {
  for (const type of ['message.sent', 'message.created', 'post.deleted', 'comment.deleted']) {
    assertEquals(routesFor(type).includes('screen-content'), false, type);
  }
  assertEquals(routesFor('post.deleted'), ['notifications.deliver']);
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
  // A follow may notify someone: send-push once, after the loop.
  assertEquals(f.pushCalls, 1);
});

Deno.test('send-push is called once per run, however many events may notify', async () => {
  const f = fake({
    events: [event(1, 'message.sent'), event(2, 'follow.created'), event(3, 'message.sent')],
  });
  await handle({}, f);
  assertEquals(f.pushCalls, 1);
});

Deno.test('no push call when nothing delivered may notify, or the run is out of time', async () => {
  const quiet = fake({ events: [event(1, 'post.edited'), event(2, 'post.deleted')] });
  await handle({}, quiet);
  assertEquals(quiet.pushCalls, 0);

  const failed = fake({
    events: [event(1, 'message.sent')],
    route: () => err('invalid'),
  });
  await handle({}, failed);
  assertEquals(failed.pushCalls, 0);

  const late = fake({
    events: [event(1, 'comment.created')],
    screenMs: RUN_BUDGET_MS,
  });
  assertEquals((await handle({}, late)).ok, true);
  assertEquals(late.pushCalls, 0);
});

Deno.test('a failing route leaves its row for retry and does not block later rows', async () => {
  const f = fake({
    events: [event(1, 'post.published'), event(2, 'follow.created'), event(3, 'post.edited')],
    route: (route, e) => (e.id === 1 && route === 'screen-content' ? err('invalid') : ok(null)),
  });
  assertEquals(await handle({}, f), ok({ claimed: 3, delivered: 2, retried: 1, parked: 0 }));
  assertEquals(f.failures, [[1, 'screen-content:invalid']]);
  assertEquals(f.deliveredIds, [[2, 3]]);
});

Deno.test('after an outage, later events skip that route and wait for their retry', async () => {
  const f = fake({
    events: [
      event(1, 'post.published'),
      event(2, 'follow.created'),
      event(3, 'post.edited'),
      event(4, 'comment.created'),
    ],
    route: (route, e) => (e.id === 1 && route === 'screen-content' ? err('timeout') : ok(null)),
    screenMs: 15_000,
  });
  assertEquals(await handle({}, f), ok({ claimed: 4, delivered: 1, retried: 3, parked: 0 }));
  assertEquals(f.routeCalls, [
    '1:notifications.deliver',
    '1:screen-content',
    '2:notifications.deliver',
    '3:notifications.deliver',
    '4:notifications.deliver',
  ]);
  assertEquals(f.failures, [
    [1, 'screen-content:timeout'],
    [3, 'screen-content:circuit_open'],
    [4, 'screen-content:circuit_open'],
  ]);
  assertEquals(f.deliveredIds, [[2]]);
});

Deno.test('a run takes no new event once its time is spent', async () => {
  const events = [1, 2, 3, 4, 5].map((id) => event(id, 'post.published'));
  const f = fake({ events, screenMs: RUN_BUDGET_MS / 2.5 });
  assertEquals(await handle({}, f), ok({ claimed: 5, delivered: 3, retried: 0, parked: 0 }));
  assertEquals(f.deliveredIds, [[1, 2, 3]]);
  assertEquals(f.finished[0]?.[0], 'ok');
  // The rest go back at once, without the attempt their claim counted.
  assertEquals(f.released, [[4, 5]]);
});

Deno.test('a run that reaches every event releases nothing', async () => {
  const f = fake({ events: [event(1, 'post.published')] });
  assertEquals((await handle({}, f)).ok, true);
  assertEquals(f.released, []);
});

Deno.test('a failed release still finishes the run; the leases run out instead', async () => {
  const events = [1, 2, 3].map((id) => event(id, 'post.published'));
  const f = fake({ events, screenMs: RUN_BUDGET_MS, release: err('network') });
  assertEquals(await handle({}, f), ok({ claimed: 3, delivered: 1, retried: 0, parked: 0 }));
  assertEquals([f.released, f.finished[0]?.[0]], [[[2, 3]], 'ok']);
});

Deno.test('delivered events are marked as the run goes, in chunks', async () => {
  const events = Array.from({ length: DELIVER_CHUNK * 2 + 3 }, (_, i) =>
    event(i + 1, 'follow.created'),
  );
  const f = fake({ events });
  const ids = events.map((e) => e.id);
  assertEquals((await handle({}, f)).ok, true);
  assertEquals(f.deliveredIds, [
    ids.slice(0, DELIVER_CHUNK),
    ids.slice(DELIVER_CHUNK, DELIVER_CHUNK * 2),
    ids.slice(DELIVER_CHUNK * 2),
  ]);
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
    outbox_release: 2,
    job_finish: null,
  };
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: replies[fn], error: null });
  };
  const lines: string[] = [];
  const invoked: unknown[] = [];
  const delivered: number[] = [];
  const a = makeAdapter(
    call,
    makeLogger('dispatch-events', (l) => lines.push(l)),
    makeRoutes(
      (fn, body) => {
        invoked.push([fn, body]);
        return Promise.resolve(ok(null));
      },
      () => Promise.resolve(ok(8000)),
      (id) => {
        delivered.push(id);
        return Promise.resolve(ok(1));
      },
      () => Promise.resolve(ok(0)),
    ),
    (fn, body, timeoutMs) => {
      invoked.push([fn, body, timeoutMs]);
      return Promise.resolve(err('provider_unavailable'));
    },
  );

  assertEquals(a.now() > 0, true);
  assertEquals(await a.startRun(), ok(7));
  assertEquals(await a.claim(), ok([]));
  assertEquals(await a.delivered([1, 2]), ok(2));
  assertEquals(await a.failed(event(3, 'follow.created'), 'x:unknown'), ok('parked'));
  assertEquals(await a.release([4, 5]), ok(2));
  assertEquals(
    await a.finishRun(7, 'ok', { claimed: 0, delivered: 0, retried: 0, parked: 0 }),
    ok(null),
  );
  assertEquals(await a.callRoute('notifications.deliver', event(1, 'follow.created')), ok(null));
  assertEquals(invoked, []);
  assertEquals(delivered, [1]);

  assertEquals(
    calls.map(([fn]) => fn),
    [
      'job_start',
      'outbox_claim',
      'outbox_delivered',
      'outbox_failed',
      'outbox_release',
      'job_finish',
    ],
  );
  assertEquals(
    [calls[3]?.[1], calls[4]?.[1]],
    [{ event_id: 3, error: 'x:unknown' }, { ids: [4, 5] }],
  );
  const parked = JSON.parse(lines[0] ?? '{}');
  assertEquals([parked.event, parked.id, parked.event_type], ['event_parked', 3, 'follow.created']);

  // send-push as the server, no body; a failure is logged, never thrown.
  await a.sendPushes();
  assertEquals(invoked, [['send-push', {}, SEND_PUSH_TIMEOUT_MS]]);
  const push = JSON.parse(lines[1] ?? '{}');
  assertEquals(
    [push.level, push.event, push.code],
    ['warn', 'send_push_failed', 'provider_unavailable'],
  );
});

Deno.test(
  'the screen-content route sends the event, waits a little past the provider, passes on failures',
  async () => {
    const invoked: Array<[string, unknown, number]> = [];
    let reply: Result<unknown> = ok({ state: 'passed' });
    let limitReads = 0;
    const routes = makeRoutes(
      (fn, body, timeoutMs) => {
        invoked.push([fn, body, timeoutMs]);
        return Promise.resolve(reply);
      },
      () => {
        limitReads++;
        return Promise.resolve(ok(5000));
      },
      () => Promise.resolve(ok(0)),
      () => Promise.resolve(ok(0)),
    );
    const e = { ...event(4, 'post.published'), payload: { post_id: 'p1', state: 'held' } };
    assertEquals(await routes['screen-content'](e), ok(null));
    assertEquals(invoked, [
      [
        'screen-content',
        { event_type: 'post.published', payload: { post_id: 'p1', state: 'held' } },
        5000 + INVOKE_MARGIN_MS,
      ],
    ]);
    reply = err('provider_unavailable');
    assertEquals(await routes['screen-content'](e), err('provider_unavailable'));
    assertEquals(limitReads, 1);

    const fallback = makeRoutes(
      (fn, body, timeoutMs) => {
        invoked.push([fn, body, timeoutMs]);
        return Promise.resolve(ok(null));
      },
      () => Promise.resolve(err('network')),
      () => Promise.resolve(ok(0)),
      () => Promise.resolve(ok(0)),
    );
    await fallback['screen-content'](e);
    assertEquals(invoked.at(-1)?.[2], DEFAULT_SCREENING_TIMEOUT_MS + INVOKE_MARGIN_MS);
  },
);

Deno.test('the notifications route delivers by event id and passes on failures', async () => {
  let reply: Result<unknown> = ok(2);
  const ids: number[] = [];
  const routes = makeRoutes(
    () => Promise.resolve(ok(null)),
    () => Promise.resolve(ok(5000)),
    (id) => {
      ids.push(id);
      return Promise.resolve(reply);
    },
    () => Promise.resolve(ok(0)),
  );
  assertEquals(await routes['notifications.deliver'](event(9, 'message.sent')), ok(null));
  reply = err('network');
  assertEquals(await routes['notifications.deliver'](event(9, 'message.sent')), err('network'));
  assertEquals(ids, [9, 9]);
});

Deno.test('the forget-devices route drops tokens by event id', async () => {
  const ids: number[] = [];
  let reply: Result<unknown> = ok(2);
  const routes = makeRoutes(
    () => Promise.resolve(ok(null)),
    () => Promise.resolve(ok(5000)),
    () => Promise.resolve(ok(0)),
    (id) => {
      ids.push(id);
      return Promise.resolve(reply);
    },
  );
  const e = event(6, 'account.deletion_requested');
  assertEquals(await routes['notifications.forget_devices'](e), ok(null));
  reply = err('network');
  assertEquals(await routes['notifications.forget_devices'](e), err('network'));
  assertEquals(ids, [6, 6]);
});
