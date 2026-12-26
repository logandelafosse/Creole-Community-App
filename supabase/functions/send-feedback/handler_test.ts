import { assert, assertEquals } from '@std/assert';
import type { Caller } from '../_shared/caller.ts';
import type { LogLevel } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { statusFor } from '../_shared/serve.ts';
import {
  type AdmitRequest,
  type Admitted,
  type FeedbackInput,
  issueBody,
  type IssueDraft,
  issueLabels,
  issueTitle,
  matchesReference,
  MAX_SCREENSHOTS_BOUND,
  MAX_TEXT_BOUND,
  parse,
  type SendFeedbackAdapter,
  spec,
  titleStart,
} from './handler.ts';

// Made-up ids. Built at run time where they look like secrets or addresses.
const IDEM = '0b9f6c1e-4d1a-4c4e-9a59-3f1f8d2b7c10';
const DEVICE_ID = '7d4f2a10-55c3-4b8e-9e7a-1c2d3e4f5a6b';
const SUBMISSION = 'f3a1c2d4-0e5b-4c6d-8e7f-9a0b1c2d3e4f';
const ACCOUNT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const SHOT = 'c0ffee00-1234-4abc-8def-0123456789ab';
const EMAIL = ['someone', 'example.org'].join('@');
const IP = '203.0.113.9';
const TEXT = 'The messages screen is blank after I open a chat.';
const DETAIL = 'Find events near me faster.';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const member: Caller = { kind: 'member', accountId: ACCOUNT };
const visitor: Caller = { kind: 'visitor' };

function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    idempotency_key: IDEM,
    signed_in: true,
    kind: 'problem',
    text: TEXT,
    detail: null,
    area: 'messages',
    crash: false,
    app: {
      version: '1.0.0',
      build: '42',
      variant: 'prod',
      platform: 'android',
      ui_language: 'en',
    },
    device: { model: 'Pixel 8', os: 'Android 15' },
    allow_email: false,
    reply_email: null,
    device_id: null,
    screenshots: [],
    ...over,
  };
}

function input(over: Record<string, unknown> = {}): FeedbackInput {
  const parsed = parse(body(over));
  if (!parsed.ok) throw new Error(`test body did not parse: ${parsed.code}`);
  return parsed.value;
}

const visitorBody = {
  signed_in: false,
  device_id: DEVICE_ID,
  reply_email: EMAIL,
};

Deno.test('the longest text and detail parse() takes fit in the body limit', () => {
  // Half an emoji is six bytes as JSON text, the most any one character needs.
  const words = '\ud83d'.repeat(MAX_TEXT_BOUND);
  const sent = body({
    kind: 'idea',
    text: words,
    detail: words,
    reply_email: `${'a'.repeat(240)}@example.org`,
    screenshots: Array.from({ length: MAX_SCREENSHOTS_BOUND }, () => SHOT),
  });
  assertEquals(parse(sent).ok, true);
  const bytes = new TextEncoder().encode(JSON.stringify(sent)).length;
  assert(bytes <= (spec.maxBodyBytes ?? 0), `${bytes} bytes`);
});

function admitted(over: Partial<Admitted> = {}): Admitted {
  return {
    submissionId: SUBMISSION,
    reference: '7KQ-4M2',
    state: 'pending',
    firstTry: true,
    memberCode: 'M-7F3A9',
    createdAt: '2026-12-23T15:04:05.123456+00:00',
    ...over,
  };
}

interface LogEntry {
  level: LogLevel;
  event: string;
  fields: Record<string, unknown>;
}

function fake(
  opts: {
    configured?: boolean;
    maxText?: Result<number>;
    hashes?: Result<{ device: string; ip: string }>;
    admit?: Result<Admitted>;
    find?: Result<number | null>;
    create?: Result<number>;
    record?: Result<null>;
    timeLeft?: number;
  } = {},
) {
  const calls: string[] = [];
  const logs: LogEntry[] = [];
  const created: IssueDraft[] = [];
  const admits: AdmitRequest[] = [];
  let t = 1_000;
  const adapter: SendFeedbackAdapter = {
    configured: opts.configured ?? true,
    maxTextChars: () => {
      calls.push('settings');
      return Promise.resolve(opts.maxText ?? ok(2000));
    },
    visitorHashes: (deviceId) => {
      calls.push(`hashes:${deviceId === DEVICE_ID}`);
      return Promise.resolve(opts.hashes ?? ok({ device: 'd'.repeat(64), ip: 'i'.repeat(64) }));
    },
    admit: (req) => {
      calls.push('admit');
      admits.push(req);
      return Promise.resolve(opts.admit ?? ok(admitted()));
    },
    findIssue: (reference, since) => {
      calls.push(`find:${reference}:${since}`);
      return Promise.resolve(opts.find ?? ok(null));
    },
    createIssue: (draft) => {
      calls.push('create');
      created.push(draft);
      return Promise.resolve(opts.create ?? ok(17));
    },
    record: (submission, issue) => {
      calls.push(`record:${submission}:${issue}`);
      return Promise.resolve(opts.record ?? ok(null));
    },
    clock: () => (t += 250),
    timeLeft: () => opts.timeLeft ?? 20_000,
    ipSource: 'x-forwarded-for',
    log: (level, event, fields = {}) => {
      logs.push({ level, event, fields });
    },
  };
  return { adapter, calls, logs, created, admits };
}

const events = (logs: LogEntry[]) => logs.map((l) => `${l.level}:${l.event}`);

// Spec and parse ----------------------------------------------------------------------------

Deno.test('the spec: members and visitors', () => {
  assertEquals(spec.name, 'send-feedback');
  assertEquals(spec.callers, ['member', 'visitor']);
});

Deno.test('parse keeps the fields the function uses', () => {
  assertEquals(
    parse(body({ text: `  ${TEXT}\n`, screenshots: [SHOT.toUpperCase()] })),
    ok({
      idempotencyKey: IDEM,
      signedIn: true,
      kind: 'problem',
      text: TEXT,
      detail: null,
      area: 'messages',
      crash: false,
      app: {
        version: '1.0.0',
        build: '42',
        variant: 'prod',
        platform: 'android',
        uiLanguage: 'en',
      },
      device: { model: 'Pixel 8', os: 'Android 15' },
      allowEmail: false,
      replyEmail: null,
      deviceId: null,
      screenshots: [SHOT],
    }),
  );
});

Deno.test('parse drops the phone for an idea and the detail for a problem', () => {
  const idea = input({ kind: 'idea', detail: `  ${DETAIL} `, area: null });
  assertEquals([idea.device, idea.detail, idea.area], [null, DETAIL, null]);
  assertEquals(input({ detail: DETAIL }).detail, null);
  assertEquals(input({ kind: 'idea', detail: '   ' }).detail, null);
});

Deno.test('parse takes text up to its fixed bound, counted in characters', () => {
  assertEquals(input({ text: 'é'.repeat(MAX_TEXT_BOUND) }).text.length, MAX_TEXT_BOUND);
  // An emoji is one character, though two UTF-16 units.
  assertEquals(parse(body({ text: '🙂'.repeat(MAX_TEXT_BOUND) })).ok, true);
  assertEquals(parse(body({ screenshots: Array(MAX_SCREENSHOTS_BOUND).fill(SHOT) })).ok, true);
});

Deno.test('parse refuses anything out of shape or past its bounds', () => {
  const app = body().app as Record<string, unknown>;
  const bad: unknown[] = [
    null,
    'x',
    [],
    {},
    body({ idempotency_key: 'not-a-uuid' }),
    body({ idempotency_key: undefined }),
    body({ signed_in: 'yes' }),
    body({ kind: 'bug' }),
    body({ text: '' }),
    body({ text: '  \n ' }),
    body({ text: 7 }),
    body({ text: 'a\u0000b' }),
    body({ text: 'x'.repeat(MAX_TEXT_BOUND + 1) }),
    body({ kind: 'idea', detail: 'x'.repeat(MAX_TEXT_BOUND + 1) }),
    body({ kind: 'idea', detail: 'a\u0000b' }),
    body({ kind: 'idea', detail: 3 }),
    body({ area: 'kitchen' }),
    body({ area: 'constructor' }),
    body({ crash: 'no' }),
    body({ kind: 'idea', crash: true }),
    body({ app: null }),
    body({ app: { ...app, version: 'v'.repeat(21) } }),
    body({ app: { ...app, version: '' } }),
    body({ app: { ...app, build: '4\n2' } }),
    body({ app: { ...app, variant: 7 } }),
    body({ app: { ...app, platform: 'windows' } }),
    body({ app: { ...app, ui_language: 'de' } }),
    body({ device: { model: 'm'.repeat(61), os: 'Android 15' } }),
    body({ device: { model: 'Pixel 8', os: 'o'.repeat(41) } }),
    body({ device: 'Pixel 8' }),
    body({ allow_email: 'true' }),
    body({ reply_email: 'no-at-sign' }),
    body({ reply_email: `${'a'.repeat(250)}@${'b'.repeat(4)}` }),
    body({ reply_email: `two ${EMAIL}` }),
    body({ device_id: 'device-1' }),
    body({ screenshots: null }),
    body({ screenshots: ['shot-1'] }),
    body({ screenshots: Array(MAX_SCREENSHOTS_BOUND + 1).fill(SHOT) }),
  ];
  for (const b of bad) {
    assertEquals(parse(b), err('invalid'), JSON.stringify(b)?.slice(0, 80));
  }
});

Deno.test('result codes map to the statuses in the spec', () => {
  const want: Record<string, number> = {
    invalid: 400,
    unauthenticated: 401,
    rate_limited: 429,
    timeout: 504,
    network: 502,
    unknown: 500,
    feedback_off: 422,
    not_configured: 422,
    provider_unavailable: 422,
    provider_config: 422,
    // Another send of the same key is still in flight (0082): the app's "try again".
    busy: 422,
  };
  for (const [code, status] of Object.entries(want)) {
    assertEquals(statusFor(code), status, code);
  }
});

// handle ----------------------------------------------------------------------------------

Deno.test('signed_in without a member is unauthenticated, before anything else', async () => {
  const f = fake();
  assertEquals(
    await spec.handle(input({ ...visitorBody, signed_in: true }), f.adapter, visitor),
    err('unauthenticated'),
  );
  // An Auth outage looks the same: the token was not taken as a member's.
  const off = fake({ configured: false });
  assertEquals(
    await spec.handle(input({ signed_in: true }), off.adapter, visitor),
    err('unauthenticated'),
  );
  assertEquals([...f.calls, ...off.calls], []);
});

Deno.test('a visitor needs a device id and sends no screenshots', async () => {
  const f = fake();
  assertEquals(
    await spec.handle(input({ ...visitorBody, device_id: null }), f.adapter, visitor),
    err('invalid'),
  );
  assertEquals(
    await spec.handle(input({ ...visitorBody, screenshots: [SHOT] }), f.adapter, visitor),
    err('invalid'),
  );
  assertEquals(f.calls, []);
});

Deno.test('past the run deadline (a slow member check) nothing runs: timeout', async () => {
  const f = fake({ timeLeft: 0 });
  assertEquals(await spec.handle(input(), f.adapter, member), err('timeout'));
  // Checked before signed_in, since a member check that timed out leaves a visitor.
  assertEquals(await spec.handle(input(), f.adapter, visitor), err('timeout'));
  assertEquals(f.calls, []);
});

Deno.test('a member token with signed_in false is still a member', async () => {
  const f = fake();
  const result = await spec.handle(input({ signed_in: false }), f.adapter, member);
  assertEquals(result, ok({ reference: '7KQ-4M2' }));
  assertEquals(f.calls.slice(0, 2), ['settings', 'admit']);
  assertEquals(f.admits[0]?.account, ACCOUNT);
  assertEquals(f.admits[0]?.device, null);
  assertEquals(f.admits[0]?.ipHash, null);
  assertEquals(f.logs[0]?.fields.caller, 'member');
  assert(!f.created[0]?.labels.includes('signed-out'));
});

Deno.test('only members and visitors are served', async () => {
  const f = fake();
  assertEquals(await spec.handle(input(), f.adapter, { kind: 'service' }), err('forbidden'));
  assertEquals(f.calls, []);
});

Deno.test('without the GitHub secrets nothing is admitted: not_configured', async () => {
  const f = fake({ configured: false });
  assertEquals(await spec.handle(input(), f.adapter, member), err('not_configured'));
  assertEquals(
    await spec.handle(input(visitorBody), f.adapter, { kind: 'visitor' }),
    err('not_configured'),
  );
  assertEquals(f.calls, []);
});

Deno.test('text or detail past the configured limit is invalid and not admitted', async () => {
  const f = fake({ maxText: ok(10) });
  assertEquals(
    await spec.handle(input({ text: 'x'.repeat(11) }), f.adapter, member),
    err('invalid'),
  );
  assertEquals(
    await spec.handle(
      input({ kind: 'idea', text: 'short', detail: 'y'.repeat(11) }),
      f.adapter,
      member,
    ),
    err('invalid'),
  );
  assertEquals(f.calls, ['settings', 'settings']);

  const exact = fake({ maxText: ok(10) });
  assertEquals(
    (await spec.handle(input({ text: '🙂'.repeat(10) }), exact.adapter, member)).ok,
    true,
  );

  // The settings read failing: its code, and nothing admitted.
  for (const code of ['network', 'timeout', 'unknown']) {
    const down = fake({ maxText: err(code) });
    assertEquals(await spec.handle(input(), down.adapter, member), err(code));
    assertEquals(await spec.handle(input(visitorBody), down.adapter, visitor), err(code));
    assertEquals(down.calls, ['settings', 'settings']);
  }
});

Deno.test('a member problem is admitted, filed and recorded', async () => {
  const f = fake();
  const result = await spec.handle(
    input({
      allow_email: true,
      reply_email: EMAIL,
      device_id: DEVICE_ID,
      screenshots: [SHOT],
    }),
    f.adapter,
    member,
  );
  assertEquals(result, ok({ reference: '7KQ-4M2' }));
  assertEquals(f.calls, ['settings', 'admit', 'create', `record:${SUBMISSION}:17`]);
  // The account comes from the caller; a member's reply address and device id are
  // dropped: no visitor hashes are made, admit gets no email, device or IP hash.
  assert(!f.calls.some((c) => c.startsWith('hashes')));
  assertEquals(f.admits, [
    {
      key: IDEM,
      account: ACCOUNT,
      device: null,
      ipHash: null,
      kind: 'problem',
      area: 'messages',
      crash: false,
      allowEmail: true,
      replyEmail: null,
      screenshots: [SHOT],
    },
  ]);
  assertEquals(f.created[0]?.title, 'Feedback 7KQ-4M2 · problem · messages');
  assertEquals(events(f.logs), ['info:feedback_admitted', 'info:feedback_sent']);
  assertEquals(f.logs[0]?.fields, {
    submission_id: SUBMISSION,
    kind: 'problem',
    caller: 'member',
    first_try: true,
  });
  assertEquals(f.logs[1]?.fields, {
    submission_id: SUBMISSION,
    issue_number: 17,
    ms: 250,
  });
});

Deno.test('a visitor is admitted with hashes, never the raw ids', async () => {
  const f = fake({ admit: ok(admitted({ memberCode: null })) });
  const result = await spec.handle(
    input({ ...visitorBody, allow_email: true }),
    f.adapter,
    visitor,
  );
  assertEquals(result, ok({ reference: '7KQ-4M2' }));
  assertEquals(f.calls.slice(0, 3), ['settings', 'hashes:true', 'admit']);
  assertEquals(f.admits[0], {
    key: IDEM,
    account: null,
    device: 'd'.repeat(64),
    ipHash: 'i'.repeat(64),
    kind: 'problem',
    area: 'messages',
    crash: false,
    allowEmail: false,
    replyEmail: EMAIL,
    screenshots: [],
  });
  assert(f.created[0]?.labels.includes('signed-out'));
  // Which header gave the IP, never the IP: the owner checks it on the hosted project.
  assertEquals(f.logs[0]?.fields, {
    submission_id: SUBMISSION,
    kind: 'problem',
    caller: 'visitor',
    first_try: true,
    ip_source: 'x-forwarded-for',
  });

  const noSalt = fake({ hashes: err('not_configured') });
  assertEquals(
    await spec.handle(input(visitorBody), noSalt.adapter, visitor),
    err('not_configured'),
  );
  assertEquals(noSalt.calls, ['settings', 'hashes:true']);
  assertEquals(noSalt.admits, []);
});

Deno.test('a refused admission is answered with its code and nothing is filed', async () => {
  for (const code of [
    'rate_limited',
    'feedback_off',
    'forbidden',
    'not_found',
    'invalid',
    'busy',
  ]) {
    const f = fake({ admit: err(code) });
    assertEquals(await spec.handle(input(), f.adapter, member), err(code));
    assertEquals(f.calls, ['settings', 'admit']);
    if (code === 'rate_limited') {
      assertEquals(events(f.logs), ['info:feedback_limited']);
      assertEquals(f.logs[0]?.fields, { caller: 'member' });
    }
  }
});

Deno.test('an item already sent returns its reference without calling GitHub', async () => {
  const f = fake({ admit: ok(admitted({ state: 'sent', firstTry: false })) });
  assertEquals(await spec.handle(input(), f.adapter, member), ok({ reference: '7KQ-4M2' }));
  assertEquals(f.calls, ['settings', 'admit']);
  assertEquals(events(f.logs), ['info:feedback_admitted', 'info:feedback_duplicate']);
  assertEquals(f.logs[1]?.fields, {
    submission_id: SUBMISSION,
    found: 'database',
  });
});

Deno.test('a second try finds the issue and records it without creating one', async () => {
  const f = fake({ admit: ok(admitted({ firstTry: false })), find: ok(23) });
  assertEquals(await spec.handle(input(), f.adapter, member), ok({ reference: '7KQ-4M2' }));
  assertEquals(f.calls, [
    'settings',
    'admit',
    'find:7KQ-4M2:2026-12-23T15:04:05.123456+00:00',
    `record:${SUBMISSION}:23`,
  ]);
  assertEquals(events(f.logs), ['info:feedback_admitted', 'info:feedback_duplicate']);
  assertEquals(f.logs[1]?.fields, {
    submission_id: SUBMISSION,
    found: 'github',
    issue_number: 23,
  });

  const none = fake({
    admit: ok(admitted({ firstTry: false })),
    find: ok(null),
  });
  assertEquals((await spec.handle(input(), none.adapter, member)).ok, true);
  assertEquals(none.calls.slice(2, 4), ['find:7KQ-4M2:2026-12-23T15:04:05.123456+00:00', 'create']);

  // A failed look never creates: a second issue is worse than a retry.
  const down = fake({
    admit: ok(admitted({ firstTry: false })),
    find: err('provider_unavailable', { status: 502, step: 'find' }),
  });
  assertEquals(await spec.handle(input(), down.adapter, member), err('provider_unavailable'));
  assert(!down.calls.includes('create'));
});

Deno.test('GitHub failures map to their codes and are logged by code and status', async () => {
  const cases: Array<[Result<number>, string, LogLevel]> = [
    [err('provider_unavailable', { status: 503, step: 'create' }), 'provider_unavailable', 'warn'],
    [err('provider_config', { status: 401, step: 'token' }), 'provider_config', 'error'],
    [err('timeout', { step: 'create' }), 'timeout', 'warn'],
    [err('network', { step: 'create' }), 'network', 'warn'],
  ];
  for (const [answer, code, level] of cases) {
    const f = fake({ create: answer });
    assertEquals(await spec.handle(input(), f.adapter, member), err(code));
    assert(!f.calls.some((c) => c.startsWith('record')));
    const failed = f.logs.find((l) => l.event === 'feedback_github_failed');
    assertEquals(failed?.level, level);
    assertEquals(failed?.fields, { code, ...(answer.ok ? {} : answer.params) });
  }
});

Deno.test('a record that fails after GitHub succeeded still answers ok', async () => {
  const f = fake({ record: err('network') });
  assertEquals(await spec.handle(input(), f.adapter, member), ok({ reference: '7KQ-4M2' }));
  assertEquals(events(f.logs), [
    'info:feedback_admitted',
    'warn:feedback_not_recorded',
    'info:feedback_sent',
  ]);
  assertEquals(f.logs[1]?.fields, {
    submission_id: SUBMISSION,
    code: 'network',
  });

  const found = fake({
    admit: ok(admitted({ firstTry: false })),
    find: ok(23),
    record: err('timeout'),
  });
  assertEquals(await spec.handle(input(), found.adapter, member), ok({ reference: '7KQ-4M2' }));
});

Deno.test('log lines carry ids and codes, never content', async () => {
  const runs: Array<[FeedbackInput, Caller, Parameters<typeof fake>[0]]> = [
    [input({ allow_email: true, screenshots: [SHOT] }), member, {}],
    [
      input({ kind: 'idea', detail: DETAIL, device: null }),
      member,
      {
        record: err('network'),
      },
    ],
    [
      input(visitorBody),
      visitor,
      {
        admit: ok(admitted({ firstTry: false })),
        find: ok(3),
      },
    ],
    [input(visitorBody), visitor, { admit: err('rate_limited') }],
    [
      input(),
      member,
      {
        create: err('provider_config', { status: 401, step: 'token' }),
      },
    ],
  ];
  for (const [i, caller, opts] of runs) {
    const f = fake(opts);
    await spec.handle(i, f.adapter, caller);
    const text = JSON.stringify(f.logs);
    for (const secret of [TEXT, DETAIL, EMAIL, IDEM, DEVICE_ID, IP, SHOT, ACCOUNT, '7KQ-4M2']) {
      assert(!text.includes(secret), `log holds ${secret}`);
    }
    assert(!text.includes('M-7F3A9'), 'log holds the member code');
  }
});

// The issue -------------------------------------------------------------------------------

const RECEIVED = '2026-12-23T15:04:05.123456+00:00';

Deno.test('a member problem: title, labels and body as pinned', () => {
  const i = input({ crash: true, allow_email: true, screenshots: [SHOT, IDEM] });
  const a = admitted({ createdAt: RECEIVED });
  assertEquals(issueTitle(i, a.reference), 'Feedback 7KQ-4M2 · problem · messages');
  assertEquals(issueLabels(i, member), [
    'feedback',
    'needs-triage',
    'kind:problem',
    'area:messages',
    'platform:android',
    'crash',
    'has-screenshots',
    'email-ok',
  ]);
  assertEquals(
    issueBody(i, a, member),
    [
      '### What the member wrote',
      '```text',
      TEXT,
      '```',
      '### Added by the app',
      '- Reference: 7KQ-4M2',
      "- Type: Something isn't working",
      '- Where: Messages',
      '- App version: `1.0.0` (build `42`), `prod`',
      '- Phone: `Pixel 8`, `Android 15`',
      '- App language: en',
      '- Member code: M-7F3A9',
      '- Email follow-up: allowed',
      '- Screenshots: 2 (private storage; see the runbook)',
      '- Crash exception: yes',
      '- Received: 2026-12-23T15:04:05Z',
      '',
    ].join('\n'),
  );
});

Deno.test('an idea carries only the app version', () => {
  const i = input({
    kind: 'idea',
    detail: DETAIL,
    area: null,
    signed_in: true,
  });
  const a = admitted({ memberCode: null });
  assertEquals(issueTitle(i, a.reference), 'Feedback 7KQ-4M2 · idea');
  assertEquals(issueLabels(i, member), ['feedback', 'needs-triage', 'kind:idea']);
  assertEquals(
    issueBody(i, a, member),
    [
      '### What the member wrote',
      '```text',
      TEXT,
      '```',
      '### What it would help them do',
      '```text',
      DETAIL,
      '```',
      '### Added by the app',
      '- Reference: 7KQ-4M2',
      '- Type: An idea',
      '- Where: not chosen',
      '- App version: `1.0.0` (build `42`), `prod`',
      '- Email follow-up: not allowed',
      '- Received: 2026-12-23T15:04:05Z',
      '',
    ].join('\n'),
  );
  // Sent anyway: the phone stays out of an idea.
  const sent = parse(body({ kind: 'idea', device: { model: 'Pixel 8', os: 'Android 15' } }));
  assert(sent.ok && !issueBody(sent.value, a, member).includes('Pixel'));
});

Deno.test('a visitor problem: signed out, address given, never the address', () => {
  const i = input({
    ...visitorBody,
    area: 'sign_in',
    app: { ...(body().app as object), platform: 'ios' },
  });
  const a = admitted({ memberCode: null });
  assertEquals(issueTitle(i, a.reference), 'Feedback 7KQ-4M2 · problem · sign_in');
  assertEquals(issueLabels(i, visitor), [
    'feedback',
    'needs-triage',
    'kind:problem',
    'area:sign_in',
    'platform:ios',
    'signed-out',
    'email-ok',
  ]);
  const text = issueBody(i, a, visitor);
  assert(text.includes('- Where: Signing in\n'));
  assert(text.includes('- Member code: signed out\n'));
  assert(text.includes('- Email follow-up: address given\n'));
  assert(!text.includes('Screenshots'));

  const quiet = input({ ...visitorBody, reply_email: null, allow_email: true });
  assert(issueBody(quiet, a, visitor).includes('- Email follow-up: not allowed\n'));
  assert(!issueLabels(quiet, visitor).includes('email-ok'));
});

Deno.test('a member problem with no code says not attached; no phone says not given', () => {
  const i = input({ device: null });
  const text = issueBody(i, admitted({ memberCode: null }), member);
  assert(text.includes('- Member code: not attached\n'));
  assert(text.includes('- Phone: not given\n'));
});

Deno.test('no body holds an email address, a UUID, a path, an IP or the key', () => {
  const cases: Array<[FeedbackInput, Caller]> = [
    [input({ allow_email: true, screenshots: [SHOT] }), member],
    [input({ kind: 'idea', detail: DETAIL }), member],
    [input(visitorBody), visitor],
    [input({ ...visitorBody, kind: 'idea', detail: DETAIL }), visitor],
  ];
  for (const [i, caller] of cases) {
    const text = `${issueTitle(i, '7KQ-4M2')}\n${issueBody(
      i,
      admitted(),
      caller,
    )}\n${issueLabels(i, caller).join(',')}`;
    assert(!UUID.test(text), 'a UUID');
    assert(!text.includes('@'), 'an email address');
    for (const s of [EMAIL, IDEM, DEVICE_ID, ACCOUNT, SHOT, SUBMISSION, IP, 'feedback/']) {
      assert(!text.includes(s), s);
    }
  }
});

Deno.test('app and phone strings cannot mention, link or load anything', () => {
  const i = input({
    app: {
      version: '1.0 @team',
      build: '![x](h)',
      variant: '<img>',
      platform: 'web',
      ui_language: 'en',
    },
    device: { model: '[a](https://e.test)', os: '`os` @x' },
  });
  const text = issueBody(i, admitted(), member);
  const added = text.slice(text.indexOf('### Added by the app'));
  for (const s of ['@', '[', ']', '(h)', '<', '>', '!', ':/', '``']) {
    assert(!added.includes(s), s);
  }
  assert(added.includes('- App version: `1.0 _team` (build `__x__h_`), `_img_`\n'));
  assert(added.includes('- Phone: `_a__https___e.test_`, `_os_ _x`\n'));
});

Deno.test('app and phone strings sit in code spans, so nothing in them autolinks', () => {
  // www. links, GH-1 / #1 references and commit SHAs autolink in plain issue text.
  const sha = 'a3f9c2e1b7d4';
  const i = input({
    app: {
      version: 'www.evil.test',
      build: 'GH-1',
      variant: sha,
      platform: 'android',
      ui_language: 'en',
    },
    device: { model: 'owner/repo#12', os: 'www.x.y' },
  });
  const added = issueBody(i, admitted(), member);
  assert(added.includes(`- App version: \`www.evil.test\` (build \`GH-1\`), \`${sha}\`\n`));
  assert(added.includes('- Phone: `owner_repo_12`, `www.x.y`\n'));
  // Outside the spans none of these appears.
  const bare = added.replace(/`[^`]*`/g, '');
  for (const s of ['www.', 'GH-1', sha]) assert(!bare.includes(s), s);
});

Deno.test('the fence is longer than any run of backticks in the text', () => {
  const tricky = 'Look:\n```\n@everyone ![x](https://e.test/x.png)\n````\nend `code` ``';
  const text = issueBody(input({ text: tricky }), admitted(), member);
  assert(text.startsWith(`### What the member wrote\n\`\`\`\`\`text\n${tricky}\n\`\`\`\`\`\n`));

  const plain = issueBody(input({ text: 'no ticks' }), admitted(), member);
  assert(plain.startsWith('### What the member wrote\n```text\nno ticks\n```\n'));

  const detail = 'a ``` b';
  const idea = issueBody(input({ kind: 'idea', detail }), admitted(), member);
  assert(idea.includes(`### What it would help them do\n\`\`\`\`text\n${detail}\n\`\`\`\`\n`));
});

Deno.test('matchesReference: the title start, or the reference line the app added', () => {
  const m = matchesReference('7KQ-4M2');
  const made = issueBody(input(), admitted(), member);
  assert(m({ title: issueTitle(input(), '7KQ-4M2'), body: made }));
  // Renamed by a triager: the body's reference line still matches.
  assert(m({ title: 'Blank chat screen', body: made }));
  assert(
    !m({
      title: 'Blank chat screen',
      body: issueBody(input(), admitted({ reference: '7KQ-4M3' }), member),
    }),
  );
  assert(!m({ title: 'Feedback 7KQ-4M3 · idea', body: '' }));
  // A member who types another item's reference line into their text does not match it.
  const typed = issueBody(
    input({ text: '- Reference: 7KQ-4M2' }),
    admitted({ reference: '7KQ-4M3' }),
    member,
  );
  assert(!m({ title: 'Feedback 7KQ-4M3 · problem', body: typed }));
});

Deno.test('titleStart matches the built titles and no other reference', () => {
  const start = titleStart('7KQ-4M2');
  assert(issueTitle(input(), '7KQ-4M2').startsWith(start));
  assert(issueTitle(input({ kind: 'idea', area: null }), '7KQ-4M2').startsWith(start));
  assert(!issueTitle(input(), '7KQ-4M3').startsWith(start));
  assert(!'Feedback 7KQ-4M2X · idea'.startsWith(start));
});
