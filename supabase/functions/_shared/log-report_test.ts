import { assertEquals } from '@std/assert';
import { crashFields, mayTell } from './crash.ts';
import { FIELDS, makeLogReport, MAX_LINES, type ReportDeps } from './log-report.ts';
import { type LogLevel, makeLogger } from './log.ts';

const DSN = 'https://abc123@o42.ingest.us.sentry.io/99';

function setup(
  env: Record<string, string> = {},
  answer: () => Promise<Response> = okay,
  fn = 'send-push',
) {
  const values: Record<string, string> = { KV_SENTRY_DSN: DSN, KV_ENVIRONMENT: 'dev', ...env };
  const sent: { url: string; body: string }[] = [];
  const local: string[] = [];
  const work: Promise<void>[] = [];
  let gathered = () => {};
  const deps: ReportDeps = {
    env: (name) => values[name],
    fetch: (url, init) => {
      sent.push({ url: String(url), body: String(init?.body) });
      return answer();
    },
    now: () => new Date('2026-12-28T12:00:00Z'),
    later: (w) => work.push(w),
    gather: () => new Promise((resolve) => (gathered = resolve)),
  };
  const report = makeLogReport(fn, (level, event) => local.push(`${level} ${event}`), deps);
  return {
    report,
    sent,
    local,
    work,
    /** The gathering time is over. */
    flush: async () => {
      gathered();
      await Promise.all(work);
    },
    lines: () => sent.flatMap(({ body }) => JSON.parse(body.split('\n')[2] ?? '').items ?? []),
  };
}
const okay = () => Promise.resolve(new Response('{}'));

const values = (line: { attributes: Record<string, { value: unknown }> }) =>
  Object.fromEntries(Object.entries(line.attributes).map(([name, a]) => [name, a.value]));

Deno.test('a warning goes to Sentry in the shape its own kit sends', async () => {
  const t = setup();
  t.report('warn', 'push_provider_refused', { status: 400, bad_token: true });
  assertEquals(t.sent, [], 'not before the gathering is over');
  await t.flush();
  assertEquals(t.sent.length, 1);
  assertEquals(t.sent[0]?.url, 'https://o42.ingest.us.sentry.io/api/99/envelope/');
  const [head, item, payload, ...rest] = (t.sent[0]?.body ?? '')
    .split('\n')
    .map((l) => JSON.parse(l));
  assertEquals([head, rest], [{ sent_at: '2026-12-28T12:00:00.000Z' }, []]);
  assertEquals(item, {
    type: 'log',
    item_count: 1,
    content_type: 'application/vnd.sentry.items.log+json',
  });
  assertEquals(payload, {
    version: 2,
    items: [
      {
        timestamp: 1798459200,
        trace_id: payload.items[0].trace_id,
        level: 'warn',
        severity_number: 13,
        body: 'send-push: push_provider_refused',
        attributes: {
          'sentry.environment': { value: 'dev', type: 'string' },
          function: { value: 'send-push', type: 'string' },
          event: { value: 'push_provider_refused', type: 'string' },
          times: { value: 1, type: 'integer' },
          status: { value: 400, type: 'integer' },
          bad_token: { value: true, type: 'boolean' },
        },
      },
    ],
  });
  assertEquals(/^[0-9a-f]{32}$/.test(payload.items[0].trace_id), true);
});

Deno.test('nothing about a member goes out, under any field', async () => {
  const secrets = [
    'marie@example.com',
    'Marie Laveau',
    '3f2b8c1e-6a7d-4e5f-9b0a-1c2d3e4f5a6b',
    'af2b8c1e-6a7d-4e5f-9b0a-1c2d3e4f5a6b',
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c2lnbmF0dXJl'].join('.'),
    'What I wrote in my post',
    'https://example.com/a?b=c',
    '504-555-0100',
    '48213377',
  ];
  // The whole list, so that a new field is looked at here too: can it hold an ID or a name?
  const listed = [
    ...['apple_error', 'bad_token', 'bucket', 'caller', 'channel', 'code', 'codes', 'count'],
    ...['days', 'event_type', 'kind', 'left', 'list', 'place', 'reason', 'refused', 'status'],
    ...['step', 'story'],
  ];
  assertEquals(Object.keys(FIELDS).sort(), listed);
  // And the ones our functions log today that stay here, and an unknown one.
  const names = [
    ...listed,
    ...['account_id', 'id', 'run_id', 'erasure_id', 'submission_id', 'error', 'name', 'toString'],
  ];
  const t = setup({ KV_ENVIRONMENT: 'marie@example.com' });
  for (const s of secrets) {
    t.report('error', 'account_failed', Object.fromEntries(names.map((name) => [name, s])));
    t.report('error', 'account_failed', { codes: ['network', s], [s]: 1, code: { text: s } });
  }
  // A name with no space passes as a code does. So a field that may hold one is not listed.
  t.report('error', 'account_failed', { account_id: 'marie_laveau', issue_number: 48213 });
  await t.flush();
  const [line, ...more] = t.lines();
  assertEquals(more, []);
  assertEquals(values(line), {
    'sentry.environment': 'unknown',
    function: 'send-push',
    event: 'account_failed',
    times: secrets.length * 2 + 1,
  });
});

Deno.test('codes with their step, lists of codes and counts go along', async () => {
  const t = setup();
  const fields = {
    code: 'notifications.deliver:timeout',
    codes: ['DeviceNotRegistered', 'unknown'],
    event_type: 'post.published',
    bucket: 'post-photos',
    count: 0,
  };
  t.report('error', 'push_ticket_errors', fields);
  await t.flush();
  for (const same of ['mail:http_403', 'screen-content:circuit_open', 'writer:gate:not_active']) {
    t.report('warn', 'event_parked', { code: same });
    await t.flush();
    assertEquals(values(t.lines().at(-1)).code, same);
  }
  const { code, codes, event_type, bucket, count } = values(t.lines()[0]);
  assertEquals(
    [code, codes, event_type, bucket, count],
    [
      'notifications.deliver:timeout',
      'DeviceNotRegistered,unknown',
      'post.published',
      'post-photos',
      0,
    ],
  );
});

Deno.test('what others cause at will, and routine lines, stay here', async () => {
  const t = setup();
  const quiet: [LogLevel, string, Record<string, unknown>][] = [
    ['info', 'handled', { caller: 'cron', code: 'ok' }],
    ['debug', 'sample', {}],
    ['warn', 'caller_refused', { code: 'unauthenticated' }],
    ['warn', 'body_refused', { code: 'body_too_large' }],
    ['warn', 'apple_token_limited', { account_id: 'x' }],
    ['warn', 'handled', { caller: 'member', code: 'timeout' }],
    ['warn', 'handled', { caller: 'visitor', code: 'unknown' }],
    ['warn', 'handled', { caller: 'member', code: 'rate_limited' }],
    ['warn', 'handled', { caller: 'member', code: 'rules_not_accepted' }],
  ];
  for (const [level, event, fields] of quiet) t.report(level, event, fields);
  assertEquals(t.work, []);

  t.report('warn', 'handled', { caller: 'member', code: 'provider_unavailable' });
  t.report('warn', 'handled', { caller: 'cron', code: 'rate_limited' });
  t.report('error', 'handler_threw', { error: 'Marie wrote: allons' });
  await t.flush();
  assertEquals(
    t.lines().map((l: { attributes: Record<string, { value: unknown }> }) => {
      const { event, caller, code, error } = values(l);
      return [event, caller, code, error];
    }),
    [
      ['handled', 'member', 'provider_unavailable', undefined],
      ['handled', 'cron', 'rate_limited', undefined],
      ['handler_threw', undefined, undefined, undefined],
    ],
  );
});

Deno.test('a run that warns a lot sends once, counts repeats, and stops at a limit', async () => {
  const t = setup();
  for (let i = 0; i < 300; i++) t.report('warn', 'item_skipped', { index: i, reason: 'no_link' });
  for (let i = 0; i < MAX_LINES + 4; i++) t.report('warn', 'photo_not_read', { count: i });
  await t.flush();
  assertEquals([t.sent.length, t.lines().length], [1, MAX_LINES]);
  assertEquals(values(t.lines()[0]).times, 300);
  assertEquals(t.local, ['warn logs_left_out']);

  // What comes after is a sending of its own.
  t.report('warn', 'item_skipped', { reason: 'no_link' });
  await t.flush();
  assertEquals([t.sent.length, values(t.lines().at(-1)).times], [2, 1]);
});

Deno.test('trouble with Sentry is told once, here, and reaches no function', async () => {
  for (const answer of [
    () => Promise.resolve(new Response('', { status: 429 })),
    () => Promise.reject(new TypeError('down')),
  ]) {
    const t = setup({}, answer);
    t.report('error', 'run_not_recorded', { code: 'network' });
    await t.flush();
    assertEquals([t.sent.length, t.local], [1, ['error logs_not_sent']]);
  }
  for (const dsn of ['', 'not a dsn']) {
    const t = setup({ KV_SENTRY_DSN: dsn });
    t.report('error', 'run_not_recorded', { code: 'network' });
    assertEquals([t.work, t.local], [[], []]);
  }
  const broken = setup();
  const local: string[] = [];
  const report = makeLogReport('x', (_level, event) => local.push(event), {
    env: () => {
      throw new Error('no permission');
    },
    fetch,
    now: () => new Date(),
    later: () => {},
    gather: () => Promise.resolve(),
  });
  report('error', 'run_not_recorded', {});
  assertEquals([local, broken.sent], [['logs_not_sent'], []]);
});

Deno.test('every function’s logger reports, and asks the runtime to wait for it', async () => {
  const values: Record<string, string> = { KV_SENTRY_DSN: DSN, KV_ENVIRONMENT: 'dev' };
  const lines: string[] = [];
  const sent: string[] = [];
  const work: Promise<void>[] = [];
  const world = globalThis as { EdgeRuntime?: unknown };
  const before = { log: console.log, fetch: globalThis.fetch, get: Deno.env.get };
  console.log = (line: string) => lines.push(line);
  globalThis.fetch = (_url, init) => {
    sent.push(String(init?.body));
    return okay();
  };
  Deno.env.get = (name) => values[name];
  world.EdgeRuntime = { waitUntil: (w: Promise<void>) => work.push(w) };
  try {
    const log = makeLogger('media-cleanup');
    log('info', 'handled', { caller: 'cron', code: 'ok' });
    log('error', 'run_not_recorded', { run_id: 7, code: 'network' });
    await Promise.all(work);
  } finally {
    console.log = before.log;
    globalThis.fetch = before.fetch;
    Deno.env.get = before.get;
    delete world.EdgeRuntime;
  }
  assertEquals([work.length, sent.length], [1, 1]);
  assertEquals(sent[0]?.includes('media-cleanup: run_not_recorded'), true);
  assertEquals(
    lines.map((line) => JSON.parse(line)).map(({ event, run_id }) => [event, run_id]),
    [
      ['handled', undefined],
      ['run_not_recorded', 7],
    ],
  );
});

const boom = (message: string, make: (m: string) => unknown = (m) => new TypeError(m)) => {
  try {
    throw make(message);
  } catch (e) {
    return crashFields(e);
  }
};
const errors = (sent: { body: string }[]) =>
  sent
    .map(({ body }) => body.split('\n').map((l) => JSON.parse(l)))
    .filter(([, item]) => item.type === 'event')
    .map(([head, , event]) => ({ head, event }));

Deno.test('a function that threw is an error with our file and line, and no message', async () => {
  const t = setup();
  t.report('error', 'handler_threw', boom('Marie wrote\n    at evil (file:///x/a/b.ts:1:2)'));
  await t.flush();
  const [{ head, event }] = errors(t.sent) as [ReturnType<typeof errors>[number]];
  assertEquals(head.event_id, event.event_id);
  assertEquals(event.exception.values.length, 1);
  const { type, stacktrace } = event.exception.values[0];
  assertEquals(type, 'TypeError');
  const inner = stacktrace.frames.at(-1);
  assertEquals(
    [inner.filename, inner.function, inner.in_app],
    ['_shared/log-report_test.ts', 'make', true],
  );
  assertEquals(event.fingerprint, ['send-push', 'TypeError', '_shared/log-report_test.ts', 'make']);
  assertEquals([event.environment, event.tags], ['dev', { function: 'send-push' }]);
  // An error that says nothing still has its place.
  assertEquals(String(boom('').place).startsWith('_shared/log-report_test.ts:'), true);
  // The line in the log says what and where as well.
  const line = values(t.lines()[0]);
  assertEquals([line.kind, line.place], ['TypeError', `${inner.filename}:${inner.lineno}`]);
  const out = t.sent.map(({ body }) => body).join();
  assertEquals([/Marie|evil|a\/b\.ts/.test(out)], [false]);
});

Deno.test('what can’t be told from the message leaves no place, and no word of it', async () => {
  const t = setup({}, okay, 'ping');
  const odd = Object.assign(new Error('before'), { name: 'Marie Laveau', message: 'after' });
  t.report('error', 'handler_threw', crashFields(odd));
  t.report('error', 'handler_threw', crashFields('Marie wrote this'));
  t.report('error', 'handler_threw', {
    kind: 'X',
    stack: ['Marie', 'a/b.ts:1:2 what I wrote, all'],
  });
  await t.flush();
  assertEquals(
    errors(t.sent).map(({ event }) => [event.exception.values[0].type, event.fingerprint.length]),
    [
      ['Error', 2],
      ['Thrown', 2],
      ['X', 2],
    ],
  );
  assertEquals(
    t.sent.some(({ body }) => /Marie|wrote/.test(body)),
    false,
  );
});

Deno.test(
  'the same crash is one error an hour, though each request makes its own log',
  async () => {
    const crash = boom('again', (m) => new RangeError(m));
    const sent = [];
    for (let i = 0; i < 3; i++) {
      const t = setup({}, okay, 'unfurl-link');
      t.report('error', 'handler_threw', crash);
      await t.flush();
      assertEquals(t.lines().length, 1, 'the line in the log goes each time');
      sent.push(errors(t.sent).length);
    }
    assertEquals(sent, [1, 0, 0]);
  },
);

Deno.test('after an hour it is told again, and a job of every minute tells few', () => {
  const at = (time: string) => new Date(`2026-12-29T${time}Z`);
  const last = new Map<string, number>();
  const tell = (key: string, time: string) => mayTell('unfurl-link', key, at(time), last);
  assertEquals(
    [tell('a', '10:30:00'), tell('a', '11:29:59'), tell('b', '11:29:59'), tell('a', '11:30:00')],
    [true, false, true, true],
  );
  // A new worker each time: only the minute holds these back.
  const told = (fn: string, every: number) =>
    Array.from({ length: 60 / every }, (_, i) =>
      mayTell(fn, 'a', new Date(Date.UTC(2026, 11, 29, 10, i * every)), new Map()),
    ).filter(Boolean).length;
  assertEquals(
    [told('send-push', 1), told('dispatch-events', 1), told('health-watch', 5), told('health', 1)],
    [1, 1, 1, 1],
  );
  // The robots run every 15 minutes at a minute that nobody chose, so each crash goes.
  assertEquals(told('robot-check', 15), 4);
});
