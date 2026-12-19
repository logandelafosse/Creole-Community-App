import { assertEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import {
  type AppleTokens,
  appleTokens,
  type GetUser,
  type ListFiles,
  makeAdapter,
  makeAppleRevoker,
  MAX_DEPTH,
  type RemoveFiles,
} from './adapter.ts';
import {
  type AppleOutcome,
  type Bucket,
  type DeleteAdapter,
  handle,
  parse,
  type PurgeFailure,
  type PurgeStats,
  RUN_BUDGET_MS,
  spec,
} from './handler.ts';

interface Fake extends DeleteAdapter {
  steps: string[];
  reported: PurgeFailure[];
  finished: Array<[string, PurgeStats, string | undefined]>;
  clock: number;
}

function fake(opts: {
  due?: Result<string[]>;
  apple?: (account: string) => Result<AppleOutcome>;
  storage?: (bucket: Bucket, account: string) => Result<number>;
  purge?: (account: string) => Result<null>;
  /** Milliseconds each purge takes on the fake clock. */
  purgeTakes?: number;
  finish?: Result<null>;
}): Fake {
  const f: Fake = {
    steps: [],
    reported: [],
    finished: [],
    clock: 0,
    now: () => f.clock,
    startRun: () => Promise.resolve(ok(7)),
    due: () => Promise.resolve(opts.due ?? ok([])),
    revokeApple: (account) => {
      f.steps.push(`apple:${account}`);
      return Promise.resolve(opts.apple ? opts.apple(account) : ok('none'));
    },
    removeFolder: (bucket, account) => {
      f.steps.push(`${bucket}:${account}`);
      return Promise.resolve(opts.storage ? opts.storage(bucket, account) : ok(2));
    },
    purge: (account) => {
      f.steps.push(`purge:${account}`);
      f.clock += opts.purgeTakes ?? 0;
      return Promise.resolve(opts.purge ? opts.purge(account) : ok(null));
    },
    failed: (failure) => {
      f.reported.push(failure);
    },
    finishRun: (_runId, status, stats, error) => {
      f.finished.push([status, { ...stats }, error]);
      return Promise.resolve(opts.finish ?? ok(null));
    },
  };
  return f;
}

const stats = (s: Partial<PurgeStats>): PurgeStats => ({
  due: 0,
  purged: 0,
  failed: 0,
  left: 0,
  files: 0,
  apple_revoked: 0,
  apple_failed: 0,
  apple_skipped: 0,
  ...s,
});

Deno.test('the spec runs from cron or the server only', () => {
  assertEquals(spec.name, 'delete-account');
  assertEquals(spec.callers, ['cron', 'service']);
  assertEquals(parse(null), ok({}));
  assertEquals(parse({}), ok({}));
  assertEquals(parse('x'), err('invalid'));
});

Deno.test('each due account: Apple, then both Storage folders, then the SQL purge', async () => {
  const f = fake({ due: ok(['a1', 'a2']), apple: (a) => ok(a === 'a1' ? 'skipped' : 'none') });
  const done = await handle({}, f);
  assertEquals(done, ok(stats({ due: 2, purged: 2, files: 8, apple_skipped: 1 })));
  assertEquals(
    f.steps.join(' '),
    'apple:a1 media:a1 claims:a1 purge:a1 apple:a2 media:a2 claims:a2 purge:a2',
  );
  assertEquals(f.finished, [
    ['ok', stats({ due: 2, purged: 2, files: 8, apple_skipped: 1 }), undefined],
  ]);
});

Deno.test('nothing due is a quiet run', async () => {
  const f = fake({});
  assertEquals(await handle({}, f), ok(stats({})));
  assertEquals(f.steps, []);
  assertEquals(f.finished[0]?.[0], 'ok');
});

Deno.test('a failed Apple revocation stops that account before anything is deleted', async () => {
  const f = fake({
    due: ok(['a1', 'a2']),
    apple: (a) => (a === 'a1' ? err('provider_unavailable') : ok('revoked')),
  });
  const done = await handle({}, f);
  assertEquals(done, ok(stats({ due: 2, purged: 1, failed: 1, files: 4, apple_revoked: 1 })));
  assertEquals(f.steps.join(' '), 'apple:a1 apple:a2 media:a2 claims:a2 purge:a2');
  assertEquals(f.reported, [{ account_id: 'a1', step: 'apple', code: 'provider_unavailable' }]);
  assertEquals(f.finished[0]?.[0], 'failed');
  assertEquals(f.finished[0]?.[2], '1 account(s) failed');
});

Deno.test('a failed Storage delete stops that account before the SQL purge', async () => {
  const f = fake({
    due: ok(['a1', 'a2']),
    storage: (bucket, a) => (a === 'a1' && bucket === 'claims' ? err('storage') : ok(1)),
  });
  const done = await handle({}, f);
  assertEquals(f.reported, [{ account_id: 'a1', step: 'storage', code: 'storage' }]);
  assertEquals(done.ok && done.value.purged, 1);
  assertEquals(f.steps.includes('purge:a1'), false);
  assertEquals(f.steps.includes('purge:a2'), true);
});

Deno.test('the next run retries an account whose Storage failed, and completes it', async () => {
  let storageUp = false;
  const f = fake({
    due: ok(['a1']),
    storage: (b) => (storageUp || b === 'media' ? ok(1) : err('storage')),
  });
  assertEquals(await handle({}, f), ok(stats({ due: 1, failed: 1 })));
  storageUp = true;
  f.steps = [];
  assertEquals(await handle({}, f), ok(stats({ due: 1, purged: 1, files: 2 })));
  assertEquals(f.steps.join(' '), 'apple:a1 media:a1 claims:a1 purge:a1');
  assertEquals(f.finished.map(([status]) => status).join(), 'failed,ok');
});

Deno.test('a run that cannot be recorded still returns its counts', async () => {
  const f = fake({ due: ok(['a1']), finish: err('timeout') });
  assertEquals(await handle({}, f), ok(stats({ due: 1, purged: 1, files: 4 })));
  assertEquals(f.finished.length, 1);
});

Deno.test('a failed SQL purge is reported and the next account still runs', async () => {
  const f = fake({
    due: ok(['a1', 'a2', 'a3']),
    purge: (a) => (a === 'a2' ? err('last_admin') : ok(null)),
  });
  const done = await handle({}, f);
  assertEquals(f.reported, [{ account_id: 'a2', step: 'purge', code: 'last_admin' }]);
  assertEquals(done.ok && [done.value.purged, done.value.failed], [2, 1]);
  assertEquals(f.steps.filter((s) => s.startsWith('purge:')).join(), 'purge:a1,purge:a2,purge:a3');
});

Deno.test('a step that throws fails only its account', async () => {
  const f = fake({ due: ok(['a1', 'a2']) });
  const removeFolder = f.removeFolder;
  f.removeFolder = (bucket, account) =>
    account === 'a1' ? Promise.reject(new Error('boom')) : removeFolder(bucket, account);
  const done = await handle({}, f);
  assertEquals(f.reported, [{ account_id: 'a1', step: 'storage', code: 'unknown' }]);
  assertEquals(done.ok && done.value.purged, 1);
});

Deno.test('a failed due list ends the run as failed', async () => {
  const f = fake({ due: err('timeout') });
  assertEquals(await handle({}, f), err('timeout'));
  assertEquals(f.finished, [['failed', stats({}), 'due:timeout']]);
});

Deno.test('no account starts once the time budget is spent; the rest wait', async () => {
  const f = fake({ due: ok(['a1', 'a2', 'a3']), purgeTakes: RUN_BUDGET_MS });
  const done = await handle({}, f);
  assertEquals(done.ok && [done.value.purged, done.value.left], [1, 2]);
  assertEquals(f.steps.join(' '), 'apple:a1 media:a1 claims:a1 purge:a1');
  assertEquals(f.finished[0]?.[0], 'ok');
});

// Adapter ---------------------------------------------------------------------------------

Deno.test('the adapter calls due_purges, purge_account and the job RPCs', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const replies: Record<string, { data: unknown; error: { message: string } | null }> = {
    job_start: { data: 7, error: null },
    due_purges: { data: [{ account_id: 'a1' }, { account_id: 'a2' }], error: null },
    purge_account: { data: null, error: { message: 'kv:not_due' } },
    job_finish: { data: null, error: null },
  };
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve(replies[fn] ?? { data: null, error: null });
  };
  const lines: string[] = [];
  const log = makeLogger('delete-account', (l) => lines.push(l));
  const noFiles: ListFiles = () => Promise.resolve({ data: [], error: null });
  const remove: RemoveFiles = () => Promise.resolve({ error: null });
  const a = makeAdapter(call, noFiles, remove, () => Promise.resolve(ok('none')), log);

  assertEquals(await a.startRun(), ok(7));
  assertEquals(await a.due(), ok(['a1', 'a2']));
  assertEquals(await a.purge('a1'), err('not_due'));
  assertEquals(await a.finishRun(7, 'ok', stats({})), ok(null));
  replies.job_finish = { data: null, error: { message: 'timeout' } };
  assertEquals((await a.finishRun(7, 'ok', stats({}))).ok, false);
  assertEquals(
    calls.map(([fn]) => fn),
    ['job_start', 'due_purges', 'purge_account', 'job_finish', 'job_finish'],
  );
  assertEquals(calls[0]?.[1], { job: 'delete-account' });
  assertEquals(calls[2]?.[1], { account: 'a1' });

  assertEquals(JSON.parse(lines[0] ?? '{}').event, 'run_not_recorded');
  a.failed({ account_id: 'a1', step: 'purge', code: 'not_due' });
  const line = JSON.parse(lines[1] ?? '{}');
  assertEquals(
    [line.level, line.event, line.account_id, line.step, line.code],
    ['warn', 'account_failed', 'a1', 'purge', 'not_due'],
  );
});

Deno.test('the adapter removes every file under the account folder, page by page', async () => {
  // a1/m1 holds 1001 files (two pages), a1/m2 one file five folders down, and
  // a1 one loose file. a2 nests folders past MAX_DEPTH.
  const dir = (name: string) => [{ name, id: null }];
  const tree: Record<string, Array<{ name: string; id: string | null }>> = {
    a1: [...dir('m1'), ...dir('m2'), { name: 'loose.jpg', id: 'f' }],
    'a1/m1': Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}.jpg`, id: `i${i}` })),
    'a1/m2': dir('b'),
    'a1/m2/b': dir('c'),
    'a1/m2/b/c': dir('d'),
    'a1/m2/b/c/d': [{ name: 'deep.jpg', id: 'x' }],
  };
  for (let i = 0, p = 'a2'; i <= MAX_DEPTH; i += 1, p += '/n') tree[p] = dir('n');
  const listed: Array<[string, string, number]> = [];
  const list: ListFiles = (bucket, prefix, offset) => {
    listed.push([bucket, prefix, offset]);
    return Promise.resolve({
      data: (tree[prefix] ?? []).slice(offset, offset + 1000),
      error: null,
    });
  };
  const removed: string[][] = [];
  const remove: RemoveFiles = (_bucket, files) => {
    removed.push(files);
    return Promise.resolve({ error: null });
  };
  const call: RpcCall = () => Promise.resolve({ data: null, error: null });
  const noLog = makeLogger('t', () => {});
  const a = makeAdapter(call, list, remove, () => Promise.resolve(ok('none')), noLog);

  assertEquals(await a.removeFolder('media', 'a1'), ok(1003));
  assertEquals(removed.map((r) => r.length).join(), '1000,3');
  const gone = removed.flat();
  for (const f of ['a1/m1/f1000.jpg', 'a1/loose.jpg', 'a1/m2/b/c/d/deep.jpg']) {
    assertEquals(gone.includes(f), true);
  }
  assertEquals(
    listed
      .filter(([, p]) => p === 'a1/m1')
      .map(([, , o]) => o)
      .join(),
    '0,1000',
  );

  // An empty folder deletes nothing; a second run is harmless.
  assertEquals(await a.removeFolder('claims', 'a9'), ok(0));
  // Too deep: the account fails (reported, retried) and nothing is removed.
  removed.length = 0;
  assertEquals(await a.removeFolder('media', 'a2'), err('storage'));
  assertEquals(removed, []);
});

Deno.test('the adapter turns a Storage failure into a step failure', async () => {
  const call: RpcCall = () => Promise.resolve({ data: null, error: null });
  const log = makeLogger('t', () => {});
  const listFails: ListFiles = () => Promise.resolve({ data: null, error: { message: 'down' } });
  const removeOk: RemoveFiles = () => Promise.resolve({ error: null });
  const one: ListFiles = (_b, prefix) =>
    Promise.resolve({ data: prefix === 'a1' ? [{ name: 'x.jpg', id: '1' }] : [], error: null });
  const removeFails: RemoveFiles = () => Promise.resolve({ error: { message: 'denied' } });
  const throws: RemoveFiles = () => Promise.reject(new TypeError('fetch failed'));
  const apple = () => Promise.resolve(ok<AppleOutcome>('none'));
  const rm = (l: ListFiles, r: RemoveFiles) =>
    makeAdapter(call, l, r, apple, log).removeFolder('media', 'a1');

  assertEquals(await rm(listFails, removeOk), err('storage'));
  assertEquals(await rm(one, removeFails), err('storage'));
  assertEquals(await rm(one, throws), err('network'));
});

const noTokens: AppleTokens = {
  read: () => Promise.resolve(ok({ token: null, giveUp: false })),
  revoke: () => Promise.resolve(ok(null)),
};

Deno.test('Apple: no Apple sign-in is none; one with no stored token is skipped', async () => {
  const lines: string[] = [];
  const log = makeLogger('delete-account', (l) => lines.push(l));
  const users: Record<string, string[]> = { g: ['google'], ap: ['email', 'apple'] };
  const getUser: GetUser = (id) =>
    id === 'gone'
      ? Promise.resolve({ data: { user: null }, error: { status: 404, message: 'User not found' } })
      : id === 'down'
        ? Promise.resolve({ data: { user: null }, error: { status: 503, message: 'unavailable' } })
        : Promise.resolve({
            data: { user: { identities: (users[id] ?? []).map((provider) => ({ provider })) } },
            error: null,
          });
  const revoke = makeAppleRevoker(getUser, log, noTokens);

  assertEquals(await revoke('g'), ok('none'));
  assertEquals(await revoke('gone'), ok('none'));
  assertEquals(await revoke('ap'), ok('skipped'));
  assertEquals(await revoke('down'), err('provider_unavailable'));
  const thrower = makeAppleRevoker(
    () => Promise.reject(new TypeError('fetch failed')),
    log,
    noTokens,
  );
  assertEquals(await thrower('g'), err('network'));

  const skipped = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'apple_revoke_skipped');
  assertEquals([skipped?.account_id, skipped?.reason], ['ap', 'no_stored_token']);
});

Deno.test('Apple: a failed revocation is counted and the account is still purged', async () => {
  const f = fake({ due: ok(['a1', 'a2']), apple: (a) => ok(a === 'a1' ? 'failed' : 'revoked') });
  const done = await handle({}, f);
  assertEquals(done, ok(stats({ due: 2, purged: 2, files: 8, apple_failed: 1, apple_revoked: 1 })));
  assertEquals(f.steps.includes('purge:a1'), true);
  assertEquals(f.finished[0]?.[0], 'ok');
});

// Built at run time so nothing token-like is stored in the repo.
const TOKEN = ['r', 'stored', 'apple', '0'].join('.');

function revokerHarness(opts: {
  stored?: Result<string | null>;
  /** The retries are over (identity.apple_revoke_retry_days past purge_at). */
  giveUp?: boolean;
  revoke?: Result<null> | 'unset';
  identities?: string[];
}) {
  const lines: string[] = [];
  const calls: string[] = [];
  const log = makeLogger('delete-account', (l) => lines.push(l));
  const getUser: GetUser = (id) => {
    calls.push(`getUser:${id}`);
    return Promise.resolve({
      data: { user: { identities: (opts.identities ?? []).map((provider) => ({ provider })) } },
      error: null,
    });
  };
  const answer = opts.revoke ?? ok(null);
  const tokens: AppleTokens = {
    read: (account) => {
      calls.push(`read:${account}`);
      const stored = opts.stored ?? ok(TOKEN);
      return Promise.resolve(
        stored.ok ? ok({ token: stored.value, giveUp: opts.giveUp ?? false }) : stored,
      );
    },
    revoke:
      answer === 'unset'
        ? null
        : (token) => {
            calls.push(`revoke:${token === TOKEN ? 'stored' : 'other'}`);
            return Promise.resolve(answer);
          },
  };
  const events = () => lines.map((l) => JSON.parse(l));
  return { revoke: makeAppleRevoker(getUser, log, tokens), calls, lines, events };
}

Deno.test('Apple: a stored token is revoked before the purge', async () => {
  const h = revokerHarness({ identities: ['apple'] });
  assertEquals(await h.revoke('ap'), ok('revoked'));
  assertEquals(h.calls, ['read:ap', 'revoke:stored']);
  assertEquals(h.lines, []);
});

// Each way a stored token can fail to be revoked: retried until the cap, then purged.
const FAILURES: Array<[string, Result<null> | 'unset', string]> = [
  ['a wrong key', err('provider_config', { reason: 'bad_key' }), 'provider_config'],
  ['an invalid_client answer', err('provider_config', { status: 401 }), 'provider_config'],
  ['an outage', err('provider_unavailable', { status: 503 }), 'provider_unavailable'],
  ...['invalid_grant', 'invalid_request', 'unsupported_grant_type'].map(
    (e): [string, Result<null>, string] => [
      `a 400 ${e}`,
      err('provider_refused', { status: 400, apple_error: e }),
      'provider_refused',
    ],
  ),
  ['the Apple secrets unset', 'unset', 'provider_config'],
];

Deno.test('Apple: before the retry cap, any failed revocation fails the account', async () => {
  for (const [what, revoke, code] of FAILURES) {
    const h = revokerHarness({ revoke, giveUp: false });
    assertEquals(await h.revoke('ap'), err(code), what);
    const e = h.events()[0];
    assertEquals(
      [e?.level, e?.event, e?.account_id, e?.code],
      ['warn', 'apple_revoke_retry', 'ap', code],
      what,
    );
    for (const l of h.lines) assertEquals(l.includes(TOKEN), false, what);
  }
});

Deno.test('Apple: after the retry cap the purge goes on, logged at error level', async () => {
  for (const [what, revoke, code] of FAILURES) {
    const h = revokerHarness({ revoke, giveUp: true });
    assertEquals(await h.revoke('ap'), ok('failed'), what);
    const e = h.events()[0];
    assertEquals(
      [e?.level, e?.event, e?.account_id, e?.code],
      ['error', 'apple_revoke_failed', 'ap', code],
      what,
    );
    for (const l of h.lines) assertEquals(l.includes(TOKEN), false, what);
  }
  const unset = revokerHarness({ revoke: 'unset', giveUp: true });
  await unset.revoke('ap');
  assertEquals(unset.calls, ['read:ap']);
  assertEquals(unset.events()[0]?.reason, 'not_configured');
});

Deno.test('Apple: past the cap a revocation that works is still revoked', async () => {
  const h = revokerHarness({ giveUp: true });
  assertEquals(await h.revoke('ap'), ok('revoked'));
  assertEquals(h.lines, []);
});

Deno.test('Apple: an account retried before the cap is purged once it passes', async () => {
  let giveUp = false;
  const log = makeLogger('delete-account', () => {});
  const tokens: AppleTokens = {
    read: () => Promise.resolve(ok({ token: TOKEN, giveUp })),
    revoke: () => Promise.resolve(err('provider_config', { status: 401 })),
  };
  const revokeApple = makeAppleRevoker(() => Promise.reject(new Error('unused')), log, tokens);
  const f = fake({ due: ok(['a1']) });
  f.revokeApple = (account) => {
    f.steps.push(`apple:${account}`);
    return revokeApple(account);
  };
  assertEquals(await handle({}, f), ok(stats({ due: 1, failed: 1 })));
  assertEquals(f.reported, [{ account_id: 'a1', step: 'apple', code: 'provider_config' }]);
  assertEquals(f.steps.includes('purge:a1'), false);
  giveUp = true;
  assertEquals(await handle({}, f), ok(stats({ due: 1, purged: 1, files: 4, apple_failed: 1 })));
  assertEquals(f.steps.includes('purge:a1'), true);
  assertEquals(f.finished.map(([status]) => status).join(), 'failed,ok');
});

Deno.test(
  'Apple: no stored token falls back to the sign-in check; a failed read fails',
  async () => {
    const none = revokerHarness({ stored: ok(null), identities: ['google'] });
    assertEquals(await none.revoke('g'), ok('none'));
    assertEquals(none.calls, ['read:g', 'getUser:g']);

    const unread = revokerHarness({ stored: err('timeout') });
    assertEquals(await unread.revoke('ap'), err('timeout'));
    assertEquals(unread.calls, ['read:ap']);
  },
);

Deno.test('Apple tokens: read through the RPC, revoked at Apple with a client secret', async () => {
  const rpcs: Array<[string, Record<string, unknown> | undefined]> = [];
  let row: unknown = [{ refresh_token: TOKEN, give_up: false }];
  const call: RpcCall = (fn, args) => {
    rpcs.push([fn, args]);
    return Promise.resolve({ data: row, error: null });
  };
  const sent: Array<[string, URLSearchParams]> = [];
  const fetchFn = ((url: string | URL | Request, init?: RequestInit) => {
    sent.push([String(url), new URLSearchParams(String(init?.body))]);
    return Promise.resolve(new Response('', { status: 200 }));
  }) as typeof fetch;
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])) as CryptoKeyPair;
  let b64 = '';
  for (const b of new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))) {
    b64 += String.fromCharCode(b);
  }
  const config = {
    teamId: 'T',
    keyId: 'K',
    privateKey: btoa(b64),
    clientId: 'org.creolecommunity.app',
  };

  const t = appleTokens(call, config, fetchFn);
  assertEquals(await t.read('ap'), ok({ token: TOKEN, giveUp: false }));
  assertEquals(rpcs, [['apple_refresh_token', { account: 'ap' }]]);
  row = [{ refresh_token: null, give_up: true }];
  assertEquals(await t.read('ap'), ok({ token: null, giveUp: true }));
  row = [];
  assertEquals(await t.read('ap'), ok({ token: null, giveUp: false }));
  row = [{ refresh_token: TOKEN, give_up: false }];
  assertEquals(await t.revoke?.(TOKEN), ok(null));
  assertEquals(sent[0]?.[0], 'https://appleid.apple.com/auth/revoke');
  assertEquals(sent[0]?.[1].get('token'), TOKEN);
  assertEquals(sent[0]?.[1].get('token_type_hint'), 'refresh_token');

  assertEquals(appleTokens(call, null, fetchFn).revoke, null);
});
