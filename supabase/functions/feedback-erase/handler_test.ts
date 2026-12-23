import { assert, assertEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import { GITHUB_API, type GitHubAppConfig } from '../_shared/github.ts';
import { makeLogger } from '../_shared/log.ts';
import { err, ok } from '../_shared/result.ts';
import { makeAdapter, makeGitHub, RUN_LIMIT_MS, WRITE_GAP_MS } from './adapter.ts';
import {
  ERASED_BODY,
  type EraseStats,
  type Erasure,
  erasedPatch,
  errorCode,
  handle,
  parse,
  spec,
  START_BUDGET_MS,
} from './handler.ts';

// An RSA key made for each run; nothing key-like is stored in the repo.
async function testPem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  let b64 = '';
  for (const b of new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))) {
    b64 += String.fromCharCode(b);
  }
  const fence = (word: string) => ['-----', word, ' PRIVATE KEY-----'].join('');
  return [fence('BEGIN'), ...(btoa(b64).match(/.{1,64}/g) ?? []), fence('END'), ''].join('\n');
}

const PEM = await testPem();
const CONFIG: GitHubAppConfig = {
  appId: '123456',
  installationId: '7890',
  privateKey: PEM,
  owner: 'example-org',
  repo: 'app-feedback',
};
const TOKEN = ['ghs', 'test', 'token'].join('_');
const REPO = `${GITHUB_API}/repos/example-org/app-feedback`;
const ISSUES = `${REPO}/issues`;
const MEMBER_TEXT = 'My phone 555-0100 and me@example.test, the app crashed';

const erasure = (id: number, reference: string, issue: number | null): Erasure => ({
  erasure_id: id,
  reference,
  issue_number: issue,
  since: '2026-12-01T10:00:00+00:00',
});

const issueJson = (number: number, reference: string, labels: string[]) => ({
  number,
  title: `Feedback ${reference} · problem · messages`,
  body: `### What the member wrote\n\`\`\`text\n${MEMBER_TEXT}\n\`\`\`\n### Added by the app\n- Reference: ${reference}\n`,
  labels: labels.map((name) => ({ name })),
});

type Route = (method: string, url: string) => Response | undefined;

interface Sent {
  method: string;
  url: string;
  body: unknown;
  redirect: string | undefined;
  userAgent: string | null;
}

/**
 * A fake GitHub: the token call works and the repo has Issues on unless a
 * route answers them.
 */
function fakeGitHub(route: Route) {
  const sent: Sent[] = [];
  const fn = ((url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    sent.push({
      method,
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : null,
      redirect: init?.redirect,
      userAgent: new Headers(init?.headers).get('user-agent'),
    });
    const answer = route(method, String(url));
    if (answer) return Promise.resolve(answer);
    if (String(url).endsWith('/access_tokens')) {
      return Promise.resolve(new Response(JSON.stringify({ token: TOKEN }), { status: 201 }));
    }
    if (method === 'GET' && String(url) === REPO) {
      return Promise.resolve(new Response(JSON.stringify({ has_issues: true }), { status: 200 }));
    }
    return Promise.resolve(new Response(null, { status: 500 }));
  }) as typeof fetch;
  return { fn, sent };
}

const res = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

interface Db {
  call: RpcCall;
  calls: Array<[string, Record<string, unknown> | undefined]>;
}

/** Each take hands out the next batch, then nothing (taken rows stay leased). */
function fakeDb(
  batches: Erasure[][],
  opts: { recordFails?: boolean; nextFails?: boolean } = {},
): Db {
  const calls: Db['calls'] = [];
  let takes = 0;
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    if (fn === 'job_start') return Promise.resolve({ data: 9, error: null });
    if (fn === 'next_feedback_erasures') {
      return Promise.resolve(
        opts.nextFails
          ? { data: null, error: { message: 'boom', code: 'XX000' } }
          : { data: batches[takes++] ?? [], error: null },
      );
    }
    if (fn === 'record_feedback_erasure' && opts.recordFails) {
      return Promise.resolve({ data: null, error: { message: 'fetch failed', code: 'XX000' } });
    }
    return Promise.resolve({ data: null, error: null });
  };
  return { call, calls };
}

function run(
  batch: Erasure[],
  route: Route,
  opts: {
    configured?: boolean;
    elapsed?: () => number;
    recordFails?: boolean;
    nextFails?: boolean;
    /** Batches the later takes hand out. */
    more?: Erasure[][];
  } = {},
) {
  const gh = fakeGitHub(route);
  const db = fakeDb([batch, ...(opts.more ?? [])], opts);
  const lines: string[] = [];
  // A fake clock: a paced write's wait moves it on, nothing really sleeps.
  const clock = { t: 0, waits: [] as number[] };
  const elapsed = opts.elapsed ?? (() => clock.t);
  const wait = (ms: number) => {
    clock.waits.push(ms);
    clock.t += ms;
    return Promise.resolve();
  };
  const adapter = makeAdapter({
    github:
      opts.configured === false
        ? null
        : makeGitHub(gh.fn, CONFIG, elapsed, () => 1_800_000_000_000, wait),
    call: db.call,
    log: makeLogger('feedback-erase', (l) => lines.push(l)),
    elapsed,
  });
  return { gh, db, lines, clock, go: () => handle({}, adapter) };
}

const records = (db: Db) =>
  db.calls.filter(([fn]) => fn === 'record_feedback_erasure').map(([, a]) => a);
const finished = (db: Db) => db.calls.find(([fn]) => fn === 'job_finish')?.[1];

const NONE: EraseStats = {
  configured: true,
  taken: 0,
  erased: 0,
  gone: 0,
  not_filed: 0,
  failed: 0,
  left: 0,
  not_recorded: 0,
};

Deno.test('spec: cron and the server only, any object body', () => {
  assertEquals(spec.name, 'feedback-erase');
  assertEquals(spec.callers, ['cron', 'service']);
  assertEquals(parse({}), ok({}));
  assertEquals(parse(null), ok({}));
  assertEquals(parse([1]), err('invalid'));
});

Deno.test('the erased issue: fixed title and body, member labels off, closed', () => {
  assertEquals(
    erasedPatch('7KQ-4M2', [
      'feedback',
      'needs-triage',
      'kind:problem',
      'area:messages',
      'platform:ios',
      'crash',
      'has-screenshots',
      'email-ok',
      'copied-to-public',
    ]),
    {
      title: 'Feedback 7KQ-4M2 · erased',
      body:
        '### Erased\n\nThe member who sent this feedback deleted their account, so what they ' +
        'wrote and the details the app added were erased.\n',
      labels: [
        'feedback',
        'kind:problem',
        'area:messages',
        'platform:ios',
        'crash',
        'copied-to-public',
      ],
      state: 'closed',
      state_reason: 'not_planned',
    },
  );
});

Deno.test('an item with an issue: read, patched, locked, recorded as erased', async () => {
  const t = run([erasure(1, '7KQ-4M2', 41)], (method, url) =>
    method === 'GET' && url === `${ISSUES}/41`
      ? res(200, issueJson(41, '7KQ-4M2', ['feedback', 'email-ok', 'kind:problem']))
      : method === 'PATCH'
        ? res(200, { number: 41 })
        : method === 'PUT'
          ? res(204)
          : undefined,
  );
  assertEquals(await t.go(), ok({ ...NONE, taken: 1, erased: 1 }));
  assertEquals(
    t.gh.sent.map((s) => [s.method, s.url.replace(GITHUB_API, '')]),
    [
      ['POST', '/app/installations/7890/access_tokens'],
      ['GET', '/repos/example-org/app-feedback'],
      ['GET', '/repos/example-org/app-feedback/issues/41'],
      ['PATCH', '/repos/example-org/app-feedback/issues/41'],
      ['PUT', '/repos/example-org/app-feedback/issues/41/lock'],
    ],
  );
  assertEquals(t.gh.sent[3]?.body, {
    title: 'Feedback 7KQ-4M2 · erased',
    body: ERASED_BODY,
    labels: ['feedback', 'kind:problem'],
    state: 'closed',
    state_reason: 'not_planned',
  });
  assertEquals(t.gh.sent[4]?.body, { lock_reason: 'resolved' });
  assert(
    t.gh.sent.every((s) => s.redirect === 'manual'),
    'no redirect is followed',
  );
  assert(
    t.gh.sent.every((s) => s.userAgent === 'kv-feedback-erase'),
    'every request names the eraser',
  );
  assertEquals(t.clock.waits, [WRITE_GAP_MS], 'the lock waits a second after the edit');
  assertEquals(records(t.db), [{ erasure: 1, outcome: 'erased', error: null }]);
  assertEquals(t.db.calls[0], ['job_start', { job: 'feedback-erase' }]);
  assertEquals(finished(t.db), {
    run_id: 9,
    status: 'ok',
    stats: { ...NONE, taken: 1, erased: 1 },
    error: null,
  });
});

Deno.test('a pending item is looked up by reference; none found is not_filed', async () => {
  const t = run([erasure(1, '7KQ-4M2', null), erasure(2, 'ABC-DEF', null)], (method, url) => {
    if (method === 'GET' && url.startsWith(`${ISSUES}?`)) {
      return res(200, [issueJson(43, '7KQ-4M2', ['feedback'])]);
    }
    if (method === 'GET' && url === `${ISSUES}/43`) return res(200, issueJson(43, '7KQ-4M2', []));
    if (method === 'PATCH' || method === 'PUT') return res(200, {});
    return undefined;
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 2, erased: 1, not_filed: 1 }));
  assert(
    t.gh.sent.some((s) => s.url.includes('since=2026-12-01T09:55:00Z')),
    "the look-up starts at the item's admission, less five minutes",
  );
  assertEquals(records(t.db), [
    { erasure: 1, outcome: 'erased', error: null },
    { erasure: 2, outcome: 'not_filed', error: null },
  ]);
});

Deno.test('404 or 410 is gone only when a look-up by reference finds no issue', async () => {
  const t = run(
    [erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', 42), erasure(3, 'GHJ-KMN', 44)],
    (method, url) => {
      if (method === 'GET' && url.startsWith(`${ISSUES}?`)) return res(200, []);
      if (url === `${ISSUES}/41`) return res(404);
      if (method === 'GET' && url === `${ISSUES}/42`) return res(200, issueJson(42, 'ABC-DEF', []));
      if (method === 'PATCH' && url === `${ISSUES}/42`) return res(410);
      if (method === 'GET' && url === `${ISSUES}/44`) return res(200, issueJson(44, 'GHJ-KMN', []));
      if (method === 'PATCH') return res(200, {});
      // Deleted after its text was replaced: still erased.
      if (method === 'PUT') return res(404);
      return undefined;
    },
  );
  assertEquals(await t.go(), ok({ ...NONE, taken: 3, gone: 2, erased: 1 }));
  assertEquals(
    records(t.db).map((r) => r?.outcome),
    ['gone', 'gone', 'erased'],
  );
  assertEquals(
    t.gh.sent.filter((s) => s.url.startsWith(`${ISSUES}?`)).length,
    2,
    'each 404 or 410 before the edit is looked up by reference once',
  );
  assert(
    t.gh.sent
      .filter((s) => s.url.startsWith(`${ISSUES}?`))
      .every((s) => s.url.includes('since=2026-12-01T09:55:00Z')),
    "the look-up starts at the item's admission",
  );
});

Deno.test('a 404 for the recorded number erases the issue the reference finds', async () => {
  const t = run([erasure(1, '7KQ-4M2', 41)], (method, url) => {
    if (url === `${ISSUES}/41`) return res(404);
    if (method === 'GET' && url.startsWith(`${ISSUES}?`)) {
      return res(200, [issueJson(57, 'ZZZ-ZZZ', []), issueJson(58, '7KQ-4M2', ['email-ok'])]);
    }
    if (method === 'GET' && url === `${ISSUES}/58`) {
      return res(200, issueJson(58, '7KQ-4M2', ['email-ok']));
    }
    if (url.startsWith(`${ISSUES}/58`)) return res(200, {});
    return undefined;
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 1, erased: 1 }));
  assertEquals(
    t.gh.sent.filter((s) => s.method !== 'GET' && s.method !== 'POST').map((s) => s.url),
    [`${ISSUES}/58`, `${ISSUES}/58/lock`],
  );
  assertEquals(records(t.db), [{ erasure: 1, outcome: 'erased', error: null }]);

  // The found issue answering 404 too is gone, with no second look-up.
  const twice = run([erasure(1, '7KQ-4M2', 41)], (method, url) => {
    if (method === 'GET' && url.startsWith(`${ISSUES}?`)) {
      return res(200, [issueJson(58, '7KQ-4M2', [])]);
    }
    return url.startsWith(`${ISSUES}/`) ? res(404) : undefined;
  });
  assertEquals(await twice.go(), ok({ ...NONE, taken: 1, gone: 1 }));
  assertEquals(twice.gh.sent.filter((s) => s.url.startsWith(`${ISSUES}?`)).length, 1);

  // A failed look-up is a failure, not gone.
  const down = run([erasure(1, '7KQ-4M2', 41)], (_m, url) =>
    url === `${ISSUES}/41` ? res(404) : url.startsWith(`${ISSUES}?`) ? res(503) : undefined,
  );
  assertEquals(await down.go(), ok({ ...NONE, taken: 1, failed: 1 }));
  assertEquals(records(down.db), [
    { erasure: 1, outcome: null, error: 'provider_unavailable:503' },
  ]);
});

Deno.test('with Issues off or the repo refused, the run changes nothing', async () => {
  for (const [answer, error] of [
    [res(200, { has_issues: false }), 'repo:provider_config:issues_off'],
    [res(404), 'repo:provider_config:404'],
    [res(503), 'repo:provider_unavailable:503'],
  ] as const) {
    const t = run(
      [erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', null)],
      (method, url) =>
        method === 'GET' && url === REPO
          ? answer.clone()
          : url.endsWith('/access_tokens')
            ? undefined
            : res(410),
      { more: [[erasure(3, 'GHJ-KMN', 44)]] },
    );
    assertEquals(await t.go(), ok({ ...NONE, taken: 2, left: 2 }));
    assertEquals(records(t.db), [], 'no row is recorded');
    assertEquals(
      t.gh.sent.map((s) => [s.method, s.url.replace(GITHUB_API, '')]),
      [
        ['POST', '/app/installations/7890/access_tokens'],
        ['GET', '/repos/example-org/app-feedback'],
      ],
      'no issue is read or edited',
    );
    assertEquals(finished(t.db)?.status, 'failed');
    assertEquals(finished(t.db)?.error, error);
    assertEquals(t.db.calls.filter(([fn]) => fn === 'next_feedback_erasures').length, 1);
  }
});

Deno.test('an issue locked already is not locked again', async () => {
  const t = run([erasure(1, '7KQ-4M2', 41)], (method, url) => {
    if (method === 'GET' && url === `${ISSUES}/41`) {
      return res(200, { ...issueJson(41, '7KQ-4M2', []), locked: true });
    }
    return method === 'PATCH' ? res(200, {}) : undefined;
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 1, erased: 1 }));
  assert(!t.gh.sent.some((s) => s.method === 'PUT'), 'no lock request');
});

Deno.test('a pull request at the recorded number is a mismatch, and the run goes on', async () => {
  const t = run([erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', 42)], (method, url) => {
    if (method === 'GET' && url === `${ISSUES}/41`) {
      return res(200, { ...issueJson(41, '7KQ-4M2', []), pull_request: { url: 'x' } });
    }
    if (method === 'GET' && url === `${ISSUES}/42`) return res(200, issueJson(42, 'ABC-DEF', []));
    return method === 'PATCH' || method === 'PUT' ? res(200, {}) : undefined;
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 2, failed: 1, erased: 1 }));
  assertEquals(records(t.db), [
    { erasure: 1, outcome: null, error: 'mismatch' },
    { erasure: 2, outcome: 'erased', error: null },
  ]);
  assert(!t.gh.sent.some((s) => s.url.startsWith(`${ISSUES}/41`) && s.method !== 'GET'));
});

Deno.test('a look-up that reads too many pages fails that item only', async () => {
  const full = Array.from({ length: 100 }, (_, i) => issueJson(1000 + i, 'ZZZ-ZZZ', []));
  const t = run([erasure(1, '7KQ-4M2', null), erasure(2, 'ABC-DEF', 42)], (method, url) => {
    if (method === 'GET' && url.startsWith(`${ISSUES}?`)) return res(200, full);
    if (method === 'GET' && url === `${ISSUES}/42`) return res(200, issueJson(42, 'ABC-DEF', []));
    return method === 'PATCH' || method === 'PUT' ? res(200, {}) : undefined;
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 2, failed: 1, erased: 1 }));
  assertEquals(records(t.db), [
    { erasure: 1, outcome: null, error: 'provider_unavailable' },
    { erasure: 2, outcome: 'erased', error: null },
  ]);
});

Deno.test(
  'a run takes batch after batch until the queue is empty, writes a second apart',
  async () => {
    // Issue 41 is item ABC-D2K, 42 is ABC-E2K, and so on.
    const ref = (n: number) => `ABC-${'DEFGH'[n - 41]}2K`;
    const route: Route = (method, url) => {
      const m = /\/issues\/(\d+)$/.exec(url);
      if (method === 'GET' && m) return res(200, issueJson(Number(m[1]), ref(Number(m[1])), []));
      return method === 'PATCH' || method === 'PUT' ? res(200, {}) : undefined;
    };
    const t = run([erasure(1, ref(41), 41), erasure(2, ref(42), 42)], route, {
      more: [[erasure(3, ref(43), 43)], [erasure(4, ref(44), 44), erasure(5, ref(45), 45)]],
    });
    assertEquals(await t.go(), ok({ ...NONE, taken: 5, erased: 5 }));
    assertEquals(
      t.db.calls.filter(([fn]) => fn === 'next_feedback_erasures').length,
      4,
      'three batches, then an empty take ends the run',
    );
    assertEquals(
      t.gh.sent.filter((s) => s.url === REPO).length,
      1,
      'the repo is checked once per run',
    );
    assertEquals(t.clock.waits.length, 9, 'every write after the first waits');
    assert(t.clock.waits.every((w) => w === WRITE_GAP_MS));
    assertEquals(finished(t.db)?.stats, { ...NONE, taken: 5, erased: 5 });

    // Out of time: no further batch is taken.
    let now = 0;
    const late = run(
      [erasure(1, ref(41), 41)],
      (method, url) => {
        const answer = route(method, url);
        if (method === 'PUT') now = START_BUDGET_MS;
        return answer;
      },
      { elapsed: () => now, more: [[erasure(2, ref(42), 42)]] },
    );
    assertEquals(await late.go(), ok({ ...NONE, taken: 1, erased: 1 }));
    assertEquals(late.db.calls.filter(([fn]) => fn === 'next_feedback_erasures').length, 1);
  },
);

Deno.test(
  'a refusal or an outage records its code and leaves the rest for the next run',
  async () => {
    for (const [status, code, level] of [
      [401, 'provider_config:401', 'error'],
      [503, 'provider_unavailable:503', 'warn'],
    ] as const) {
      const t = run(
        [erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', 42)],
        (method, url) => (method === 'GET' && url.startsWith(ISSUES) ? res(status) : undefined),
        { more: [[erasure(3, 'GHJ-KMN', 44)]] },
      );
      assertEquals(await t.go(), ok({ ...NONE, taken: 2, failed: 1, left: 1 }));
      assertEquals(records(t.db), [{ erasure: 1, outcome: null, error: code }]);
      assertEquals(finished(t.db)?.status, 'failed');
      const failed = t.lines
        .map((l) => JSON.parse(l))
        .find((l) => l.event === 'feedback_erase_failed');
      assertEquals(failed?.level, level);
      assertEquals(failed?.erasure_id, 1);
      assertEquals(
        t.gh.sent.filter((s) => s.url.startsWith(ISSUES)).length,
        1,
        'no second item is tried',
      );
      assertEquals(
        t.db.calls.filter(([fn]) => fn === 'next_feedback_erasures').length,
        1,
        'and no further batch is taken',
      );
    }
    // A token GitHub refuses stops the run at the repo check, before any item.
    const t = run([erasure(1, '7KQ-4M2', 41)], (_m, url) =>
      url.endsWith('/access_tokens') ? res(401) : undefined,
    );
    assertEquals(await t.go(), ok({ ...NONE, taken: 1, left: 1 }));
    assertEquals(records(t.db), []);
    assertEquals(finished(t.db)?.error, 'repo:provider_config:401');
  },
);

Deno.test("an issue that is not the item's is never edited", async () => {
  const t = run([erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', 42)], (method, url) => {
    if (method === 'GET' && url === `${ISSUES}/41`) return res(200, issueJson(41, 'ZZZ-ZZZ', []));
    if (method === 'GET' && url === `${ISSUES}/42`) return res(200, issueJson(42, 'ABC-DEF', []));
    if (method === 'PATCH' || method === 'PUT') return res(200, {});
    return undefined;
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 2, failed: 1, erased: 1 }));
  assertEquals(records(t.db), [
    { erasure: 1, outcome: null, error: 'mismatch' },
    { erasure: 2, outcome: 'erased', error: null },
  ]);
  assert(!t.gh.sent.some((s) => s.url.startsWith(`${ISSUES}/41`) && s.method !== 'GET'));
});

Deno.test('no item starts after the time budget; calls end by the run limit', async () => {
  let now = 0;
  const t = run(
    [erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', 42)],
    (method, url) => {
      if (method === 'GET' && url.startsWith(`${ISSUES}/`)) {
        now = START_BUDGET_MS;
        return res(200, issueJson(41, url.endsWith('/41') ? '7KQ-4M2' : 'ABC-DEF', []));
      }
      return method === 'POST' || method === 'GET' ? undefined : res(200, {});
    },
    { elapsed: () => now },
  );
  assertEquals(await t.go(), ok({ ...NONE, taken: 2, erased: 1, left: 1 }));
  assertEquals(records(t.db).length, 1);

  // Past the run limit a call is not sent at all.
  now = RUN_LIMIT_MS;
  const late = run([erasure(1, '7KQ-4M2', 41)], () => undefined, { elapsed: () => 0 });
  const gh = makeGitHub(
    late.gh.fn,
    CONFIG,
    () => now,
    () => 1_800_000_000_000,
  );
  assertEquals(await gh.getIssue(41), err('timeout', { step: 'token' }));
  assertEquals(late.gh.sent, []);
});

Deno.test('without the GitHub secrets nothing is taken', async () => {
  const t = run([erasure(1, '7KQ-4M2', 41)], () => undefined, { configured: false });
  assertEquals(await t.go(), ok({ ...NONE, configured: false }));
  assertEquals(
    t.db.calls.map(([fn]) => fn),
    ['job_start', 'job_finish'],
  );
  assertEquals(t.gh.sent, []);
});

Deno.test('an empty queue mints no token', async () => {
  const t = run([], () => undefined);
  assertEquals(await t.go(), ok(NONE));
  assertEquals(t.gh.sent, []);
});

Deno.test('a failed take fails the run; a failed record is counted', async () => {
  const t = run([], () => undefined, { nextFails: true });
  assertEquals(await t.go(), err('unknown'));
  assertEquals(finished(t.db)?.status, 'failed');
  assertEquals(finished(t.db)?.error, 'next:unknown');

  const r = run(
    [erasure(1, '7KQ-4M2', 41)],
    (method, url) =>
      method !== 'GET'
        ? undefined
        : url === `${ISSUES}/41`
          ? res(404)
          : url.startsWith(`${ISSUES}?`)
            ? res(200, [])
            : undefined,
    { recordFails: true },
  );
  assertEquals(await r.go(), ok({ ...NONE, taken: 1, gone: 1, not_recorded: 1 }));
  assertEquals(finished(r.db)?.status, 'failed');
});

Deno.test('logs carry ids, outcomes and codes: no reference, text or email', async () => {
  const t = run([erasure(1, '7KQ-4M2', 41), erasure(2, 'ABC-DEF', 42)], (method, url) => {
    if (method === 'GET' && url === `${ISSUES}/41`) {
      return res(200, issueJson(41, '7KQ-4M2', ['email-ok']));
    }
    if (method === 'GET' && url.startsWith(ISSUES)) return res(200, issueJson(42, 'ZZZ-ZZZ', []));
    return method === 'POST' || method === 'GET' ? undefined : res(200, {});
  });
  assertEquals(await t.go(), ok({ ...NONE, taken: 2, erased: 1, failed: 1 }));
  const all = t.lines.join('\n');
  assert(t.lines.length >= 2);
  for (const secret of [MEMBER_TEXT, 'me@example.test', '7KQ-4M2', 'ABC-DEF', TOKEN, 'Feedback ']) {
    assert(!all.includes(secret), `logs hold ${secret}`);
  }
});

Deno.test('errorCode keeps a code and an HTTP status, nothing else', () => {
  assertEquals(
    errorCode({ code: 'provider_config', params: { status: 401, step: 'read' } }),
    'provider_config:401',
  );
  assertEquals(errorCode({ code: 'timeout', params: { step: 'lock' } }), 'timeout');
  assertEquals(
    errorCode({ code: 'provider_unavailable', params: { reason: 'too_many' } }),
    'provider_unavailable',
  );
  assertEquals(errorCode({ code: 'Weird Code!' }), 'unknown');
});
