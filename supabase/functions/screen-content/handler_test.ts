import { assertEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeAdapter, moderate, MODERATION_URL } from './adapter.ts';
import {
  handle,
  parse,
  type ScreenAdapter,
  type ScreeningResult,
  spec,
  SWEEP_BUDGET_MS,
  type Subject,
  type SubjectType,
  type Verdict,
} from './handler.ts';

const POST = '0b6d3f4e-8a1c-4f2b-9c7d-1e2f3a4b5c6d';
const COMMENT = '7f1e2d3c-4b5a-4968-8776-655443322110';
const SUBJECT: Subject = { text: 'Good morning everyone', textHash: 'a'.repeat(64), timeoutMs: 50 };

interface Fake extends ScreenAdapter {
  clock: number;
  subjects: Array<[SubjectType, string]>;
  screened: string[];
  recorded: Array<[SubjectType, string, string, ScreeningResult]>;
  runs: Array<{ id: number; status: string; stats: unknown; error?: string }>;
}

/** A fake provider and database: nothing here touches the network. */
function fake(opts: {
  provider?: string | null;
  subject?: Result<Subject | null>;
  verdict?: Result<Verdict>;
  record?: Result<string>;
  backlog?: Result<Array<{ type: SubjectType; id: string }>>;
  /** Milliseconds the fake clock moves on each provider call. */
  screenMs?: number;
  startRun?: Result<number>;
}): Fake {
  const f: Fake = {
    clock: 0,
    subjects: [],
    screened: [],
    recorded: [],
    runs: [],
    provider: opts.provider === undefined ? 'fake' : opts.provider,
    subject: (type, id) => {
      f.subjects.push([type, id]);
      return Promise.resolve(opts.subject ?? ok(SUBJECT));
    },
    screen: (text) => {
      f.screened.push(text);
      f.clock += opts.screenMs ?? 0;
      return Promise.resolve(opts.verdict ?? ok({ flagged: false, categories: [] }));
    },
    record: (type, id, hash, result) => {
      f.recorded.push([type, id, hash, result]);
      const states = { flag: 'flagged', pass: 'passed', skip: 'skipped', error: 'error' };
      const fallback = states[result.outcome];
      return Promise.resolve(opts.record ?? ok(fallback));
    },
    backlog: () => Promise.resolve(opts.backlog ?? ok([])),
    now: () => f.clock,
    startRun: () => Promise.resolve(opts.startRun ?? ok(9)),
    finishRun: (id, status, stats, error) => {
      f.runs.push(error === undefined ? { id, status, stats } : { id, status, stats, error });
      return Promise.resolve(ok(null));
    },
  };
  return f;
}

const run = (eventType: string, payload: Record<string, unknown>, f: Fake) =>
  handle({ kind: 'event', eventType, payload }, f);
const sweep = (f: Fake) => handle({ kind: 'sweep' }, f);

Deno.test('screen-content is for the server and its cron sweep only', () => {
  assertEquals(spec.callers, ['service', 'cron']);
});

Deno.test('a pass is recorded for the screened text', async () => {
  const f = fake({});
  assertEquals(
    await run('post.published', { post_id: POST, state: 'held' }, f),
    ok({ state: 'passed' }),
  );
  assertEquals(f.subjects, [['post', POST]]);
  assertEquals(f.screened, ['Good morning everyone']);
  assertEquals(f.recorded, [
    ['post', POST, SUBJECT.textHash, { outcome: 'pass', categories: [], provider: 'fake' }],
  ]);
});

Deno.test('a flag is recorded with its categories', async () => {
  const f = fake({ verdict: ok({ flagged: true, categories: ['harassment'] }) });
  assertEquals(await run('comment.created', { comment_id: COMMENT }, f), ok({ state: 'flagged' }));
  assertEquals(f.recorded, [
    [
      'comment',
      COMMENT,
      SUBJECT.textHash,
      { outcome: 'flag', categories: ['harassment'], provider: 'fake' },
    ],
  ]);
});

Deno.test('an edited post is screened again', async () => {
  const f = fake({});
  assertEquals(
    await run('post.edited', { post_id: POST, revision: 2 }, f),
    ok({ state: 'passed' }),
  );
  assertEquals(f.subjects, [['post', POST]]);
});

Deno.test('a provider outage records an error and fails, so the dispatcher retries', async () => {
  const f = fake({ verdict: err('provider_unavailable') });
  assertEquals(await run('post.published', { post_id: POST }, f), err('provider_unavailable'));
  assertEquals(f.recorded, [
    ['post', POST, SUBJECT.textHash, { outcome: 'error', categories: [], provider: 'fake' }],
  ]);
});

Deno.test('an outage still fails when the error cannot be recorded either', async () => {
  const f = fake({ verdict: err('timeout'), record: err('network') });
  assertEquals(await run('post.published', { post_id: POST }, f), err('timeout'));
});

Deno.test('a failed record fails the event, so it is retried', async () => {
  const f = fake({ record: err('network') });
  assertEquals(await run('post.published', { post_id: POST }, f), err('network'));
});

Deno.test('a stale answer is reported as stale', async () => {
  const f = fake({ record: ok('stale') });
  assertEquals(await run('post.published', { post_id: POST }, f), ok({ state: 'stale' }));
});

Deno.test('messages and other events are ignored without any call', async () => {
  for (const type of ['message.sent', 'message.created', 'follow.created', 'post.deleted']) {
    const f = fake({});
    assertEquals(await run(type, { message_id: POST, post_id: POST }, f), ok({ state: 'ignored' }));
    assertEquals([f.subjects, f.screened, f.recorded], [[], [], []], type);
  }
});

Deno.test('nothing to send (no text, gone, already answered) sends nothing', async () => {
  const f = fake({ subject: ok(null) });
  assertEquals(await run('post.published', { post_id: POST }, f), ok({ state: 'nothing' }));
  assertEquals([f.screened, f.recorded], [[], []]);
});

Deno.test('a failed lookup fails the event', async () => {
  const f = fake({ subject: err('timeout') });
  assertEquals(await run('post.published', { post_id: POST }, f), err('timeout'));
  assertEquals(f.screened, []);
});

Deno.test('with no provider set up, screening is off and nothing is sent or stored', async () => {
  const f = fake({ provider: null });
  assertEquals(await run('post.published', { post_id: POST }, f), ok({ state: 'off' }));
  assertEquals([f.subjects, f.screened, f.recorded], [[], [], []]);
});

Deno.test('only the provider flag hides: categories without a flag are a pass', async () => {
  const f = fake({ verdict: ok({ flagged: false, categories: ['violence'] }) });
  assertEquals(await run('post.published', { post_id: POST }, f), ok({ state: 'passed' }));
  assertEquals(f.recorded[0]?.[3].outcome, 'pass');
});

Deno.test('text the provider refuses is left for a moderator, never passed', async () => {
  const f = fake({ verdict: err('provider_rejected') });
  assertEquals(await run('post.published', { post_id: POST }, f), ok({ state: 'skipped' }));
  assertEquals(f.recorded, [
    [
      'post',
      POST,
      SUBJECT.textHash,
      { outcome: 'skip', categories: [], reason: 'rejected', provider: 'fake' },
    ],
  ]);
});

Deno.test('a rejected key is an outage: error recorded, event retried', async () => {
  const f = fake({ verdict: err('provider_config') });
  assertEquals(await run('post.published', { post_id: POST }, f), err('provider_config'));
  assertEquals(f.recorded[0]?.[3].outcome, 'error');
});

// Sweep ------------------------------------------------------------------------------

const BACKLOG = [
  { type: 'post' as const, id: POST },
  { type: 'comment' as const, id: COMMENT },
  { type: 'post' as const, id: '1b6d3f4e-8a1c-4f2b-9c7d-1e2f3a4b5c6d' },
];

Deno.test('a sweep screens the backlog through the same path as an event', async () => {
  const f = fake({ backlog: ok(BACKLOG) });
  assertEquals(await sweep(f), ok({ state: 'swept', listed: 3, screened: 3, failed: 0 }));
  assertEquals(
    f.subjects,
    BACKLOG.map((s) => [s.type, s.id]),
  );
  assertEquals(f.recorded.length, 3);
  assertEquals(f.runs, [
    { id: 9, status: 'ok', stats: { off: false, listed: 3, screened: 3, failed: 0 } },
  ]);
});

Deno.test('with no provider set up, a sweep does nothing but is still recorded', async () => {
  const f = fake({ provider: null, backlog: ok(BACKLOG) });
  assertEquals(await sweep(f), ok({ state: 'off', listed: 0, screened: 0, failed: 0 }));
  assertEquals([f.subjects, f.screened, f.recorded], [[], [], []]);
  assertEquals(f.runs, [
    { id: 9, status: 'ok', stats: { off: true, listed: 0, screened: 0, failed: 0 } },
  ]);
});

Deno.test('a sweep stops at the first outage and leaves the rest for the next one', async () => {
  const f = fake({ backlog: ok(BACKLOG), verdict: err('timeout') });
  assertEquals(await sweep(f), ok({ state: 'swept', listed: 3, screened: 0, failed: 1 }));
  assertEquals(f.screened.length, 1);
  assertEquals(
    f.runs.map((r) => [r.status, r.error]),
    [['failed', 'timeout']],
  );
});

Deno.test('a sweep goes on past a failure that is not an outage', async () => {
  const f = fake({ backlog: ok(BACKLOG), record: err('kv:invalid') });
  assertEquals(await sweep(f), ok({ state: 'swept', listed: 3, screened: 0, failed: 3 }));
  assertEquals(
    f.runs.map((r) => r.status),
    ['ok'],
  );
});

Deno.test('a sweep that cannot start its run screens nothing', async () => {
  const f = fake({ backlog: ok(BACKLOG), startRun: err('network') });
  assertEquals(await sweep(f), err('network'));
  assertEquals([f.subjects, f.runs], [[], []]);
});

Deno.test('a throw in a sweep still records the run as failed', async () => {
  const f = fake({ backlog: ok(BACKLOG) });
  f.backlog = () => Promise.reject(new Error('boom'));
  let threw = false;
  try {
    await sweep(f);
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
  assertEquals(
    f.runs.map((r) => [r.status, r.error]),
    [['failed', 'unknown']],
  );
});

Deno.test('a screened event records no run', async () => {
  const f = fake({});
  await run('post.published', { post_id: POST }, f);
  assertEquals(f.runs, []);
});

Deno.test('a sweep takes no new subject once its time is spent', async () => {
  const f = fake({ backlog: ok(BACKLOG), screenMs: SWEEP_BUDGET_MS / 2 });
  assertEquals(await sweep(f), ok({ state: 'swept', listed: 3, screened: 2, failed: 0 }));
});

Deno.test('a failed backlog read fails the sweep', async () => {
  const f = fake({ backlog: err('network') });
  assertEquals(await sweep(f), err('network'));
  assertEquals(
    f.runs.map((r) => [r.status, r.error]),
    [['failed', 'backlog:network']],
  );
});

Deno.test('an event without a subject id is refused', async () => {
  const f = fake({});
  assertEquals(await run('post.published', {}, f), err('invalid'));
  assertEquals(await run('comment.created', { comment_id: 'not-a-uuid' }, f), err('invalid'));
  assertEquals(f.subjects, []);
});

Deno.test('parse takes an event type and an object payload, or a sweep', () => {
  assertEquals(
    parse({ event_type: 'post.published', payload: { post_id: POST } }),
    ok({ kind: 'event', eventType: 'post.published', payload: { post_id: POST } }),
  );
  assertEquals(parse({ sweep: true }), ok({ kind: 'sweep' }));
  assertEquals(parse({ sweep: 'yes' }), err('invalid'));
  assertEquals(parse(null), err('invalid'));
  assertEquals(parse({ event_type: 'post.published' }), err('invalid'));
  assertEquals(parse({ event_type: 1, payload: {} }), err('invalid'));
  assertEquals(parse({ event_type: 'post.published', payload: [] }), err('invalid'));
});

// Adapter ----------------------------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeFetch(reply: () => Promise<Response>) {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fn = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push([String(url), init]);
    return reply();
  }) as typeof fetch;
  return { fn, calls };
}

Deno.test('without a key the adapter is off and never calls the provider', async () => {
  const f = fakeFetch(() => Promise.resolve(json({})));
  const a = makeAdapter({
    service: () => Promise.resolve({ data: null, error: null }),
    providerKey: undefined,
    fetch: f.fn,
    log: () => {},
  });
  assertEquals(a.provider, null);
  assertEquals(await a.screen('hi', 50), err('provider_off'));
  assertEquals(f.calls, []);
});

Deno.test('the adapter reads the subject and records through the server RPCs', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const replies: Record<string, unknown> = {
    screening_subject: [{ text: 'Hello', text_hash: 'b'.repeat(64), timeout_ms: 1200 }],
    record_screening: 'passed',
    screening_backlog: [
      { subject_type: 'post', subject_id: POST },
      { subject_type: 'message', subject_id: COMMENT },
    ],
  };
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: replies[fn], error: null });
  };
  const a = makeAdapter({
    service: call,
    providerKey: 'test-key',
    fetch: fakeFetch(() => Promise.resolve(json({}))).fn,
    log: () => {},
  });
  assertEquals(a.provider, 'openai');
  assertEquals(
    await a.subject('post', POST),
    ok({ text: 'Hello', textHash: 'b'.repeat(64), timeoutMs: 1200 }),
  );
  const result: ScreeningResult = { outcome: 'pass', categories: [], provider: 'openai' };
  assertEquals(await a.record('post', POST, 'b'.repeat(64), result), ok('passed'));
  assertEquals(calls, [
    ['screening_subject', { subject_type: 'post', subject_id: POST }],
    [
      'record_screening',
      { subject_type: 'post', subject_id: POST, text_hash: 'b'.repeat(64), result },
    ],
  ]);

  replies.screening_subject = [];
  assertEquals(await a.subject('post', POST), ok(null));
  assertEquals(await a.backlog(), ok([{ type: 'post', id: POST }]));
  assertEquals(calls.at(-1), ['screening_backlog', {}]);

  replies.job_start = 9;
  replies.job_finish = null;
  assertEquals(await a.startRun(), ok(9));
  const stats = { off: false, listed: 1, screened: 1, failed: 0 };
  assertEquals(await a.finishRun(9, 'ok', stats), ok(null));
  assertEquals(calls.slice(-2), [
    ['job_start', { job: 'screening-sweep' }],
    ['job_finish', { run_id: 9, status: 'ok', stats, error: null }],
  ]);
});

Deno.test('a refused key is logged loudly; refused text is told apart', async () => {
  const lines: string[] = [];
  const reply = { status: 401 };
  const a = makeAdapter({
    service: () => Promise.resolve({ data: null, error: null }),
    providerKey: 'test-key',
    fetch: fakeFetch(() => Promise.resolve(json({ error: 'no' }, reply.status))).fn,
    log: makeLogger('screen-content', (l) => lines.push(l)),
  });
  assertEquals(await a.screen('Hello', 50), err('provider_config'));
  const logged = JSON.parse(lines[0] ?? '{}');
  assertEquals(
    [logged.level, logged.event, logged.status],
    ['error', 'screening_provider_config', 401],
  );
  assertEquals(JSON.stringify(lines).includes('Hello'), false);
  for (const [status, code] of [
    [403, 'provider_config'],
    [400, 'provider_config'],
    [413, 'provider_rejected'],
    [404, 'provider_refused'],
  ] as const) {
    reply.status = status;
    assertEquals(await a.screen('Hello', 50), err(code), String(status));
  }
});

Deno.test('a 400 is refused text only when the provider blames the input', async () => {
  const lines: string[] = [];
  const log = makeLogger('screen-content', (l) => lines.push(l));
  const reply = (body: unknown, status = 400) =>
    fakeFetch(() => Promise.resolve(json(body, status))).fn;
  const call = (fetchFn: typeof fetch) => moderate('k', 'Hello', 50, fetchFn, log);
  const blame = (error: Record<string, unknown>) =>
    reply({ error: { message: 'Hello', ...error } });
  assertEquals(
    await call(blame({ type: 'invalid_request_error', param: 'input' })),
    err('provider_rejected'),
  );
  assertEquals(await call(blame({ code: 'string_above_max_length' })), err('provider_rejected'));
  assertEquals(await call(reply({}, 413)), err('provider_rejected'));
  // Anything else is the setup's fault (a model or a request format): an outage.
  assertEquals(
    await call(blame({ type: 'invalid_request_error', param: 'model', code: 'model_not_found' })),
    err('provider_config'),
  );
  assertEquals(await call(reply({ error: 'no' })), err('provider_config'));
  const plain = fakeFetch(() => Promise.resolve(new Response('Hello', { status: 400 }))).fn;
  assertEquals(await call(plain), err('provider_config'));
  assertEquals(
    lines.map((l) => JSON.parse(l)).map((l) => `${l.level} ${l.event} ${l.status}`),
    [
      ...Array(2).fill('warn screening_provider_rejected 400'),
      'warn screening_provider_rejected 413',
      ...Array(3).fill('error screening_provider_config 400'),
    ],
  );
  assertEquals(lines.join('\n').includes('Hello'), false, 'no text or provider message is logged');
});

Deno.test('the provider call maps flags, outages and bad replies', async () => {
  const flagged = fakeFetch(() =>
    Promise.resolve(
      json({ results: [{ flagged: true, categories: { harassment: true, hate: false } }] }),
    ),
  );
  assertEquals(
    await moderate('test-key', 'Hello', 50, flagged.fn),
    ok({ flagged: true, categories: ['harassment'] }),
  );
  const [url, init] = flagged.calls[0] ?? [];
  assertEquals(url, MODERATION_URL);
  assertEquals(JSON.parse(String(init?.body)).input, 'Hello');

  const pass = fakeFetch(() =>
    Promise.resolve(json({ results: [{ flagged: false, categories: {} }] })),
  );
  assertEquals(await moderate('k', 'Hello', 50, pass.fn), ok({ flagged: false, categories: [] }));

  const busy = fakeFetch(() => Promise.resolve(json({ error: 'busy' }, 503)));
  assertEquals(await moderate('k', 'Hello', 50, busy.fn), err('provider_unavailable'));
  const limited = fakeFetch(() => Promise.resolve(json({ error: 'slow down' }, 429)));
  assertEquals(await moderate('k', 'Hello', 50, limited.fn), err('provider_unavailable'));
  const refused = fakeFetch(() => Promise.resolve(json({ error: 'bad key' }, 401)));
  assertEquals(await moderate('k', 'Hello', 50, refused.fn), err('provider_config'));
  const odd = fakeFetch(() => Promise.resolve(json({ results: [] })));
  assertEquals(await moderate('k', 'Hello', 50, odd.fn), err('provider_invalid'));
  const down = fakeFetch(() => Promise.reject(new TypeError('connection refused')));
  assertEquals(await moderate('k', 'Hello', 50, down.fn), err('network'));
  const slow = fakeFetch(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
  assertEquals(await moderate('k', 'Hello', 50, slow.fn), err('timeout'));
});
