import { assertEquals } from '@std/assert';
import { checkCaller, CRON_HEADER, sameSecret, type CallerDeps } from './caller.ts';
import { renderMessage } from './catalog.ts';
import { makeLogger, redact } from './log.ts';
import { err, ok } from './result.ts';
import { answer, respond, statusFor, type FunctionSpec } from './serve.ts';
import type { Caller } from './caller.ts';

// Test-only stand-ins, built at run time so no secret-looking literal is stored.
const CRON = ['cron', 'test', 'value'].join('-');
const SERVICE = ['service', 'test', 'value'].join('-');
const MEMBER_TOKEN = ['member', 'jwt'].join('-');

const deps: CallerDeps = {
  cronSecret: CRON,
  serviceKey: SERVICE,
  verifyMember: (token) => Promise.resolve(token === MEMBER_TOKEN ? 'acct-1' : null),
};

const headers = (h: Record<string, string>) => new Headers(h);
const auth = (token: string) => headers({ authorization: `Bearer ${token}` });

Deno.test('sameSecret compares whole strings', () => {
  assertEquals(sameSecret('abc', 'abc'), true);
  assertEquals(sameSecret('abc', 'abd'), false);
  assertEquals(sameSecret('abc', 'abcd'), false);
  assertEquals(sameSecret('', ''), true);
});

Deno.test('cron caller needs the right secret and must be allowed', async () => {
  assertEquals(
    await checkCaller(headers({ [CRON_HEADER]: CRON }), ['cron'], deps),
    ok({ kind: 'cron' }),
  );
  assertEquals(
    await checkCaller(headers({ [CRON_HEADER]: 'nope' }), ['cron'], deps),
    err('unauthenticated'),
  );
  assertEquals(
    await checkCaller(headers({ [CRON_HEADER]: CRON }), ['service'], deps),
    err('forbidden'),
  );
  const unset = { ...deps, cronSecret: undefined };
  assertEquals(
    await checkCaller(headers({ [CRON_HEADER]: '' }), ['cron'], unset),
    err('forbidden'),
  );
});

Deno.test('service caller matches the service key', async () => {
  assertEquals(await checkCaller(auth(SERVICE), ['service'], deps), ok({ kind: 'service' }));
  assertEquals(await checkCaller(auth(SERVICE), ['member'], deps), err('forbidden'));
  assertEquals(await checkCaller(auth('other'), ['service'], deps), err('unauthenticated'));
});

Deno.test('member caller is checked by Auth', async () => {
  assertEquals(
    await checkCaller(auth(MEMBER_TOKEN), ['member'], deps),
    ok({ kind: 'member', accountId: 'acct-1' }),
  );
  assertEquals(await checkCaller(auth('expired'), ['member'], deps), err('unauthenticated'));
  assertEquals(await checkCaller(headers({}), ['member'], deps), err('unauthenticated'));
  assertEquals(await checkCaller(auth(MEMBER_TOKEN), [], deps), err('forbidden'));
});

// A stand-in for the publishable (anon) key: a JWT that Auth does not accept as a member.
const ANON_KEY = ['anon', 'key'].join('-');

Deno.test(
  'visitor: a caller with no valid member token, only where visitor is listed',
  async () => {
    const visitor = { kind: 'visitor' };
    for (const h of [
      headers({}),
      auth(ANON_KEY),
      auth('expired'),
      headers({ authorization: 'Bearer' }),
      headers({ authorization: 'Basic abc' }),
    ]) {
      assertEquals(await checkCaller(h, ['member', 'visitor'], deps), ok(visitor));
      assertEquals(await checkCaller(h, ['visitor'], deps), ok(visitor));
      assertEquals(await checkCaller(h, ['member'], deps), err('unauthenticated'));
      assertEquals(await checkCaller(h, ['cron', 'service'], deps), err('unauthenticated'));
    }
  },
);

Deno.test('visitor: a valid member token is still a member', async () => {
  assertEquals(
    await checkCaller(auth(MEMBER_TOKEN), ['member', 'visitor'], deps),
    ok({ kind: 'member', accountId: 'acct-1' }),
  );
  // Where member is not listed, the token is not checked and gives no member.
  let checked = 0;
  const counting: CallerDeps = {
    ...deps,
    verifyMember: (t) => {
      checked++;
      return deps.verifyMember(t);
    },
  };
  assertEquals(
    await checkCaller(auth(MEMBER_TOKEN), ['visitor'], counting),
    ok({ kind: 'visitor' }),
  );
  assertEquals(checked, 0);
});

Deno.test('visitor: cron and service detection come first, as before', async () => {
  const both = ['member', 'visitor'] as const;
  assertEquals(await checkCaller(headers({ [CRON_HEADER]: CRON }), both, deps), err('forbidden'));
  assertEquals(
    await checkCaller(headers({ [CRON_HEADER]: 'nope' }), ['cron', 'visitor'], deps),
    err('unauthenticated'),
  );
  assertEquals(await checkCaller(auth(SERVICE), both, deps), err('forbidden'));
  assertEquals(
    await checkCaller(auth(SERVICE), ['service', 'visitor'], deps),
    ok({ kind: 'service' }),
  );
});

Deno.test('logs are one JSON line with secrets redacted', () => {
  const lines: string[] = [];
  const log = makeLogger(
    'ping',
    (l) => lines.push(l),
    () => new Date('2026-01-01T00:00:00Z'),
  );
  log('info', 'handled', { caller: 'cron', apiKey: 'x', authorization: 'y' });
  assertEquals(JSON.parse(lines[0] ?? '{}'), {
    at: '2026-01-01T00:00:00.000Z',
    level: 'info',
    fn: 'ping',
    event: 'handled',
    caller: 'cron',
    apiKey: '[redacted]',
    authorization: '[redacted]',
  });
  assertEquals(redact({ count: 2 }), { count: 2 });
});

Deno.test('renderMessage reads the app catalogs, in English when a language is unchecked', () => {
  const en = renderMessage('en', 'new_follower', { name: 'Ana' });
  assertEquals(en?.body.includes('Ana'), true);
  assertEquals(renderMessage('fr', 'new_follower', { name: 'Ana' }), en);
  assertEquals(renderMessage('es', 'new_follower', { name: 'Ana' }), en);
  assertEquals(renderMessage(null, 'new_follower', { name: 'Ana' }), en);
  assertEquals(renderMessage('en', 'no_such_type', {}), null);
});

Deno.test('statusFor maps codes, with domain codes as 422', () => {
  assertEquals(statusFor('unauthenticated'), 401);
  assertEquals(statusFor('forbidden'), 403);
  assertEquals(statusFor('invalid'), 400);
  assertEquals(statusFor('rules_not_accepted'), 422);
});

type EchoAdapter = { calls: string[] };

const echo: FunctionSpec<{ say: string }, { said: string }, EchoAdapter> = {
  name: 'echo',
  callers: ['service'],
  parse: (body) => {
    const say = (body as { say?: unknown } | null)?.say;
    return typeof say === 'string' ? ok({ say }) : err('invalid');
  },
  handle: (input, adapter) => {
    adapter.calls.push(input.say);
    if (input.say === 'boom') throw new Error('boom');
    if (input.say === 'no') return Promise.resolve(err('rules_not_accepted'));
    return Promise.resolve(ok({ said: input.say }));
  },
};

function run(init: RequestInit & { token?: string }) {
  const adapter: EchoAdapter = { calls: [] };
  const lines: string[] = [];
  const req = new Request('http://local/echo', {
    method: init.method ?? 'POST',
    body: init.body,
    headers: init.token ? { authorization: `Bearer ${init.token}` } : {},
  });
  return respond(req, echo, {
    callers: deps,
    adapter,
    log: makeLogger('echo', (l) => lines.push(l)),
  }).then(async (res) => ({ status: res.status, body: await res.json(), adapter, lines }));
}

Deno.test('respond refuses a caller before parsing or handling', async () => {
  const r = await run({ token: 'stranger', body: '{"say":"hi"}' });
  assertEquals(
    [r.status, r.body, r.adapter.calls],
    [401, { ok: false, code: 'unauthenticated' }, []],
  );
});

Deno.test('respond handles a good request', async () => {
  const r = await run({ token: SERVICE, body: '{"say":"hi"}' });
  assertEquals([r.status, r.body], [200, { ok: true, value: { said: 'hi' } }]);
});

Deno.test('respond maps bad input, domain errors, throws, and methods', async () => {
  assertEquals((await run({ token: SERVICE, body: '{not json' })).status, 400);
  assertEquals((await run({ token: SERVICE, body: '{}' })).status, 400);
  assertEquals((await run({ token: SERVICE, body: '{"say":"no"}' })).body, {
    ok: false,
    code: 'rules_not_accepted',
  });
  const thrown = await run({ token: SERVICE, body: '{"say":"boom"}' });
  assertEquals([thrown.status, thrown.body.code], [500, 'unknown']);
  const line = JSON.parse(thrown.lines.at(-1) ?? '{}');
  assertEquals([line.event, line.error, line.kind], ['handler_threw', 'boom', 'Error']);
  assertEquals(/^_shared\/shared_test\.ts:\d+$/.test(line.place), true);
  assertEquals((await run({ method: 'GET', token: SERVICE })).status, 405);
});

Deno.test('trouble before the handler gets an answer and a line too', async () => {
  const lines: string[] = [];
  const req = (body: BodyInit = '{"say":"hi"}') =>
    new Request('http://local/echo', { method: 'POST', body, headers: auth(SERVICE) });
  const odd = {
    ...echo,
    parse: () => {
      throw new RangeError('odd');
    },
  };
  const res = await respond(req(), odd, {
    callers: deps,
    adapter: { calls: [] },
    log: makeLogger('echo', (l) => lines.push(l)),
  });
  assertEquals([res.status, await res.json()], [500, { ok: false, code: 'unknown' }]);
  assertEquals(JSON.parse(lines[0] ?? '{}').kind, 'RangeError');

  // A body that stops halfway is the caller's doing, so no error of ours.
  const cut = new ReadableStream({ start: (c) => c.error(new TypeError('gone')) });
  const hungUp = await run({ token: SERVICE, body: cut });
  assertEquals([hungUp.status, hungUp.body.code], [422, 'body_cut']);
  assertEquals(JSON.parse(hungUp.lines.at(-1) ?? '{}').event, 'body_refused');

  const real = console.log;
  console.log = (line: string) => lines.push(line);
  try {
    const made = await answer(
      req(),
      echo,
      () => {
        throw new TypeError('Missing secret SUPABASE_URL');
      },
      undefined,
    );
    assertEquals([made.status, await made.json()], [500, { ok: false, code: 'unknown' }]);
  } finally {
    console.log = real;
  }
  assertEquals(JSON.parse(lines[1] ?? '{}').kind, 'TypeError');
});

// Test-only spec that lists visitor; no real function does yet (send-feedback, FB7, will).
type Seen = { callers: Caller[] };

const open: FunctionSpec<null, { kind: string }, Seen> = {
  name: 'open',
  callers: ['member', 'visitor'],
  parse: () => ok(null),
  handle: (_input, adapter, caller) => {
    adapter.callers.push(caller);
    return Promise.resolve(ok({ kind: caller.kind }));
  },
};

async function runOpen(token?: string) {
  const adapter: Seen = { callers: [] };
  const lines: string[] = [];
  const req = new Request('http://local/open', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const res = await respond(req, open, {
    callers: deps,
    adapter,
    log: makeLogger('open', (l) => lines.push(l)),
  });
  return { status: res.status, body: await res.json(), adapter, lines };
}

Deno.test('respond hands a listed visitor to the handler, and a member as a member', async () => {
  for (const token of [undefined, ANON_KEY, 'expired']) {
    const r = await runOpen(token);
    assertEquals([r.status, r.adapter.callers], [200, [{ kind: 'visitor' }]]);
    assertEquals(JSON.parse(r.lines.at(-1) ?? '{}').caller, 'visitor');
  }
  const m = await runOpen(MEMBER_TOKEN);
  assertEquals([m.status, m.adapter.callers], [200, [{ kind: 'member', accountId: 'acct-1' }]]);
  const s = await runOpen(SERVICE);
  assertEquals([s.status, s.body, s.adapter.callers], [403, { ok: false, code: 'forbidden' }, []]);
});
