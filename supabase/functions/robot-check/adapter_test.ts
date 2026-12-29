import { assertEquals, assertStringIncludes } from '@std/assert';
import { FIELDS } from '../_shared/log-report.ts';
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

interface StorageAnswer {
  error: { message: string; statusCode?: string } | null;
}

function setup(
  over: {
    admin?: Partial<AuthAdmin>;
    verifiedId?: string;
    answers?: Record<string, Answer>;
    deps?: Partial<RobotDeps>;
    storage?: { upload?: StorageAnswer; download?: StorageAnswer & { data: Blob | null } };
  } = {},
) {
  const calls: unknown[][] = [];
  const sent: string[] = [];
  const logs: unknown[] = [];
  const pictures: Uint8Array[] = [];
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
      storage: {
        from: (bucket) => ({
          upload: (name, body, { contentType }) => {
            calls.push([
              'upload',
              bucket,
              name.replace(/\/[0-9a-f-]{36}\//, '/<uuid>/'),
              contentType,
            ]);
            pictures.push(body);
            return Promise.resolve(over.storage?.upload ?? { error: null });
          },
          download: (name) => {
            calls.push(['download', bucket, name]);
            const data = new Blob([pictures[0] as BlobPart]);
            return Promise.resolve(over.storage?.download ?? { data, error: null });
          },
        }),
      },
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
  return { adapter, calls, sent, logs, pictures };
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
  const [[level, event, fields]] = thrown.logs as [[string, string, Record<string, unknown>]];
  assertEquals(
    [level, event, Object.keys(fields)],
    ['error', 'handler_threw', ['kind', 'place', 'stack']],
  );
  assertEquals(JSON.stringify(thrown.logs).includes(EMAIL), false);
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

async function enter(over: Parameters<typeof setup>[0] = {}) {
  const t = setup(over);
  const done = await t.adapter.signIn(robot);
  if (!done.ok) throw new Error('not signed in');
  t.calls.length = 0;
  return { ...t, me: done.value };
}
const data = (value: unknown): Answer => ({ data: value, error: null });

Deno.test('a robot writes the way the app does, and asks for ids only', async () => {
  const { me, calls } = await enter({
    answers: {
      create_post: data([{ post_id: 'p' }]),
      add_comment: data([{ comment_id: 'c' }]),
      list_comments: data([{ comment_id: 'b' }, { comment_id: 'c' }]),
      open_direct: data('t'),
      send: data('m'),
      list_messages: data([{ message_id: 'm' }]),
    },
  });
  assertEquals(await me.post('w', 'g', 'T', 'photo'), ok('p'));
  assertEquals(await me.deletePost('p'), ok(null));
  assertEquals(await me.comment('r', 'p', 'T'), ok('c'));
  assertEquals(await me.seesComment('p', 'c'), ok(true));
  assertEquals(await me.seesComment('p', 'x'), ok(false));
  assertEquals(await me.deleteComment('c'), ok(null));
  assertEquals(await me.openTalk('r'), ok('t'));
  assertEquals(await me.say('t', 'T'), ok('m'));
  assertEquals(await me.hears('t', 'm'), ok(true));
  assertEquals(calls, [
    [
      'create_post',
      { acting_as: 'w', content_language: 'en', text: 'T', group: 'g', photo_ids: ['photo'] },
    ],
    ['delete_post', { post: 'p' }],
    ['add_comment', { post: 'p', text: 'T', acting_as: 'r' }],
    ['list_comments', { post: 'p' }],
    ['columns', 'comment_id'],
    ['list_comments', { post: 'p' }],
    ['columns', 'comment_id'],
    ['delete_comment', { comment: 'c' }],
    ['open_direct', { actor: 'r' }],
    ['send', { conversation: 't', text: 'T' }],
    ['list_messages', { conversation: 't' }],
    ['columns', 'message_id'],
  ]);
});

Deno.test('an answer without an id is no success', async () => {
  const { me } = await enter({ answers: { send: data(null), create_post: data([]) } });
  assertEquals(await me.say('t', 'T'), err('unknown'));
  assertEquals(await me.post('w', 'g', 'T'), err('unknown'));
});

Deno.test('a picture goes up in two sizes, is named, and opens whole', async () => {
  const { me, calls, pictures } = await enter({ answers: { register_media: data('photo') } });
  assertEquals(await me.sendPhoto(), ok('photo'));
  assertEquals(calls.slice(0, 2), [
    ['upload', 'posts', `${ID}/<uuid>/thumb.jpg`, 'image/jpeg'],
    ['upload', 'posts', `${ID}/<uuid>/feed.jpg`, 'image/jpeg'],
  ]);
  const [name, args] = calls[2] as [string, Record<string, unknown>];
  assertEquals(name, 'register_media');
  assertEquals(
    { ...args, media_id: '' },
    {
      media_id: '',
      purpose: 'post',
      width: 8,
      height: 8,
      bytes: pictures[0]?.length,
    },
  );
  assertEquals([...(pictures[0] ?? [])].slice(0, 2), [0xff, 0xd8]);
  assertEquals(await me.opensPhoto(OTHER, 'x'), ok(true));
  assertEquals(calls.at(-1), ['download', 'posts', `${OTHER}/x/feed.jpg`]);
});

Deno.test('trouble with a picture is a code', async () => {
  for (const [error, code] of [
    [{ message: 'new row violates row-level security policy', statusCode: '403' }, 'forbidden'],
    [{ message: 'fetch failed' }, 'network'],
    [{ message: EMAIL }, 'unknown'],
  ] as const) {
    const { me, calls } = await enter({ storage: { upload: { error } } });
    assertEquals(await me.sendPhoto(), err(code));
    assertEquals(calls.length, 1);
  }
  const download = (error: { message: string; statusCode?: string } | null, blob?: Blob) =>
    enter({ storage: { download: { data: blob ?? null, error } } });
  // Storage says "not found" for a picture that one may not see.
  const hidden = await download({ message: 'Object not found', statusCode: '404' });
  assertEquals(await hidden.me.opensPhoto(OTHER, 'x'), ok(false));
  const down = await download({ message: 'fetch failed' });
  assertEquals(await down.me.opensPhoto(OTHER, 'x'), err('network'));
  const cut = await download(null, new Blob(['x']));
  assertEquals(await cut.me.opensPhoto(OTHER, 'x'), ok(false));
});

Deno.test('clearing away that fails is only a line in the log', async () => {
  const good = setup({ answers: { robots_tidy: data(3) } });
  await good.adapter.tidy();
  assertEquals([good.calls, good.logs], [[['robots_tidy', {}]], []]);
  const bad = setup({ answers: { robots_tidy: { data: null, error: { code: '42501' } } } });
  await bad.adapter.tidy();
  assertEquals(bad.logs, [['warn', 'robots_not_tidied', { code: 'forbidden' }]]);
});

Deno.test('a story that failed is a line whose fields Sentry takes', () => {
  const { adapter, logs } = setup();
  adapter.storyFailed('sign_in', 'writer:gate:rules_not_accepted');
  assertEquals(logs, [
    ['warn', 'story_failed', { story: 'sign_in', code: 'writer:gate:rules_not_accepted' }],
  ]);
  const [, , fields] = logs[0] as [string, string, Record<string, unknown>];
  for (const [name, value] of Object.entries(fields)) {
    const allowed = FIELDS[name];
    assertEquals([name, allowed instanceof RegExp && allowed.test(String(value))], [name, true]);
  }
});

Deno.test('events, reports and the group go the way the app’s do', async () => {
  const { me, calls } = await enter({
    answers: {
      create_event: data([{ event_id: 'e', post_id: 'p', state: 'published' }]),
      get_event: data([{ going_count: 1 }]),
      list_queue: data([
        { case_id: 'c1', subject_id: 'other' },
        { case_id: 'c2', subject_id: 'p' },
      ]),
      join: data('requested'),
      list_join_requests: data([{ request_id: 'q', actor_id: 'r' }]),
      get_group: data([{ my_role: 'member' }]),
    },
  });
  assertEquals(await me.makeEvent('w', 'g', 'T'), ok('e'));
  assertEquals(await me.sayGoing('e'), ok(null));
  assertEquals(await me.countGoing('e'), ok(1));
  assertEquals(await me.cancelEvent('e'), ok(null));
  assertEquals(await me.report('p'), ok(null));
  assertEquals(await me.findCase('g', 'p'), ok('c2'));
  assertEquals(await me.hide('c2'), ok(null));
  assertEquals(await me.leaveGroup('g'), ok(null));
  assertEquals(await me.askToJoin('g'), ok('requested'));
  assertEquals(await me.findRequest('g', 'r'), ok('q'));
  assertEquals(await me.letIn('q'), ok(null));
  assertEquals(await me.isMember('g'), ok(true));
  assertEquals(calls, [
    [
      'create_event',
      {
        input: {
          acting_as: 'w',
          group: 'g',
          title: 'T',
          content_language: 'en',
          starts_at: '2027-01-04T20:00:00.000Z',
          time_zone: 'America/Chicago',
          mode: 'online',
          online_url: 'https://example.com/robot-check',
        },
      },
    ],
    ['set_going', { event: 'e', going: true }],
    ['get_event', { event: 'e' }],
    ['columns', 'going_count'],
    ['cancel_event', { event: 'e' }],
    ['report', { subject_type: 'post', subject_id: 'p', reason: 'spam' }],
    ['list_queue', { scope_kind: 'group', scope_id: 'g' }],
    ['columns', 'case_id, subject_id'],
    ['act', { case_or_subject: { case_id: 'c2' }, action: 'hide', note: 'Robot check.' }],
    ['leave', { group: 'g' }],
    ['join', { group: 'g' }],
    ['list_join_requests', { group: 'g' }],
    ['columns', 'request_id, actor_id'],
    ['decide_join_request', { request: 'q', approve: true }],
    ['get_group', { group: 'g' }],
    ['columns', 'my_role'],
  ]);
});

Deno.test('what isn’t there is none, and trouble is a code', async () => {
  const empty = await enter({
    answers: {
      get_event: data([{ going_count: null }]),
      list_queue: data([{ case_id: 'c1', subject_id: 'other' }]),
      get_group: data([{ my_role: null }]),
      create_event: data([]),
    },
  });
  assertEquals(await empty.me.countGoing('e'), ok(null));
  assertEquals(await empty.me.findCase('g', 'p'), ok(null));
  assertEquals(await empty.me.findRequest('g', 'r'), ok(null));
  assertEquals(await empty.me.isMember('g'), ok(false));
  assertEquals(await empty.me.makeEvent('w', 'g', 'T'), err('unknown'));
  const refused = { data: null, error: { message: 'kv:forbidden' } };
  const bad = await enter({
    answers: { get_event: refused, list_queue: refused, get_group: refused, create_event: refused },
  });
  assertEquals(await bad.me.countGoing('e'), err('forbidden'));
  assertEquals(await bad.me.findCase('g', 'p'), err('forbidden'));
  assertEquals(await bad.me.isMember('g'), err('forbidden'));
  assertEquals(await bad.me.makeEvent('w', 'g', 'T'), err('forbidden'));
});
