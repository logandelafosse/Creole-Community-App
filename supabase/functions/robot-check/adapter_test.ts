import { assertEquals, assertStringIncludes } from '@std/assert';
import { err, ok } from '../_shared/result.ts';
import { type AuthAdmin, makeAdapter, type MemberApi, type RobotDeps } from './adapter.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const EMAIL = `robot-reader-${ID}@robots.invalid`;
const TOKEN = ['access', 'value'].join('-');
const CODE = ['one', 'time', 'value'].join('-');
const DSN = 'https://abc123@o42.ingest.us.sentry.io/99';
const robot = { account_id: ID, actor_id: 'actor' };

interface Answer {
  data: unknown;
  error: { code?: string; message?: string } | null;
}

function setup(
  over: {
    admin?: Partial<AuthAdmin>;
    verifiedId?: string;
    answers?: Record<string, Answer>;
    deps?: Partial<RobotDeps>;
  } = {},
) {
  const calls: unknown[][] = [];
  const sent: string[] = [];
  const logs: unknown[] = [];
  const answer = (name: string): Answer => over.answers?.[name] ?? { data: [], error: null };
  let made = 0;
  const admin: AuthAdmin = {
    createUser: (user) => {
      calls.push([
        'createUser',
        user.email.replace(/-[0-9a-f-]{36}@/, '-<uuid>@'),
        user.email_confirm,
      ]);
      return Promise.resolve({ data: { user: { id: `new-${++made}` } }, error: null });
    },
    deleteUser: (id) => {
      calls.push(['deleteUser', id]);
      return Promise.resolve({ error: null });
    },
    getUserById: (id) => Promise.resolve({ data: { user: { id, email: EMAIL } }, error: null }),
    generateLink: (link) => {
      calls.push(['generateLink', link.type, link.email]);
      return Promise.resolve({
        data: { user: { id: ID }, properties: { hashed_token: CODE } },
        error: null,
      });
    },
    signOut: (token, scope) => {
      calls.push(['signOut', token, scope]);
      return Promise.resolve({ error: null });
    },
    ...over.admin,
  };
  const member = (token: string): MemberApi => {
    calls.push(['member', token]);
    return {
      rpc: (fn, args) => {
        calls.push([fn, args]);
        const all = Promise.resolve(answer(fn));
        return Object.assign(all, {
          select: (columns: string) => {
            calls.push(['columns', columns]);
            return all;
          },
        });
      },
      from: (view) => ({
        select: (columns) => ({
          eq: (column, value) => {
            calls.push([view, columns, column, value]);
            return Promise.resolve(answer(view));
          },
        }),
      }),
    };
  };
  const adapter = makeAdapter({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve(answer(fn));
    },
    admin,
    verify: (code) => {
      calls.push(['verify', code]);
      return Promise.resolve({
        data: { user: { id: over.verifiedId ?? ID }, session: { access_token: TOKEN } },
        error: null,
      });
    },
    member,
    environment: 'dev',
    sentryDsn: DSN,
    fetch: (_url, init) => {
      sent.push(String(init?.body));
      return Promise.resolve(new Response('{}'));
    },
    now: () => new Date('2026-12-28T20:00:00Z'),
    clock: () => 0,
    log: (...args) => logs.push(args),
    ...over.deps,
  });
  return { adapter, calls, sent, logs };
}

Deno.test('a robot signs in with a one-time code that no mail carries, and leaves', async () => {
  const { adapter, calls, logs } = setup();
  const done = await adapter.signIn(robot);
  assertEquals(done.ok, true);
  if (done.ok) await done.value.signOut();
  assertEquals(calls, [
    ['generateLink', 'magiclink', EMAIL],
    ['verify', { token_hash: CODE, type: 'email' }],
    ['member', TOKEN],
    ['signOut', TOKEN, 'local'],
  ]);
  assertEquals(logs, []);
});

Deno.test('it signs in to nothing but a robot', async () => {
  const user = (id: string, email: string) => () =>
    Promise.resolve({ data: { user: { id, email } }, error: null });
  // A member's address, even one made to look like it, gets no code.
  for (const email of [
    'person@example.com',
    `x${EMAIL}`,
    `${EMAIL}.example.com`,
    `robot-admin-${ID}@robots.invalid`,
  ]) {
    const { adapter, calls } = setup({ admin: { getUserById: user(ID, email) } });
    assertEquals(await adapter.signIn(robot), err('forbidden'));
    assertEquals(calls, []);
  }
  const wrong = setup({ admin: { getUserById: user(OTHER, EMAIL) } });
  assertEquals(await wrong.adapter.signIn(robot), err('forbidden'));
  assertEquals(wrong.calls, []);
  // A code for someone else isn't used, and a session for someone else is ended.
  const code = setup({
    admin: {
      generateLink: () =>
        Promise.resolve({
          data: { user: { id: OTHER }, properties: { hashed_token: CODE } },
          error: null,
        }),
    },
  });
  assertEquals(await code.adapter.signIn(robot), err('forbidden'));
  assertEquals(code.calls, []);
  const session = setup({ verifiedId: OTHER });
  assertEquals(await session.adapter.signIn(robot), err('forbidden'));
  assertEquals(session.calls.at(-1), ['signOut', TOKEN, 'local']);
  assertEquals(
    session.calls.some(([name]) => name === 'member'),
    false,
  );
});

Deno.test('trouble at Auth is a code', async () => {
  for (const [error, code] of [
    [{ status: 429 }, 'rate_limited'],
    [{ status: 0, name: 'AuthRetryableFetchError' }, 'network'],
    [{ status: 500 }, 'unknown'],
    [{ status: 403 }, 'unauthenticated'],
  ] as const) {
    const { adapter } = setup({
      admin: {
        generateLink: () => Promise.resolve({ data: { user: null, properties: null }, error }),
      },
    });
    assertEquals(await adapter.signIn(robot), err(code));
  }
  const thrown = setup({ admin: { getUserById: () => Promise.reject(new Error(EMAIL)) } });
  assertEquals(await thrown.adapter.signIn(robot), err('unknown'));
});

Deno.test('what a robot reads comes back as a count or a yes or no', async () => {
  const { adapter, calls } = setup({
    answers: {
      get_gate: { data: [{ state: 'active', rules_version_due: null }], error: null },
      get_timeline: { data: [{ post_id: 'a' }, { post_id: 'b' }], error: null },
      get_post: { data: [{ post_id: null }], error: null },
      actor_view: { data: [{ actor_id: 'a' }], error: null },
      create_post: { data: [{ post_id: 'p' }], error: null },
      block: { data: null, error: { message: 'kv:not_found' } },
    },
  });
  const done = await adapter.signIn(robot);
  if (!done.ok) throw new Error('not signed in');
  const me = done.value;
  assertEquals(await me.gate(), ok(null));
  // What it asks for is what keeps members' words and names out: ids only.
  assertEquals(await me.home(), ok(2));
  assertEquals(calls.slice(-2), [
    ['get_timeline', { kind: 'everyone' }],
    ['columns', 'post_id'],
  ]);
  assertEquals(await me.seesPost('p'), ok(false));
  assertEquals(calls.slice(-2), [
    ['get_post', { post: 'p' }],
    ['columns', 'post_id'],
  ]);
  assertEquals(await me.seesProfile('a'), ok(true));
  assertEquals(calls.at(-1), ['actor_view', 'actor_id', 'actor_id', 'a']);
  assertEquals(await me.post('w', 'g', 'T'), ok('p'));
  assertEquals(await me.block('a'), err('not_found'));
  assertEquals(await me.unblock('a'), ok(null));
});

Deno.test('an account that can’t use the app is not let in', async () => {
  for (const [data, code] of [
    [[{ state: 'suspended', rules_version_due: null }], 'not_active'],
    [[], 'not_active'],
    [[{ state: 'active', rules_version_due: 4 }], 'rules_not_accepted'],
  ] as const) {
    const { adapter } = setup({ answers: { get_gate: { data, error: null } } });
    const done = await adapter.signIn(robot);
    assertEquals(done.ok && (await done.value.gate()), err(code));
  }
});

Deno.test('the robots are three new accounts, taken away again when refused', async () => {
  const good = setup({ answers: { enroll_robots: { data: 'group', error: null } } });
  assertEquals(await good.adapter.makeRobots(), ok(null));
  assertEquals(good.calls, [
    ['createUser', 'robot-writer-<uuid>@robots.invalid', true],
    ['createUser', 'robot-reader-<uuid>@robots.invalid', true],
    ['createUser', 'robot-keeper-<uuid>@robots.invalid', true],
    ['enroll_robots', { writer: 'new-1', reader: 'new-2', keeper: 'new-3' }],
  ]);
  // Nothing else would ever remove them, whatever went wrong.
  for (const [error, code] of [
    [{ message: 'kv:robots_exist' }, 'robots_exist'],
    [{ code: '57014' }, 'timeout'],
    [{ message: 'TypeError: fetch failed' }, 'network'],
  ] as const) {
    const refused = setup({ answers: { enroll_robots: { data: null, error } } });
    assertEquals(await refused.adapter.makeRobots(), err(code));
    assertEquals(refused.calls.slice(4), [
      ['deleteUser', 'new-1'],
      ['deleteUser', 'new-2'],
      ['deleteUser', 'new-3'],
    ]);
  }
  let made = 0;
  const half = setup({
    admin: {
      createUser: () =>
        Promise.resolve(
          ++made === 2
            ? { data: { user: null }, error: { name: 'AuthRetryableFetchError' } }
            : { data: { user: { id: `new-${made}` } }, error: null },
        ),
    },
  });
  assertEquals(await half.adapter.makeRobots(), err('network'));
  assertEquals(half.calls, [['deleteUser', 'new-1']]);
  assertEquals(half.logs, [['error', 'robots_not_made', { code: 'network', left: 0 }]]);
  // One that can't be taken away is tried twice, then counted in the log.
  let deletes = 0;
  const stuck = setup({
    answers: { enroll_robots: { data: null, error: { code: '57014' } } },
    admin: {
      deleteUser: () => Promise.resolve({ error: ++deletes <= 3 ? { status: 500 } : null }),
    },
  });
  await stuck.adapter.makeRobots();
  assertEquals(deletes, 5);
  assertEquals(stuck.logs, [['error', 'robots_not_made', { code: 'timeout', left: 1 }]]);
});

Deno.test('a sign-out that fails is in the log, with no token', async () => {
  const { adapter, logs } = setup({
    admin: { signOut: () => Promise.resolve({ error: { status: 500 } }) },
  });
  const done = await adapter.signIn(robot);
  if (done.ok) await done.value.signOut();
  assertEquals(logs, [['warn', 'robot_not_signed_out', { code: 'unknown' }]]);
});

Deno.test('numbers go to Sentry with the unit, and are off without a DSN', async () => {
  const metrics = [
    { name: 'story.time' as const, value: 120, words: { story: 'home', source: 'robot' } },
  ];
  const { adapter, sent } = setup();
  assertEquals(await adapter.sendMetrics(metrics), true);
  assertStringIncludes(sent[0] ?? '', '"type":"distribution","unit":"millisecond","value":120');
  const off = setup({ deps: { sentryDsn: undefined } });
  assertEquals(await off.adapter.sendMetrics(metrics), true);
  assertEquals(off.sent, []);
  const down = setup({ deps: { fetch: () => Promise.reject(new TypeError('x')) } });
  assertEquals(await down.adapter.sendMetrics(metrics), false);
  assertEquals(down.logs, [
    ['error', 'metrics_not_sent', { channel: 'sentry_metrics', code: 'network' }],
  ]);
});

Deno.test('a story’s record holds its step and code', async () => {
  const { adapter, calls } = setup({
    answers: { job_finish: { data: null, error: { code: '42501' } } },
  });
  await adapter.finishRun(7, 'load:forbidden', { ms: 3 });
  assertEquals(calls, [
    ['job_finish', { run_id: 7, status: 'failed', stats: { ms: 3 }, error: 'load:forbidden' }],
  ]);
});
