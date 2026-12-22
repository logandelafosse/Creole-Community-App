import { assertEquals } from '@std/assert';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { EXPO_RECEIPTS_URL, EXPO_SEND_URL, makeAdapter, type PushDeps } from './adapter.ts';
import {
  handle,
  parse,
  type PushAdapter,
  type PushJob,
  type PushMessage,
  type PushReport,
  type Receipt,
  SEND_BUDGET_MS,
  SEND_CHUNK,
  spec,
  type Ticket,
} from './handler.ts';

const job = (id: string, over: Partial<PushJob> = {}): PushJob => ({
  notification_id: id,
  queued_at: `2026-12-18T10:00:0${id.length}Z`,
  type: 'new_follower',
  lang: null,
  tokens: [`tok-${id}`],
  params: { name: 'Ana' },
  data: { notification_id: id, type: 'new_follower', subject_type: 'actor', subject_id: 'x' },
  lease: 'lease-1',
  ...over,
});

type Fake = PushAdapter & {
  sent: PushMessage[][];
  reports: PushReport[];
  recorded: Receipt[][];
  asked: string[][];
  runs: Array<{ id: number; status: string; stats: unknown; error?: string }>;
};

function fake(opts: {
  jobs?: PushJob[];
  claim?: Result<PushJob[]>;
  tickets?: (m: PushMessage, i: number) => Ticket;
  send?: (batch: number, messages: PushMessage[]) => Result<null> | null;
  due?: Result<string[]>;
  receipts?: Result<Receipt[]>;
  /** Milliseconds each send moves the clock on (0 unless set). */
  sendMs?: number;
  startRun?: Result<number>;
  /** Throws from claim, as a bug would. */
  claimThrows?: boolean;
}): Fake {
  let clock = 0;
  let batch = 0;
  const f: Fake = {
    sent: [],
    reports: [],
    recorded: [],
    asked: [],
    runs: [],
    now: () => clock,
    startRun: () => Promise.resolve(opts.startRun ?? ok(7)),
    finishRun: (id, status, stats, error) => {
      f.runs.push(error === undefined ? { id, status, stats } : { id, status, stats, error });
      return Promise.resolve(ok(null));
    },
    receiptsDue: () => Promise.resolve(opts.due ?? ok([])),
    getReceipts: (ids) => {
      f.asked.push(ids);
      return Promise.resolve(opts.receipts ?? ok([]));
    },
    recordReceipts: (r) => {
      f.recorded.push(r);
      return Promise.resolve(ok(r.filter((x) => x.error === 'DeviceNotRegistered').length));
    },
    claim: () => {
      if (opts.claimThrows) return Promise.reject(new Error('boom'));
      return Promise.resolve(opts.claim ?? ok(opts.jobs ?? []));
    },
    send: (messages) => {
      clock += opts.sendMs ?? 0;
      const failure = opts.send?.(batch++, messages);
      if (failure && !failure.ok) return Promise.resolve(failure);
      f.sent.push(messages);
      return Promise.resolve(
        ok(messages.map((m, i) => opts.tickets?.(m, i) ?? { ok: true, id: `t-${m.to}` })),
      );
    },
    done: (report) => {
      f.reports.push(report);
      return Promise.resolve(ok(report.dead.length));
    },
  };
  return f;
}

Deno.test('send-push is for the server and cron, with an empty body', () => {
  assertEquals(spec.callers, ['service', 'cron']);
  assertEquals(parse(null), ok({}));
  assertEquals(parse({}), ok({}));
  assertEquals(parse([]), err('invalid'));
});

Deno.test('each queued push goes to every device, rendered in English by default', async () => {
  const f = fake({ jobs: [job('a', { tokens: ['tok-1', 'tok-2'] })] });
  const res = await handle({}, f);
  assertEquals(res.ok, true);
  assertEquals(f.sent.length, 1);
  assertEquals(
    f.sent[0]?.map((m) => [m.to, m.title, m.body]),
    [
      ['tok-1', 'New follower', 'Ana started following you.'],
      ['tok-2', 'New follower', 'Ana started following you.'],
    ],
  );
  assertEquals(f.sent[0]?.[0]?.data, job('a').data);
  assertEquals(f.reports, [
    {
      sent: [{ notification_id: 'a', queued_at: job('a').queued_at }],
      tickets: [
        { ticket_id: 't-tok-1', token: 'tok-1' },
        { ticket_id: 't-tok-2', token: 'tok-2' },
      ],
      dead: [],
      release: [],
      lease: 'lease-1',
    },
  ]);
});

Deno.test('the text uses the UI language only where checked, else English', async () => {
  const f = fake({ jobs: [job('a', { lang: 'fr' }), job('bb', { lang: 'lou' })] });
  await handle({}, f);
  assertEquals(
    f.sent[0]?.map((m) => m.title),
    ['New follower', 'New follower'],
  );
});

Deno.test('a message push names the sender and never carries the message', async () => {
  const f = fake({
    jobs: [
      job('m', {
        type: 'new_message',
        // Params never hold text; even if they did, the catalog text has no slot for it.
        params: { name: 'Ana', text: 'Meet me at the dance' },
        data: { notification_id: 'm', type: 'new_message', subject_type: 'conversation' },
      }),
    ],
  });
  await handle({}, f);
  const message = f.sent[0]?.[0];
  assertEquals([message?.title, message?.body], ['New message', 'Ana sent you a message.']);
  assertEquals(JSON.stringify(f.sent).includes('Meet me'), false);
});

Deno.test('a gone actor reads as someone; a type with no text is dropped unsent', async () => {
  const f = fake({ jobs: [job('a', { params: {} }), job('bb', { type: 'event_change' })] });
  const res = await handle({}, f);
  assertEquals(
    f.sent[0]?.map((m) => m.body),
    ['Someone started following you.'],
  );
  assertEquals(f.reports[0]?.sent.map((s) => s.notification_id).sort(), ['a', 'bb']);
  assertEquals(res.ok && res.value.skipped, 1);
});

Deno.test('a device Expo says is not registered loses its token', async () => {
  const f = fake({
    jobs: [job('a', { tokens: ['tok-dead', 'tok-ok'] })],
    tickets: (m) =>
      m.to === 'tok-dead' ? { ok: false, error: 'DeviceNotRegistered' } : { ok: true, id: 't-1' },
  });
  const res = await handle({}, f);
  assertEquals(f.reports[0]?.dead, ['tok-dead']);
  assertEquals(f.reports[0]?.tickets, [{ ticket_id: 't-1', token: 'tok-ok' }]);
  assertEquals(res.ok && [res.value.sent, res.value.dead, res.value.failed], [1, 1, 0]);
});

Deno.test('another ticket error counts as failed and is not retried', async () => {
  const f = fake({ jobs: [job('a')], tickets: () => ({ ok: false, error: 'MessageTooBig' }) });
  const res = await handle({}, f);
  assertEquals(f.reports[0]?.sent.length, 1);
  assertEquals(f.reports[0]?.dead, []);
  assertEquals(res.ok && res.value.failed, 1);
});

Deno.test('messages go in chunks of 100; a failed chunk hands its pushes back', async () => {
  const tokens = Array.from({ length: SEND_CHUNK + 1 }, (_, i) => `tok-${i}`);
  const f = fake({
    jobs: [
      job('a', { tokens: tokens.slice(0, SEND_CHUNK) }),
      job('bb', { tokens: [tokens[SEND_CHUNK]!] }),
    ],
    send: (batch) => (batch === 1 ? err('provider_unavailable') : null),
  });
  assertEquals(await handle({}, f), err('provider_unavailable'));
  assertEquals(
    f.sent.map((b) => b.length),
    [SEND_CHUNK],
  );
  assertEquals(
    f.reports[0]?.sent.map((s) => s.notification_id),
    ['a'],
  );
  // Handed back, so the next run (the cron tick each minute) takes it.
  assertEquals(f.reports[0]?.release, ['bb']);
});

Deno.test(
  'a refused chunk goes again one message at a time, so one bad message blocks nothing',
  async () => {
    const f = fake({
      jobs: [job('a', { tokens: ['tok-1', 'tok-bad'] }), job('bb', { tokens: ['tok-2'] })],
      // Expo refuses any request that holds the bad message, for a reason
      // other than its token.
      send: (_batch, messages) =>
        messages.some((m) => m.to === 'tok-bad') ? err('provider_refused') : null,
    });
    const res = await handle({}, f);
    assertEquals(
      f.sent.map((b) => b.map((m) => m.to)),
      [['tok-1'], ['tok-2']],
    );
    // Failed for good, but only Expo calling the token dead removes it.
    assertEquals(f.reports[0]?.dead, []);
    assertEquals(
      f.reports[0]?.sent.map((s) => s.notification_id),
      ['a', 'bb'],
    );
    assertEquals(f.reports[0]?.release, []);
    assertEquals(res.ok && [res.value.sent, res.value.dead, res.value.failed], [2, 0, 1]);
  },
);

Deno.test('a message Expo refuses alone as not registered loses its token', async () => {
  const f = fake({
    jobs: [job('a', { tokens: ['tok-1', 'tok-bad'] })],
    send: (_batch, messages) =>
      messages.length > 1
        ? err('provider_refused')
        : messages[0]?.to === 'tok-bad'
          ? err('provider_bad_token')
          : null,
  });
  const res = await handle({}, f);
  assertEquals(f.reports[0]?.dead, ['tok-bad']);
  assertEquals(
    f.reports[0]?.sent.map((s) => s.notification_id),
    ['a'],
  );
  assertEquals(res.ok && [res.value.sent, res.value.failed], [1, 0]);
});

Deno.test(
  'a reply with the wrong number of tickets is not sent again and keeps the tokens',
  async () => {
    const f = fake({
      jobs: [job('a', { tokens: ['tok-1', 'tok-2'] }), job('bb')],
      send: (batch) => (batch === 0 ? err('provider_mismatch') : null),
    });
    const res = await handle({}, f);
    // Expo may have sent them: no second request, so no second push.
    assertEquals(f.sent, []);
    assertEquals([f.reports[0]?.dead, f.reports[0]?.tickets, f.reports[0]?.release], [[], [], []]);
    assertEquals(
      f.reports[0]?.sent.map((s) => s.notification_id),
      ['a', 'bb'],
    );
    assertEquals(res.ok && [res.value.sent, res.value.failed], [0, 3]);
  },
);

Deno.test('a run starts no request after its time budget and hands the rest back', async () => {
  const tokens = Array.from({ length: SEND_CHUNK + 1 }, (_, i) => `tok-${i}`);
  const f = fake({
    jobs: [
      job('a', { tokens: tokens.slice(0, SEND_CHUNK) }),
      job('bb', { tokens: [tokens[SEND_CHUNK]!] }),
    ],
    sendMs: SEND_BUDGET_MS,
  });
  const res = await handle({}, f);
  assertEquals(
    f.sent.map((b) => b.length),
    [SEND_CHUNK],
  );
  assertEquals(
    f.reports[0]?.sent.map((s) => s.notification_id),
    ['a'],
  );
  // Handed back with the claim's lease token, so only this claim's lease is dropped.
  assertEquals([f.reports[0]?.release, f.reports[0]?.lease], [['bb'], 'lease-1']);
  // Out of time is no failure: the next run takes the rest.
  assertEquals(res.ok && [res.value.sent, res.value.released], [SEND_CHUNK, 1]);
});

Deno.test('the budget also stops sending one message at a time', async () => {
  const f = fake({
    jobs: [job('a', { tokens: ['tok-1', 'tok-2'] }), job('bb', { tokens: ['tok-3'] })],
    send: (batch) => (batch === 0 ? err('provider_refused') : null),
    sendMs: SEND_BUDGET_MS / 2,
  });
  const res = await handle({}, f);
  // The refused chunk and one message fit in the budget; the rest wait.
  assertEquals(
    f.sent.map((b) => b.map((m) => m.to)),
    [['tok-1']],
  );
  assertEquals(f.reports[0]?.release, ['a', 'bb']);
  assertEquals(res.ok, true);
});

Deno.test(
  'an outage while sending one at a time ends the run and hands back the rest',
  async () => {
    const f = fake({
      jobs: [job('a', { tokens: ['tok-1', 'tok-bad'] }), job('bb', { tokens: ['tok-2'] })],
      send: (batch, messages) =>
        batch === 0 || messages.some((m) => m.to === 'tok-bad')
          ? err(batch === 0 ? 'provider_refused' : 'timeout')
          : null,
    });
    assertEquals(await handle({}, f), err('timeout'));
    assertEquals(f.reports[0]?.sent, []);
    assertEquals(f.reports[0]?.tickets, [{ ticket_id: 't-tok-1', token: 'tok-1' }]);
    assertEquals(f.reports[0]?.release, ['a', 'bb']);
  },
);

Deno.test('a push Expo asks to slow down for stays queued', async () => {
  const f = fake({
    jobs: [job('a', { tokens: ['tok-1', 'tok-2'] }), job('bb')],
    tickets: (m) =>
      m.to === 'tok-2'
        ? { ok: false, error: 'MessageRateExceeded' }
        : { ok: true, id: `t-${m.to}` },
  });
  const res = await handle({}, f);
  assertEquals(
    f.reports[0]?.sent.map((s) => s.notification_id),
    ['bb'],
  );
  assertEquals(f.reports[0]?.release, ['a']);
  assertEquals(res.ok && [res.value.sent, res.value.failed, res.value.released], [2, 0, 1]);
});

Deno.test('a failed claim fails the run', async () => {
  const f = fake({ claim: err('network') });
  assertEquals(await handle({}, f), err('network'));
  assertEquals(f.reports, []);
  assertEquals(
    f.runs.map((r) => [r.id, r.status, r.error]),
    [[7, 'failed', 'network']],
  );
});

Deno.test('every run is recorded in job_runs with its counts', async () => {
  const f = fake({ jobs: [job('a'), job('bb')] });
  const res = await handle({}, f);
  assertEquals(res.ok, true);
  assertEquals(f.runs, [
    {
      id: 7,
      status: 'ok',
      stats: { claimed: 2, sent: 2, failed: 0, dead: 0, skipped: 0, released: 0, receipts: 0 },
    },
  ]);
});

Deno.test('an outage records the run as failed, with the counts so far', async () => {
  const f = fake({ jobs: [job('a')], send: () => err('provider_unavailable') });
  assertEquals(await handle({}, f), err('provider_unavailable'));
  assertEquals(f.runs.length, 1);
  assertEquals(f.runs[0]?.status, 'failed');
  assertEquals(f.runs[0]?.error, 'provider_unavailable');
  assertEquals((f.runs[0]?.stats as { claimed: number }).claimed, 1);
});

Deno.test('a run that cannot start sends nothing', async () => {
  const f = fake({ jobs: [job('a')], startRun: err('network') });
  assertEquals(await handle({}, f), err('network'));
  assertEquals(f.sent, []);
  assertEquals(f.runs, []);
});

Deno.test('a throw still records the run as failed', async () => {
  const f = fake({ claimThrows: true });
  let threw = false;
  try {
    await handle({}, f);
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
  assertEquals(
    f.runs.map((r) => [r.status, r.error]),
    [['failed', 'unknown']],
  );
});

Deno.test('nothing queued sends and reports nothing', async () => {
  const f = fake({});
  assertEquals(
    await handle({}, f),
    ok({ claimed: 0, sent: 0, failed: 0, dead: 0, skipped: 0, released: 0, receipts: 0 }),
  );
  assertEquals([f.sent, f.reports], [[], []]);
});

Deno.test('receipts that are due are read and recorded first', async () => {
  const receipts: Receipt[] = [
    { ticket_id: 't-1', status: 'ok', error: null },
    { ticket_id: 't-2', status: 'error', error: 'DeviceNotRegistered' },
  ];
  const f = fake({ due: ok(['t-1', 't-2']), receipts: ok(receipts) });
  const res = await handle({}, f);
  assertEquals(f.asked, [['t-1', 't-2']]);
  assertEquals(f.recorded, [receipts]);
  assertEquals(res.ok && [res.value.receipts, res.value.dead], [2, 1]);
});

Deno.test('a receipts failure does not stop the pushes', async () => {
  const f = fake({ due: ok(['t-1']), receipts: err('timeout'), jobs: [job('a')] });
  const res = await handle({}, f);
  assertEquals(res.ok, true);
  assertEquals(f.recorded, []);
  assertEquals(f.sent.length, 1);
});

// Adapter --------------------------------------------------------------------------

function deps(reply: (url: string, body: unknown) => Response, over: Partial<PushDeps> = {}) {
  const requests: Array<{ url: string; body: unknown; headers: Headers }> = [];
  const lines: string[] = [];
  const d: PushDeps = {
    service: () => Promise.resolve({ data: null, error: null }),
    accessToken: undefined,
    fetch: (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? 'null'));
      requests.push({ url, body, headers: new Headers(init?.headers) });
      return Promise.resolve(reply(url, body));
    },
    log: makeLogger('send-push', (l) => lines.push(l)),
    ...over,
  };
  return { d, requests, lines };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const message = (to: string): PushMessage => ({
  to,
  title: 'New message',
  body: 'Ana sent you a message.',
  data: { notification_id: 'n' },
  sound: 'default',
  priority: 'high',
});

Deno.test('the adapter sends to Expo and reads tickets in order', async () => {
  const { d, requests, lines } = deps(() =>
    json(200, {
      data: [
        { status: 'ok', id: 'abc' },
        { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
      ],
    }),
  );
  const a = makeAdapter(d);
  assertEquals(
    await a.send([message('t1'), message('t2')]),
    ok([
      { ok: true, id: 'abc' },
      { ok: false, error: 'DeviceNotRegistered' },
    ]),
  );
  assertEquals(requests[0]?.url, EXPO_SEND_URL);
  assertEquals(requests[0]?.headers.has('authorization'), false);
  // Logs carry counts and error codes only, never the text.
  assertEquals(lines.join('\n').includes('Ana'), false);
  assertEquals(lines.join('\n').includes('DeviceNotRegistered'), true);
});

Deno.test('a ticket refusing the credentials is logged as an error, codes only', async () => {
  const { d, lines } = deps(() =>
    json(200, {
      data: [{ status: 'error', message: 'Ana', details: { error: 'InvalidCredentials' } }],
    }),
  );
  await makeAdapter(d).send([message('ExpoPushToken[t1]')]);
  const errors = lines.map((l) => JSON.parse(l)).filter((l) => l.level === 'error');
  assertEquals(errors.length, 1);
  assertEquals(errors[0]?.codes, ['InvalidCredentials']);
  assertEquals(lines.join('\n').includes('Ana'), false);
  assertEquals(lines.join('\n').includes('ExpoPushToken'), false);
});

Deno.test('the adapter sends the access token only when it is set', async () => {
  const { d, requests } = deps(() => json(200, { data: [{ status: 'ok', id: 'a' }] }), {
    accessToken: ['expo', 'test', 'value'].join('-'),
  });
  await makeAdapter(d).send([message('t1')]);
  assertEquals(requests[0]?.headers.get('authorization'), 'Bearer expo-test-value');
});

Deno.test('Expo outages and refusals become codes', async () => {
  const cases: Array<[Response | Error, string]> = [
    [json(503, {}), 'provider_unavailable'],
    [json(429, {}), 'provider_unavailable'],
    [json(401, {}), 'provider_config'],
    [json(400, { errors: [] }), 'provider_refused'],
    [json(400, { errors: [{ code: 'VALIDATION_ERROR', message: 'x' }] }), 'provider_refused'],
    [
      json(400, {
        errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS', details: { '@a/b': ['t1'] } }],
      }),
      'provider_refused',
    ],
    [
      json(400, {
        errors: [{ code: 'X', message: 'x', details: { error: 'DeviceNotRegistered' } }],
      }),
      'provider_bad_token',
    ],
    [json(200, {}), 'provider_refused'],
    [json(200, { data: [] }), 'provider_mismatch'],
    [
      json(200, {
        data: [
          { status: 'ok', id: 'a' },
          { status: 'ok', id: 'b' },
        ],
      }),
      'provider_mismatch',
    ],
    [new TypeError('down'), 'network'],
  ];
  for (const [reply, code] of cases) {
    const { d } = deps(() => {
      if (reply instanceof Error) throw reply;
      return reply;
    });
    assertEquals(await makeAdapter(d).send([message('t1')]), err(code), code);
  }
});

Deno.test('the adapter reads receipts by id, leaving out ones not ready', async () => {
  const { d, requests } = deps(() =>
    json(200, {
      data: {
        a: { status: 'ok' },
        b: { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
      },
    }),
  );
  assertEquals(
    await makeAdapter(d).getReceipts(['a', 'b', 'c']),
    ok([
      { ticket_id: 'a', status: 'ok', error: null },
      { ticket_id: 'b', status: 'error', error: 'DeviceNotRegistered' },
    ]),
  );
  assertEquals(
    [requests[0]?.url, requests[0]?.body],
    [EXPO_RECEIPTS_URL, { ids: ['a', 'b', 'c'] }],
  );
});

Deno.test('the adapter calls the push RPCs', async () => {
  const calls: Array<[string, unknown]> = [];
  const { d } = deps(() => json(200, {}), {
    service: (fn, args) => {
      calls.push([fn, args]);
      const data =
        fn === 'push_receipts_due'
          ? ['t']
          : fn === 'push_claim' || fn === 'job_finish'
            ? null
            : fn === 'job_start'
              ? 7
              : 1;
      return Promise.resolve({ data, error: null });
    },
  });
  const a = makeAdapter(d);
  assertEquals(typeof a.now(), 'number');
  assertEquals(await a.receiptsDue(), ok(['t']));
  assertEquals(await a.claim(), ok([]));
  const report = { sent: [], tickets: [], dead: ['x'], release: [], lease: 'l' };
  assertEquals(await a.done(report), ok(1));
  assertEquals(await a.recordReceipts([]), ok(1));
  assertEquals(await a.startRun(), ok(7));
  const stats = { claimed: 0, sent: 0, failed: 0, dead: 0, skipped: 0, released: 0, receipts: 0 };
  assertEquals(await a.finishRun(7, 'failed', stats, 'network'), ok(null));
  assertEquals(calls, [
    ['push_receipts_due', {}],
    ['push_claim', {}],
    ['push_done', { report }],
    ['record_receipts', { receipts: [] }],
    ['job_start', { job: 'send-push' }],
    ['job_finish', { run_id: 7, status: 'failed', stats, error: 'network' }],
  ]);
});
