import { assert, assertEquals } from '@std/assert';
import {
  appGitHub,
  appJwt,
  GITHUB_API,
  type GitHubAppConfig,
  githubClient,
  githubConfig,
  installationToken,
  matchesReference,
  pkcs8,
} from './github.ts';
import { pemBody } from './jwt.ts';
import { err, ok, type Result } from './result.ts';

// An RSA key made for each run; nothing key-like is stored in the repo.
async function testKey() {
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
  const pem = [fence('BEGIN'), ...(btoa(b64).match(/.{1,64}/g) ?? []), fence('END'), ''].join('\n');
  return { pem, publicKey: pair.publicKey };
}

const fromB64url = (s: string) =>
  Uint8Array.from(
    atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)),
    (c) => c.charCodeAt(0),
  );
const json = (s: string) => JSON.parse(new TextDecoder().decode(fromB64url(s)));

const NOW = 1_800_000_000;
const TOKEN = ['ghs', 'test', 'token'].join('_');

async function config(): Promise<GitHubAppConfig> {
  return {
    appId: '123456',
    installationId: '7890',
    privateKey: (await testKey()).pem,
    owner: 'example-org',
    repo: 'app-feedback',
  };
}

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function fakeFetch(replies: Array<() => Response | Promise<Response>>) {
  const sent: Sent[] = [];
  let i = 0;
  const fn = ((url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const reply = replies[Math.min(i++, replies.length - 1)];
    return Promise.resolve(reply ? reply() : new Response(null, { status: 500 }));
  }) as typeof fetch;
  return { fn, sent };
}

const reply = (status: number, body?: unknown, headers?: Record<string, string>) => () =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers,
  });

const throws = (name: string) => () => {
  const e = new Error('fetch failed');
  e.name = name;
  throw e;
};

Deno.test('githubConfig needs all four secrets and an owner/name repo', () => {
  const env = (values: Record<string, string>) => ({
    get: (n: string) => values[n],
  });
  const all = {
    KV_FEEDBACK_GITHUB_APP_ID: '123456',
    KV_FEEDBACK_GITHUB_INSTALLATION_ID: ' 7890 ',
    KV_FEEDBACK_GITHUB_PRIVATE_KEY: 'pem',
    KV_FEEDBACK_PUBLIC_REPO: 'example-org/app-feedback',
  };
  assertEquals(githubConfig(env(all)), {
    appId: '123456',
    installationId: '7890',
    privateKey: 'pem',
    owner: 'example-org',
    repo: 'app-feedback',
  });
  for (const name of Object.keys(all)) {
    assertEquals(githubConfig(env({ ...all, [name]: '' })), null, name);
  }
  for (const repo of ['app-feedback', 'a/b/c', '/b', 'a/', 'a b/c', 'a/b?x']) {
    assertEquals(githubConfig(env({ ...all, KV_FEEDBACK_PUBLIC_REPO: repo })), null, repo);
  }
  assertEquals(githubConfig(env({ ...all, KV_FEEDBACK_GITHUB_INSTALLATION_ID: '78x' })), null);
});

Deno.test(
  'the App JWT is RS256, signed by the key, iss the App id, under ten minutes',
  async () => {
    const { pem, publicKey } = await testKey();
    const jwt = await appJwt({ ...(await config()), privateKey: pem }, NOW);
    const [head, payload, sig] = jwt.split('.');
    assertEquals(json(head ?? ''), { alg: 'RS256', typ: 'JWT' });
    assertEquals(json(payload ?? ''), {
      iat: NOW - 60,
      exp: NOW + 540,
      iss: 123456,
    });
    assert(
      await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        publicKey,
        fromB64url(sig ?? ''),
        new TextEncoder().encode(`${head}.${payload}`),
      ),
    );
    // A client id (not digits) is sent as a string; literal \n line breaks work.
    const cid = await appJwt(
      {
        ...(await config()),
        appId: 'Iv23liExample',
        privateKey: pem.replace(/\n/g, '\\n'),
      },
      NOW,
    );
    assertEquals(json(cid.split('.')[1] ?? '').iss, 'Iv23liExample');
  },
);

Deno.test('an installation token is asked for one repo with issues write', async () => {
  const c = await config();
  const f = fakeFetch([reply(201, { token: TOKEN, expires_at: '2027-01-01T00:00:00Z' })]);
  assertEquals(await installationToken(f.fn, c, NOW, 8000), ok(TOKEN));
  const sent = f.sent[0];
  assertEquals(sent?.url, `${GITHUB_API}/app/installations/7890/access_tokens`);
  assertEquals(sent?.method, 'POST');
  assertEquals(sent?.body, {
    repositories: ['app-feedback'],
    permissions: { issues: 'write' },
  });
  assert(sent?.headers.get('authorization')?.startsWith('Bearer ey'));
  assertEquals(sent?.headers.get('accept'), 'application/vnd.github+json');
  assertEquals(sent?.headers.get('x-github-api-version'), '2022-11-28');
  assert(sent?.headers.get('user-agent'));
});

Deno.test('GitHub answers map to codes with the status and step only', async () => {
  const c = await config();
  const cases: Array<[() => Response | Promise<Response>, Result<string>]> = [
    [
      reply(401, { message: 'Bad credentials' }),
      err('provider_config', { status: 401, step: 'token' }),
    ],
    [reply(404), err('provider_config', { status: 404, step: 'token' })],
    [reply(422), err('provider_config', { status: 422, step: 'token' })],
    [reply(403), err('provider_config', { status: 403, step: 'token' })],
    [
      reply(403, {}, { 'x-ratelimit-remaining': '0' }),
      err('provider_unavailable', { status: 403, step: 'token' }),
    ],
    [
      reply(403, {}, { 'retry-after': '30' }),
      err('provider_unavailable', { status: 403, step: 'token' }),
    ],
    [reply(429), err('provider_unavailable', { status: 429, step: 'token' })],
    [reply(500), err('provider_unavailable', { status: 500, step: 'token' })],
    [reply(503), err('provider_unavailable', { status: 503, step: 'token' })],
    [reply(201, { nope: true }), err('provider_unavailable', { status: 201, step: 'token' })],
    [throws('TimeoutError'), err('timeout', { step: 'token' })],
    [throws('AbortError'), err('timeout', { step: 'token' })],
    [throws('TypeError'), err('network', { step: 'token' })],
  ];
  for (const [answer, want] of cases) {
    assertEquals(await installationToken(fakeFetch([answer]).fn, c, NOW, 8000), want);
  }
  // Out of time: nothing is sent.
  const late = fakeFetch([reply(201, { token: TOKEN })]);
  assertEquals(await installationToken(late.fn, c, NOW, 0), err('timeout', { step: 'token' }));
  assertEquals(late.sent, []);
});

Deno.test('a key GitHub gave as PKCS#1 is a config problem, not a throw', async () => {
  const c = { ...(await config()), privateKey: 'not a key' };
  const f = fakeFetch([reply(201, { token: TOKEN })]);
  assertEquals(
    await installationToken(f.fn, c, NOW, 8000),
    err('provider_config', { reason: 'bad_key', step: 'token' }),
  );
  assertEquals(f.sent, []);
});

const repo = { owner: 'example-org', repo: 'app-feedback' };
const tokenOk = () => Promise.resolve(ok(TOKEN));

Deno.test('createIssue posts the title, body and labels with the token', async () => {
  const f = fakeFetch([reply(201, { number: 41 })]);
  const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
  const draft = {
    title: 'Feedback 7KQ-4M2 · idea',
    body: 'b',
    labels: ['feedback'],
  };
  assertEquals(await gh.createIssue(draft), ok(41));
  assertEquals(f.sent[0]?.url, `${GITHUB_API}/repos/example-org/app-feedback/issues`);
  assertEquals(f.sent[0]?.method, 'POST');
  assertEquals(f.sent[0]?.body, draft);
  assertEquals(f.sent[0]?.headers.get('authorization'), `Bearer ${TOKEN}`);

  for (const [status, code] of [
    [422, 'provider_config'],
    [410, 'provider_config'],
    [502, 'provider_unavailable'],
  ] as const) {
    const g = githubClient(fakeFetch([reply(status)]).fn, repo, tokenOk, () => 8000);
    assertEquals(await g.createIssue(draft), err(code, { status, step: 'create' }));
  }
  const noToken = githubClient(
    f.fn,
    repo,
    () => Promise.resolve(err('provider_config', { status: 401, step: 'token' })),
    () => 8000,
  );
  assertEquals(
    await noToken.createIssue(draft),
    err('provider_config', { status: 401, step: 'token' }),
  );
});

const issue = (number: number, title: string, extra: Record<string, unknown> = {}) => ({
  number,
  title,
  ...extra,
});

/** The adapter's matcher in small: the title start, or the reference line in the body. */
const forRef =
  (ref: string) =>
  ({ title, body }: { title: string; body: string }) =>
    title.startsWith(`Feedback ${ref} ·`) || body.split('\n').includes(`- Reference: ${ref}`);

Deno.test("GitHub's own key file works as it is, with nothing to convert", async () => {
  const { pem } = await testKey();
  const whole = pemBody(pem);
  // PKCS #8 for a 2048-bit key: 26 bytes of header, then the PKCS #1 key.
  const word = ['RSA', 'PRIVATE KEY'].join(' ');
  const inner = btoa(String.fromCharCode(...whole.slice(26))).match(/.{1,64}/g) ?? [];
  const file = [`-----BEGIN ${word}-----`, ...inner, `-----END ${word}-----`, ''];
  assertEquals(pkcs8(file.join('\n')), whole);
  // A form that turns line breaks into spaces, or into backslash-n, changes nothing.
  assertEquals(pkcs8(file.join(' ')), whole);
  assertEquals(pkcs8(file.join('\\n')), whole);
  assertEquals(pkcs8(pem), whole);
});

Deno.test('findIssue lists issues since the item was admitted and matches them', async () => {
  const f = fakeFetch([
    reply(200, [
      issue(5, 'Feedback 7KQ-4M3 · idea'),
      issue(6, 'Feedback 7KQ-4M2 · problem', { pull_request: {} }),
      issue(7, 'Re: Feedback 7KQ-4M2 · problem'),
      issue(8, 'Feedback 7KQ-4M2 · problem · messages'),
    ]),
  ]);
  const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
  assertEquals(await gh.findIssue(forRef('7KQ-4M2'), '2026-12-23T15:04:05.123456+00:00'), ok(8));
  const url = new URL(f.sent[0]?.url ?? '');
  assertEquals(url.origin + url.pathname, `${GITHUB_API}/repos/example-org/app-feedback/issues`);
  // Five minutes before the item, for clock skew; `since` is GitHub's updated-at filter.
  assertEquals(url.searchParams.get('since'), '2026-12-23T14:59:05Z');
  assertEquals(url.searchParams.get('state'), 'all');
  // Only the repo's people and the App can set a label, so an outsider's issue that
  // carries somebody's reference in its title is never taken for theirs.
  assertEquals(url.searchParams.get('labels'), 'feedback');
  assertEquals(url.searchParams.get('per_page'), '100');
  assertEquals(url.searchParams.get('page'), '1');

  const none = fakeFetch([reply(200, [issue(5, 'Feedback 7KQ-4M3 · idea')])]);
  assertEquals(
    await githubClient(none.fn, repo, tokenOk, () => 8000).findIssue(
      forRef('7KQ-4M2'),
      '2026-12-23T15:04:05Z',
    ),
    ok(null),
  );
  assertEquals(none.sent.length, 1);
});

Deno.test('findIssue also matches the body, read as empty when GitHub gives none', async () => {
  // A triager renamed the issue; its body still holds the reference line.
  const f = fakeFetch([
    reply(200, [
      issue(4, 'Crash on open', { body: null }),
      issue(9, 'Blank chat screen', {
        body: '### Added by the app\n- Reference: 7KQ-4M2\n',
      }),
    ]),
  ]);
  const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
  assertEquals(await gh.findIssue(forRef('7KQ-4M2'), '2026-12-23T15:04:05Z'), ok(9));
  const seen: string[] = [];
  const g = githubClient(
    fakeFetch([reply(200, [issue(3, 't', { body: 7 }), issue(4, 'u', { body: 'b' })])]).fn,
    repo,
    tokenOk,
    () => 8000,
  );
  await g.findIssue(({ body }) => (seen.push(body), false), '2026-12-23T15:04:05Z');
  assertEquals(seen, ['', 'b']);
});

Deno.test(
  'findIssue reads at most three full pages, and finding nothing in them is an error',
  async () => {
    const full = Array.from({ length: 100 }, (_, n) => issue(n + 1, `Other ${n}`));
    const f = fakeFetch([reply(200, full)]);
    const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
    // More issues than it reads: the one for the item may be past them, so nothing is created.
    assertEquals(
      await gh.findIssue(forRef('7KQ-4M2'), '2026-12-23T15:04:05Z'),
      err('provider_unavailable', { reason: 'too_many', step: 'find' }),
    );
    assertEquals(
      f.sent.map((s) => new URL(s.url).searchParams.get('page')),
      ['1', '2', '3'],
    );

    const second = fakeFetch([
      reply(200, full),
      reply(200, [issue(250, 'Feedback 7KQ-4M2 · idea')]),
    ]);
    assertEquals(
      await githubClient(second.fn, repo, tokenOk, () => 8000).findIssue(
        forRef('7KQ-4M2'),
        '2026-12-23T15:04:05Z',
      ),
      ok(250),
    );
    const partial = fakeFetch([reply(200, full), reply(200, full), reply(200, full.slice(1))]);
    assertEquals(
      await githubClient(partial.fn, repo, tokenOk, () => 8000).findIssue(
        forRef('7KQ-4M2'),
        '2026-12-23T15:04:05Z',
      ),
      ok(null),
    );

    for (const [answer, want] of [
      [reply(500), err('provider_unavailable', { status: 500, step: 'find' })],
      [reply(200, { not: 'a list' }), err('provider_unavailable', { status: 200, step: 'find' })],
      [throws('TimeoutError'), err('timeout', { step: 'find' })],
    ] as const) {
      const g = githubClient(fakeFetch([answer]).fn, repo, tokenOk, () => 8000);
      assertEquals(await g.findIssue(forRef('7KQ-4M2'), '2026-12-23T15:04:05Z'), want);
    }
    const bad = githubClient(fakeFetch([reply(200, [])]).fn, repo, tokenOk, () => 8000);
    assertEquals(
      await bad.findIssue(forRef('7KQ-4M2'), 'yesterday'),
      err('unknown', { step: 'find' }),
    );
  },
);

// Erasing an issue (feedback-erase) --------------------------------------------------------

const patch = {
  title: 'Feedback 7KQ-4M2 · erased',
  body: 'b',
  labels: ['feedback'],
  state: 'closed' as const,
  state_reason: 'not_planned' as const,
};

Deno.test(
  'getIssue reads the title, body, label names and lock; 404 and 410 are null',
  async () => {
    const f = fakeFetch([
      reply(200, {
        number: 41,
        title: 't',
        body: null,
        labels: [{ name: 'feedback' }, 'kind:idea'],
      }),
      reply(200, { number: 41, title: 't', body: 'b', labels: [], locked: true }),
    ]);
    const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
    assertEquals(
      await gh.getIssue(41),
      ok({ title: 't', body: '', labels: ['feedback', 'kind:idea'], locked: false }),
    );
    assertEquals(await gh.getIssue(41), ok({ title: 't', body: 'b', labels: [], locked: true }));
    assertEquals(f.sent[0]?.url, `${GITHUB_API}/repos/example-org/app-feedback/issues/41`);
    assertEquals(f.sent[0]?.method, 'GET');
    assertEquals(f.sent[0]?.headers.get('authorization'), `Bearer ${TOKEN}`);
    for (const status of [404, 410]) {
      const g = githubClient(fakeFetch([reply(status)]).fn, repo, tokenOk, () => 8000);
      assertEquals(await g.getIssue(41), ok(null));
    }
    for (const [answer, want] of [
      [reply(301), err('provider_config', { status: 301, step: 'read' })],
      [reply(401), err('provider_config', { status: 401, step: 'read' })],
      [reply(503), err('provider_unavailable', { status: 503, step: 'read' })],
      [
        reply(200, { number: 41, title: 't', labels: [], pull_request: {} }),
        err('mismatch', { reason: 'pull_request', step: 'read' }),
      ],
      [
        reply(200, { number: 41, labels: [] }),
        err('provider_unavailable', { status: 200, step: 'read' }),
      ],
    ] as const) {
      const g = githubClient(fakeFetch([answer]).fn, repo, tokenOk, () => 8000);
      assertEquals(await g.getIssue(41), want);
    }
  },
);

Deno.test('updateIssue patches and lockIssue locks as resolved; 404 and 410 are gone', async () => {
  const f = fakeFetch([reply(200, { number: 41 }), reply(204)]);
  const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
  assertEquals(await gh.updateIssue(41, patch), ok('done'));
  assertEquals(await gh.lockIssue(41), ok('done'));
  assertEquals(
    f.sent.map((s) => [s.method, s.url, s.body]),
    [
      ['PATCH', `${GITHUB_API}/repos/example-org/app-feedback/issues/41`, patch],
      [
        'PUT',
        `${GITHUB_API}/repos/example-org/app-feedback/issues/41/lock`,
        { lock_reason: 'resolved' },
      ],
    ],
  );
  for (const status of [404, 410]) {
    const g = githubClient(fakeFetch([reply(status)]).fn, repo, tokenOk, () => 8000);
    assertEquals(await g.updateIssue(41, patch), ok('gone'));
    assertEquals(await g.lockIssue(41), ok('gone'));
  }
  const g = githubClient(fakeFetch([reply(422)]).fn, repo, tokenOk, () => 8000);
  assertEquals(
    await g.updateIssue(41, patch),
    err('provider_config', { status: 422, step: 'update' }),
  );
  assertEquals(await g.lockIssue(41), err('provider_config', { status: 422, step: 'lock' }));
});

Deno.test('issuesOn reads has_issues from the repo; a refusal is an error', async () => {
  const f = fakeFetch([reply(200, { has_issues: true }), reply(200, { has_issues: false })]);
  const gh = githubClient(f.fn, repo, tokenOk, () => 8000);
  assertEquals(await gh.issuesOn(), ok(true));
  assertEquals(await gh.issuesOn(), ok(false));
  assertEquals(f.sent[0]?.url, `${GITHUB_API}/repos/example-org/app-feedback`);
  assertEquals(f.sent[0]?.method, 'GET');
  for (const [answer, want] of [
    [reply(404), err('provider_config', { status: 404, step: 'repo' })],
    [reply(410), err('provider_config', { status: 410, step: 'repo' })],
    [reply(503), err('provider_unavailable', { status: 503, step: 'repo' })],
    [reply(200, { name: 'x' }), err('provider_unavailable', { status: 200, step: 'repo' })],
  ] as const) {
    const g = githubClient(fakeFetch([answer]).fn, repo, tokenOk, () => 8000);
    assertEquals(await g.issuesOn(), want);
  }
});

Deno.test(
  'the user agent names the caller: send-feedback by default, or the one given',
  async () => {
    const f = fakeFetch([reply(200, { has_issues: true })]);
    await githubClient(f.fn, repo, tokenOk, () => 8000).issuesOn();
    assertEquals(f.sent[0]?.headers.get('user-agent'), 'kv-send-feedback');
    const e = fakeFetch([reply(201, { token: TOKEN }), reply(200, { has_issues: true })]);
    const gh = appGitHub(
      e.fn,
      await config(),
      () => 8000,
      () => NOW,
      'kv-feedback-erase',
    );
    assertEquals(await gh.issuesOn(), ok(true));
    assertEquals(
      e.sent.map((s) => s.headers.get('user-agent')),
      ['kv-feedback-erase', 'kv-feedback-erase'],
      'the token request too',
    );
  },
);

Deno.test(
  'matchesReference: CRLF bodies match; a body with no app section matches by title only',
  () => {
    const m = matchesReference('7KQ-4M2');
    const crlf = 'What the member wrote\r\n\r\n### Added by the app\r\n- Reference: 7KQ-4M2\r\n';
    assert(m({ title: 'Renamed', body: crlf }));
    assert(!m({ title: 'Renamed', body: 'Some text\n- Reference: 7KQ-4M2\n' }));
    assert(!m({ title: 'Renamed', body: '- Reference: 7KQ-4M2' }));
    assert(m({ title: 'Feedback 7KQ-4M2 · idea', body: '' }));
  },
);
