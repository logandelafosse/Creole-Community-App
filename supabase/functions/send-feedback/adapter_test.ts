import { assert, assertEquals, assertNotEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import type { GitHubAppConfig, GitHubClient } from '../_shared/github.ts';
import { err, ok } from '../_shared/result.ts';
import {
  clientIp,
  DAY_TIME_ZONE,
  ipHash,
  localDay,
  makeAdapter,
  makeGitHub,
  sha256Hex,
} from './adapter.ts';
import { RUN_BUDGET_MS, runBudget } from './budget.ts';
import type { AdmitRequest } from './handler.ts';

const IDEM = '0b9f6c1e-4d1a-4c4e-9a59-3f1f8d2b7c10';
const DEVICE_ID = '7d4f2a10-55c3-4b8e-9e7a-1c2d3e4f5a6b';
const SUBMISSION = 'f3a1c2d4-0e5b-4c6d-8e7f-9a0b1c2d3e4f';
const SALT = ['salt', 'for', 'tests'].join('-');
const IP = '203.0.113.9';
const HEX = /^[0-9a-f]{64}$/;

function rpc(answers: Record<string, { data: unknown; error: { message?: string } | null }>) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve(answers[fn] ?? { data: null, error: null });
  };
  return { call, calls };
}

// send-feedback never erases; feedback-erase tests these.
const noErase = {
  issuesOn: () => Promise.resolve(err('unknown')),
  getIssue: () => Promise.resolve(err('unknown')),
  updateIssue: () => Promise.resolve(err('unknown')),
  lockIssue: () => Promise.resolve(err('unknown')),
};

const github: GitHubClient = {
  ...noErase,
  createIssue: () => Promise.resolve(ok(9)),
  // The number of the first sample issue the matcher takes, plus since's length.
  findIssue: (matches, since) => {
    const samples = [
      { title: 'Feedback 7KQ-4M3 · idea', body: '- Reference: 7KQ-4M3' },
      { title: 'Feedback 7KQ-4M2 · idea', body: '' },
      {
        title: 'Renamed',
        body: '### Added by the app\n- Reference: 7KQ-4M2\n',
      },
    ];
    const i = samples.findIndex(matches);
    return Promise.resolve(ok(i < 0 ? null : 100 * (i + 1) + since.length));
  },
};

const NOW = Date.parse('2026-12-23T15:00:00Z');

function adapter(
  over: Partial<Parameters<typeof makeAdapter>[0]> = {},
  answers: Parameters<typeof rpc>[0] = {},
) {
  const r = rpc(answers);
  const lines: string[] = [];
  const a = makeAdapter({
    github,
    call: r.call,
    ip: { ip: IP, source: 'cf-connecting-ip' },
    ipSalt: SALT,
    log: (_level, event) => lines.push(event),
    now: () => NOW,
    budget: runBudget(NOW, RUN_BUDGET_MS, () => NOW),
    ...over,
  });
  return { a, calls: r.calls, lines };
}

Deno.test('the local day turns at midnight in the day time zone, not UTC', () => {
  assertEquals(DAY_TIME_ZONE, 'America/Chicago');
  assertEquals(localDay(new Date('2026-12-23T05:59:59Z'), DAY_TIME_ZONE), '2026-12-22');
  assertEquals(localDay(new Date('2026-12-23T06:00:00Z'), DAY_TIME_ZONE), '2026-12-23');
  // Daylight time: UTC-5.
  assertEquals(localDay(new Date('2026-07-04T04:59:59Z'), DAY_TIME_ZONE), '2026-07-03');
  assertEquals(localDay(new Date('2026-07-04T05:00:00Z'), DAY_TIME_ZONE), '2026-07-04');
});

Deno.test('the IP hash depends on the IP, the salt and the local day', async () => {
  const h = await ipHash(IP, SALT, '2026-12-23');
  assert(HEX.test(h));
  assertEquals(h, await ipHash(IP, SALT, '2026-12-23'));
  assertNotEquals(h, await ipHash(IP, SALT, '2026-12-24'));
  assertNotEquals(h, await ipHash(IP, 'other', '2026-12-23'));
  assertNotEquals(h, await ipHash('203.0.113.10', SALT, '2026-12-23'));
  assertEquals(
    await sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

Deno.test('the client IP: cf-connecting-ip, then x-real-ip, then the last forwarded entry', () => {
  const h = (pairs: Record<string, string>) => clientIp(new Headers(pairs));
  // A caller can put anything in front of x-forwarded-for; only the entry the
  // edge appended (the last) is the real peer.
  assertEquals(h({ 'x-forwarded-for': `1.2.3.4, 5.6.7.8, ${IP}` }), {
    ip: IP,
    source: 'x-forwarded-for',
  });
  assertEquals(h({ 'x-forwarded-for': ` ${IP} ` }), {
    ip: IP,
    source: 'x-forwarded-for',
  });
  assertEquals(h({ 'x-forwarded-for': '1.2.3.4, ', 'x-real-ip': IP }), {
    ip: IP,
    source: 'x-real-ip',
  });
  assertEquals(
    h({
      'cf-connecting-ip': IP,
      'x-real-ip': '9.9.9.9',
      'x-forwarded-for': '1.2.3.4, 9.9.9.9',
    }),
    { ip: IP, source: 'cf-connecting-ip' },
  );
  assertEquals(h({ 'cf-connecting-ip': ' ', 'x-real-ip': IP }), {
    ip: IP,
    source: 'x-real-ip',
  });
  assertEquals(h({}), { ip: 'unknown', source: 'none' });
  assertEquals(h({ 'x-forwarded-for': ' , ' }), {
    ip: 'unknown',
    source: 'none',
  });
});

Deno.test('an IPv6 address counts by its /64', () => {
  const v6 = (ip: string) => clientIp(new Headers({ 'cf-connecting-ip': ip })).ip;
  const net = '2001:db8:85a3:42::/64';
  assertEquals(v6('2001:db8:85a3:42::1'), net);
  assertEquals(v6('2001:0DB8:85a3:0042:ffff:1:2:3'), net);
  assertEquals(v6('2001:db8:85a3:42:8a2e:370:7334:1'), net);
  assertEquals(v6('[2001:db8:85a3:42::9]'), net);
  assertEquals(v6('2001:db8:85a3:42::9%eth0'), net);
  assertEquals(v6('2001:db8:85a3:43::1'), '2001:db8:85a3:43::/64');
  assertEquals(v6('::1'), '0:0:0:0::/64');
  // An IPv4 address written as IPv6 is the IPv4 address.
  assertEquals(v6('::ffff:203.0.113.9'), IP);
  // Not an address: kept as given (lower case), so it still counts on its own.
  assertEquals(v6('2001:db8::1::2'), '2001:db8::1::2');
  assertEquals(v6('1:2:3:4:5:6:7:8:9'), '1:2:3:4:5:6:7:8:9');
  assertEquals(v6('1:2:3:4:5:6:7::8'), '1:2:3:4:5:6:7::8');
  assertEquals(v6('2001:db8:85a3:zz::1'), '2001:db8:85a3:zz::1');
});

Deno.test('visitor hashes: device and IP, or not_configured without the salt', async () => {
  const { a } = adapter();
  const got = await a.visitorHashes(DEVICE_ID);
  assert(got.ok);
  assertEquals(got.value.device, await sha256Hex(DEVICE_ID));
  assertEquals(got.value.ip, await ipHash(IP, SALT, '2026-12-23'));
  assert(!JSON.stringify(got).includes(IP));

  assertEquals(await adapter({ ipSalt: null }).a.visitorHashes(DEVICE_ID), err('not_configured'));
  // With no IP header, every such visitor shares one count (stricter, never looser).
  const noIp = await adapter({ ip: { ip: 'unknown', source: 'none' } }).a.visitorHashes(DEVICE_ID);
  assert(noIp.ok);
  assertEquals(noIp.value.ip, await ipHash('unknown', SALT, '2026-12-23'));
});

Deno.test('configured follows the GitHub client; the IP source is the header name', () => {
  assertEquals(adapter().a.configured, true);
  assertEquals(adapter({ github: null }).a.configured, false);
  assertEquals(adapter().a.ipSource, 'cf-connecting-ip');
});

Deno.test('the text limit is read from api.feedback_settings', async () => {
  const one = adapter(
    {},
    {
      feedback_settings: { data: [{ max_text_chars: 1500 }], error: null },
    },
  );
  assertEquals(await one.a.maxTextChars(), ok(1500));
  assertEquals(one.calls, [['feedback_settings', {}]]);
  for (const data of [[], null, [{ max_text_chars: 0 }], [{ max_text_chars: 'x' }]]) {
    const bad = adapter({}, { feedback_settings: { data, error: null } });
    assertEquals(await bad.a.maxTextChars(), err('unknown'));
  }
});

Deno.test(
  "names come from api.feedback_names; anything unreadable is an error, not 'no names'",
  async () => {
    const account = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    const names = { own: 'Marguerite Thibodeaux', others: ['Odile Fontenot'] };
    const t = adapter({}, { feedback_names: { data: names, error: null } });
    assertEquals(await t.a.names(account), ok(names));
    assertEquals(t.calls, [['feedback_names', { account }]]);
    const none = adapter({}, { feedback_names: { data: { own: null, others: [] }, error: null } });
    assertEquals(await none.a.names(account), ok({ own: null, others: [] }));
    for (const data of [
      null,
      [],
      {},
      { own: null },
      { own: 7, others: [] },
      { own: 'x', others: [1] },
    ]) {
      const bad = adapter({}, { feedback_names: { data, error: null } });
      assertEquals(await bad.a.names(account), err('unknown'));
    }
  },
);

const request: AdmitRequest = {
  key: IDEM,
  account: null,
  device: 'd'.repeat(64),
  ipHash: 'i'.repeat(64),
  kind: 'idea',
  area: null,
  crash: false,
  allowEmail: false,
  replyEmail: null,
  screenshots: [],
};

Deno.test('admit sends every argument, nulls included, and reads the answer', async () => {
  const answer = {
    submission_id: SUBMISSION,
    reference: '7KQ-4M2',
    state: 'pending',
    first_try: true,
    created_at: '2026-12-23T15:04:05.123+00:00',
  };
  const t = adapter({}, { admit_feedback: { data: answer, error: null } });
  assertEquals(
    await t.a.admit(request),
    ok({
      submissionId: SUBMISSION,
      reference: '7KQ-4M2',
      state: 'pending',
      firstTry: true,
      createdAt: '2026-12-23T15:04:05.123+00:00',
    }),
  );
  assertEquals(t.calls, [
    [
      'admit_feedback',
      {
        key: IDEM,
        account: null,
        device: 'd'.repeat(64),
        ip_hash: 'i'.repeat(64),
        kind: 'idea',
        area: null,
        crash: false,
        allow_email: false,
        reply_email: null,
        screenshots: [],
      },
    ],
  ]);

  const limited = adapter(
    {},
    { admit_feedback: { data: null, error: { message: 'kv:rate_limited' } } },
  );
  assertEquals(await limited.a.admit(request), err('rate_limited'));
  // Another send of the key is still in flight (0082): retryable, 422 like an outage.
  const busy = adapter(
    {},
    {
      admit_feedback: { data: null, error: { message: 'kv:busy' } },
    },
  );
  assertEquals(await busy.a.admit(request), err('busy'));
  for (const data of [
    null,
    { ...answer, state: 'lost' },
    {
      ...answer,
      reference: 7,
    },
  ]) {
    const bad = adapter({}, { admit_feedback: { data, error: null } });
    assertEquals(await bad.a.admit(request), err('unknown'));
  }
});

Deno.test('record, find and create go to the RPC and the GitHub client', async () => {
  const t = adapter({}, { record_feedback_issue: { data: null, error: null } });
  assertEquals(await t.a.record(SUBMISSION, 12), ok(null));
  assertEquals(t.calls, [
    [
      'record_feedback_issue',
      {
        submission: SUBMISSION,
        issue_number: 12,
      },
    ],
  ]);
  const gone = adapter(
    {},
    {
      record_feedback_issue: { data: null, error: { message: 'kv:not_found' } },
    },
  );
  assertEquals(await gone.a.record(SUBMISSION, 12), err('not_found'));

  const since = '2026-12-23T15:04:05Z';
  // The title start, or the reference line in the body (sample 3 was renamed).
  assertEquals(await t.a.findIssue('7KQ-4M2', since), ok(200 + since.length));
  assertEquals(await t.a.findIssue('7KQ-4M3', since), ok(100 + since.length));
  assertEquals(await t.a.createIssue({ title: 't', body: 'b', labels: [] }), ok(9));
  const off = adapter({ github: null });
  assertEquals(
    await off.a.createIssue({ title: 't', body: 'b', labels: [] }),
    err('not_configured'),
  );
  assertEquals(await off.a.findIssue('7KQ-4M2', since), err('not_configured'));
});

Deno.test('past the run deadline no outside step starts: timeout', async () => {
  let gh = 0;
  const counting: GitHubClient = {
    ...noErase,
    createIssue: () => (gh++, Promise.resolve(ok(9))),
    findIssue: () => (gh++, Promise.resolve(ok(null))),
  };
  const late = adapter({
    github: counting,
    budget: runBudget(NOW - RUN_BUDGET_MS, RUN_BUDGET_MS, () => NOW),
  });
  assertEquals(late.a.timeLeft(), 0);
  assertEquals(await late.a.maxTextChars(), err('timeout'));
  assertEquals(await late.a.admit(request), err('timeout'));
  assertEquals(await late.a.findIssue('7KQ-4M2', '2026-12-23T15:04:05Z'), err('timeout'));
  assertEquals(await late.a.createIssue({ title: 't', body: 'b', labels: [] }), err('timeout'));
  assertEquals(await late.a.record(SUBMISSION, 12), err('timeout'));
  assertEquals(late.calls, []);
  assertEquals(gh, 0);
  assertEquals(adapter().a.timeLeft(), RUN_BUDGET_MS);
});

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
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const fence = (word: string) => ['-----', word, ' PRIVATE IDEM-----'].join('');
  const b64 = btoa(String.fromCharCode(...der));
  return [fence('BEGIN'), ...(b64.match(/.{1,64}/g) ?? []), fence('END'), ''].join('\n');
}

function githubFetch() {
  const urls: string[] = [];
  const fn = ((url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    const body = u.endsWith('/access_tokens')
      ? { token: ['ghs', 'test'].join('_') }
      : u.includes('?')
        ? []
        : { number: 41 };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 201 }));
  }) as typeof fetch;
  return { fn, urls };
}

Deno.test('the GitHub client makes one installation token per request', async () => {
  const config: GitHubAppConfig = {
    appId: '123456',
    installationId: '7890',
    privateKey: await testPem(),
    owner: 'example-org',
    repo: 'app-feedback',
  };
  const f = githubFetch();
  const gh = makeGitHub(
    f.fn,
    config,
    runBudget(NOW, RUN_BUDGET_MS, () => NOW),
    () => NOW,
  );
  assertEquals(await gh.findIssue(() => false, '2026-12-23T15:04:05Z'), ok(null));
  assertEquals(await gh.createIssue({ title: 't', body: 'b', labels: [] }), ok(41));
  assertEquals(f.urls.filter((u) => u.endsWith('/access_tokens')).length, 1);
  assertEquals(f.urls.length, 3);

  // Past the deadline it asks GitHub nothing: no create starts.
  const late = githubFetch();
  const spent = runBudget(NOW - RUN_BUDGET_MS, RUN_BUDGET_MS, () => NOW);
  const off = makeGitHub(late.fn, config, spent, () => NOW);
  assertEquals((await off.createIssue({ title: 't', body: 'b', labels: [] })).ok, false);
  assertEquals(late.urls, []);
});
