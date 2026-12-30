import { assertEquals, assertMatch, assertStringIncludes } from '@std/assert';
import { MAX_SPANS, parentOf, requestName, traced, tracedFetch, type TraceDeps } from './trace.ts';

const DSN = 'https://abc123@o42.ingest.us.sentry.io/99';
const PROJECT = 'https://abcdefgh.supabase.co';
const ID = '0b4c8a52-7f0e-4d6b-9a53-1f2e3d4c5b6a';
const PARENT = { id: 'a'.repeat(32), spanId: 'b'.repeat(16) };

function setup(env: Record<string, string> = {}, random = 0) {
  const values: Record<string, string> = {
    KV_SENTRY_DSN: DSN,
    KV_ENVIRONMENT: 'dev',
    SUPABASE_URL: PROJECT,
    ...env,
  };
  const sent: { url: string; body: string }[] = [];
  const work: Promise<void>[] = [];
  let ms = Date.parse('2026-12-30T12:00:00Z');
  const deps: TraceDeps = {
    env: (name) => values[name],
    fetch: (url, init) => {
      sent.push({ url: String(url), body: String(init?.body) });
      return Promise.resolve(new Response('{}'));
    },
    // Each look at the clock is 10 ms after the last.
    now: () => new Date((ms += 10)),
    later: (w) => work.push(w),
    random: () => random,
  };
  /** What the function's own calls reached, and with which headers. */
  const reached: { url: string; headers: Headers }[] = [];
  const call = tracedFetch((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    reached.push({ url, headers: new Headers(init?.headers) });
    if (url.includes('down')) return Promise.reject(new TypeError(`no route to ${url}`));
    return Promise.resolve(new Response('{}', { status: url.includes('refused') ? 403 : 200 }));
  }, deps);
  return { deps, sent, work, call, reached, events: () => sent.map((s) => eventOf(s.body)) };
}

// deno-lint-ignore no-explicit-any
const eventOf = (body: string): any => JSON.parse(body.split('\n')[2] ?? '');
const ask = (headers: Record<string, string> = {}, method = 'POST') =>
  new Request('https://x.test/', { method, headers });
const okay = () => Promise.resolve(new Response('{}'));

Deno.test('a request goes to Sentry as one trace, with a span for each call', async () => {
  const t = setup();
  const res = await traced(
    'unfurl-link',
    ask(),
    async () => {
      await t.call(`${PROJECT}/rest/v1/rpc/cached_preview`, { method: 'POST' });
      await t.call('https://refused.test/a');
      return new Response('{"ok":true}', { status: 200 });
    },
    t.deps,
  );
  assertEquals(await res.text(), '{"ok":true}');
  await Promise.all(t.work);

  assertEquals(t.sent.length, 1);
  assertEquals(t.sent[0]?.url, 'https://o42.ingest.us.sentry.io/api/99/envelope/');
  const [head, item] = (t.sent[0]?.body ?? '').split('\n').map((line) => JSON.parse(line));
  const [event] = t.events();
  assertEquals(item, { type: 'transaction' });
  assertEquals(head, { event_id: event.event_id, sent_at: '2026-12-30T12:00:00.060Z' });
  const { trace_id, span_id } = event.contexts.trace;
  assertMatch(trace_id, /^[0-9a-f]{32}$/);
  assertMatch(span_id, /^[0-9a-f]{16}$/);
  const span = { trace_id, parent_span_id: span_id, op: 'http.client' };
  assertEquals(event, {
    event_id: event.event_id,
    type: 'transaction',
    platform: 'javascript',
    transaction: 'unfurl-link',
    transaction_info: { source: 'custom' },
    environment: 'dev',
    start_timestamp: 1798632000.01,
    timestamp: 1798632000.06,
    tags: { function: 'unfurl-link' },
    contexts: {
      trace: {
        trace_id,
        span_id,
        op: 'function.server',
        status: 'ok',
        data: { 'http.response.status_code': 200, 'sentry.sample_rate': 1 },
      },
    },
    spans: [
      {
        ...span,
        span_id: event.spans[0].span_id,
        description: 'rpc cached_preview',
        start_timestamp: 1798632000.02,
        timestamp: 1798632000.03,
        status: 'ok',
        data: { 'http.response.status_code': 200 },
      },
      {
        ...span,
        span_id: event.spans[1].span_id,
        description: 'other site',
        start_timestamp: 1798632000.04,
        timestamp: 1798632000.05,
        status: 'invalid_argument',
        data: { 'http.response.status_code': 403 },
      },
    ],
  });
});

Deno.test('nothing about a person, and no address, is in a trace', async () => {
  const t = setup();
  const secrets = ['ann@example.com', ID, 'secret-token', 'zydeco', 'annsblog', 'private-post'];
  await traced(
    'delete-account',
    ask({ authorization: 'Bearer secret-token', 'x-client-info': 'zydeco' }),
    async () => {
      const init = { method: 'POST', body: 'private-post', headers: { apikey: 'secret-token' } };
      for (const url of [
        `${PROJECT}/auth/v1/admin/users/${ID}?email=ann@example.com`,
        `${PROJECT}/auth/v1/${ID}`,
        `${PROJECT}/storage/v1/object/media/${ID}/zydeco.jpg?token=secret-token`,
        `${PROJECT}/rest/v1/profiles?id=eq.${ID}&name=eq.zydeco`,
        `${PROJECT}/rest/v1/rpc/find?q=zydeco`,
        `${PROJECT}/rest/v1/rpc/zydeco/${ID}`,
        `${PROJECT}/functions/v1/${ID}`,
        `https://ann:secret-token@annsblog.example/zydeco?u=ann@example.com`,
        `https://annsblog.exp.host/${ID}`,
        `https://down.annsblog.example/private-post`,
        `not an address zydeco`,
      ]) {
        await t.call(url, init).catch(() => {});
      }
      return new Response(`{"value":"private-post ${ID}"}`);
    },
    t.deps,
  );
  await Promise.all(t.work);
  const [event] = t.events();
  assertEquals(
    event.spans.map((s: { description: string }) => s.description),
    [
      'auth admin',
      'supabase',
      'storage object',
      'supabase',
      'rpc find',
      'supabase',
      'supabase',
      'other site',
      'other site',
      'other site',
      'other site',
    ],
  );
  assertEquals(event.spans[9].status, 'unavailable');
  for (const secret of secrets) assertEquals(t.sent[0]?.body.includes(secret), false, secret);
  assertEquals(t.sent[0]?.body.includes('supabase.co'), false);
});

Deno.test('each service we call has a word', () => {
  const word = (url: string) => requestName(url, `${PROJECT}/`);
  assertEquals(word('https://exp.host/--/api/v2/push/send'), 'expo');
  assertEquals(word('https://api.github.com/repos/a/b/issues'), 'github');
  assertEquals(word('https://api.openai.com/v1/moderations'), 'openai');
  assertEquals(word('https://appleid.apple.com/auth/revoke'), 'apple');
  assertEquals(word('https://ntfy.sh/secret-topic'), 'ntfy');
  assertEquals(word('https://s3.us-west-004.backblazeb2.com/x/y.jpg'), 'backblaze');
  assertEquals(word(`${PROJECT}/functions/v1/send-push`), 'function send-push');
  assertEquals(requestName(`${PROJECT}/rest/v1/rpc/x`, undefined), 'other site');
});

Deno.test('requests that overlap keep their own calls', async () => {
  const t = setup();
  const waits: (() => void)[] = [];
  const run = (rpc: string) =>
    traced(
      'unfurl-link',
      ask(),
      async () => {
        await new Promise<void>((resolve) => waits.push(resolve));
        await t.call(`${PROJECT}/rest/v1/rpc/${rpc}`);
        return new Response(rpc);
      },
      t.deps,
    );
  const both = [run('one'), run('two')];
  waits.reverse().forEach((go) => go());
  await Promise.all(both);
  await Promise.all(t.work);
  const [a, b] = t.events();
  assertEquals([a.spans.length, b.spans.length], [1, 1]);
  assertEquals([a.spans[0].description, b.spans[0].description].sort(), ['rpc one', 'rpc two']);
  assertEquals(a.contexts.trace.trace_id === b.contexts.trace.trace_id, false);
});

Deno.test('a trace the app or another function started goes on', async () => {
  const t = setup({}, 0.99);
  const header = `${PARENT.id}-${PARENT.spanId}-1`;
  await traced(
    'dispatch-events',
    ask({ 'sentry-trace': header }),
    async () => {
      await t.call(`${PROJECT}/functions/v1/send-push`, { headers: { authorization: 'x' } });
      await t.call('https://exp.host/push');
      return new Response('{}');
    },
    t.deps,
  );
  await Promise.all(t.work);
  const [event] = t.events();
  const { trace } = event.contexts;
  assertEquals([trace.trace_id, trace.parent_span_id], [PARENT.id, PARENT.spanId]);
  assertEquals(trace.data['sentry.sample_rate'], 1);
  // Our own function gets the trace, with what it was sent before. Nobody else does.
  const [own, other] = t.reached;
  assertEquals(own?.headers.get('sentry-trace'), `${PARENT.id}-${event.spans[0].span_id}-1`);
  assertEquals(own?.headers.get('authorization'), 'x');
  assertEquals(other?.headers.has('sentry-trace'), false);

  await traced('unfurl-link', ask({ 'sentry-trace': header.replace(/1$/, '0') }), okay, t.deps);
  assertEquals(t.sent.length, 1, 'the app chose not to trace this one');
});

Deno.test('a trace header that is not one is not passed on', () => {
  const read = (value: string) => parentOf(new Headers({ 'sentry-trace': value }));
  assertEquals(read(`${PARENT.id}-${PARENT.spanId}-1`), { ...PARENT, sampled: true });
  for (const odd of ['', 'ann@example.com', PARENT.id, `${ID}-${PARENT.spanId}-1`]) {
    assertEquals(read(odd), null);
  }
});

Deno.test('what is not traced: no DSN, not chosen, refused, asked by a browser first', async () => {
  const none = setup({ KV_SENTRY_DSN: '' });
  await traced('unfurl-link', ask(), okay, none.deps);
  assertEquals(none.sent, []);

  const t = setup({}, 0.5);
  await traced('dispatch-events', ask(), okay, t.deps);
  await traced('health', ask({ 'sentry-trace': `${PARENT.id}-${PARENT.spanId}-1` }), okay, t.deps);
  await traced('send-feedback', ask({}, 'OPTIONS'), okay, t.deps);
  for (const status of [400, 401, 403, 405, 413, 429]) {
    const refuse = () => Promise.resolve(new Response('{}', { status }));
    await traced('unfurl-link', ask(), refuse, t.deps);
  }
  assertEquals(t.sent, []);

  const chosen = setup({}, 0.05);
  await traced('dispatch-events', ask(), okay, chosen.deps);
  assertEquals(chosen.events()[0].contexts.trace.data['sentry.sample_rate'], 0.1);
});

Deno.test('calls to Sentry, and calls after the answer, are not in it', async () => {
  const t = setup();
  let late = Promise.resolve();
  let go = () => {};
  await traced(
    'unfurl-link',
    ask(),
    async () => {
      await t.call('https://o42.ingest.us.sentry.io/api/99/envelope/');
      late = new Promise<void>((resolve) => (go = resolve)).then(async () => {
        await t.call('https://exp.host/late');
      });
      return new Response('{}');
    },
    t.deps,
  );
  go();
  await late;
  assertEquals(t.events()[0].spans, []);
  assertEquals(t.reached.length, 2, 'both were still made');
});

Deno.test('only so many calls are written down, and the rest are counted', async () => {
  const t = setup();
  await traced(
    'photo-backup',
    ask(),
    async () => {
      for (let i = 0; i < MAX_SPANS + 3; i++) await t.call('https://exp.host/');
      return new Response('{}', { status: 500 });
    },
    t.deps,
  );
  const [event] = t.events();
  assertEquals(event.spans.length, MAX_SPANS);
  assertEquals(event.contexts.trace.data.calls_left_out, 3);
  assertEquals(event.contexts.trace.status, 'internal_error');
});

Deno.test('trouble with Sentry changes nothing for the caller, or for a call', async () => {
  const t = setup();
  const lines: string[] = [];
  const print = console.log;
  console.log = (line: string) => void lines.push(line);
  try {
    const down = { ...t.deps, fetch: () => Promise.reject(new TypeError('down')) };
    assertEquals((await traced('unfurl-link', ask(), okay, down)).status, 200);
    await Promise.all(t.work);
    const broken = { ...t.deps, later: () => fail('no runtime') };
    assertEquals((await traced('unfurl-link', ask(), okay, broken)).status, 200);
  } finally {
    console.log = print;
  }
  assertEquals(lines.length, 2);
  assertStringIncludes(lines[0] ?? '', '"event":"trace_not_sent","channel":"sentry_trace"');
  assertStringIncludes(lines[1] ?? '', '"event":"trace_not_sent"');

  let thrown: unknown;
  await traced(
    'unfurl-link',
    ask(),
    async () => {
      thrown = await t.call('https://down.test/').catch((e) => e);
      return new Response('{}');
    },
    t.deps,
  );
  assertEquals((thrown as Error).message, 'no route to https://down.test/');
});

function fail(message: string): never {
  throw new Error(message);
}
