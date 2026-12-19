import { assertEquals } from '@std/assert';
import type { AppleConfig } from '../_shared/apple.ts';
import type { Caller } from '../_shared/caller.ts';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeAdapter } from './adapter.ts';
import { type AppleTokenAdapter, MAX_CODE_LENGTH, parse, spec } from './handler.ts';

const member: Caller = { kind: 'member', accountId: 'acct-1' };
// Built at run time so nothing token-like is stored in the repo.
const CODE = ['c', 'apple', 'code', '0'].join('.');
const REFRESH = ['r', 'apple', 'refresh', '0'].join('.');

function fake(opts: { configured?: boolean; exchange?: Result<string>; store?: Result<null> }) {
  const calls: string[] = [];
  const adapter: AppleTokenAdapter = {
    configured: opts.configured ?? true,
    exchange: (code) => {
      calls.push(`exchange:${code}`);
      return Promise.resolve(opts.exchange ?? ok(REFRESH));
    },
    store: (account, token) => {
      calls.push(`store:${account}:${token}`);
      return Promise.resolve(opts.store ?? ok(null));
    },
  };
  return { adapter, calls };
}

Deno.test('the spec: members only, a body with one plausible code', () => {
  assertEquals(spec.name, 'apple-token');
  assertEquals(spec.callers, ['member']);
  assertEquals(parse({ code: CODE }), ok({ code: CODE }));
  for (const bad of [
    null,
    'x',
    [],
    {},
    { code: 1 },
    { code: '' },
    { code: 'has space' },
    { code: 'x'.repeat(MAX_CODE_LENGTH + 1) },
  ]) {
    assertEquals(parse(bad), err('invalid'));
  }
});

Deno.test('a code is exchanged and the token stored for the calling member', async () => {
  const f = fake({});
  assertEquals(await spec.handle({ code: CODE }, f.adapter, member), ok({ outcome: 'stored' }));
  assertEquals(f.calls, [`exchange:${CODE}`, `store:acct-1:${REFRESH}`]);
});

Deno.test('without the Apple secrets nothing is sent and the outcome is skipped', async () => {
  const f = fake({ configured: false });
  assertEquals(await spec.handle({ code: CODE }, f.adapter, member), ok({ outcome: 'skipped' }));
  assertEquals(f.calls, []);
});

Deno.test('a failed exchange stores nothing; a failed store is reported', async () => {
  const refused = fake({ exchange: err('provider_refused', { status: 400 }) });
  assertEquals(await spec.handle({ code: CODE }, refused.adapter, member), err('provider_refused'));
  assertEquals(refused.calls, [`exchange:${CODE}`]);

  const notStored = fake({ store: err('not_found') });
  assertEquals(await spec.handle({ code: CODE }, notStored.adapter, member), err('not_found'));
});

Deno.test('only a member caller is served', async () => {
  const f = fake({});
  assertEquals(await spec.handle({ code: CODE }, f.adapter, { kind: 'service' }), err('forbidden'));
  assertEquals(f.calls, []);
});

// Adapter ---------------------------------------------------------------------------------

async function testConfig(): Promise<AppleConfig> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])) as CryptoKeyPair;
  let b64 = '';
  for (const b of new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))) {
    b64 += String.fromCharCode(b);
  }
  return { teamId: 'T', keyId: 'K', privateKey: btoa(b64), clientId: 'org.creolecommunity.app' };
}

function harness(status: number, body: unknown) {
  const lines: string[] = [];
  const rpcs: Array<[string, Record<string, unknown> | undefined]> = [];
  const sent: string[] = [];
  const fetchFn = ((url: string | URL | Request, init?: RequestInit) => {
    sent.push(`${String(url)} ${String(init?.body)}`);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as typeof fetch;
  const call: RpcCall = (fn, args) => {
    rpcs.push([fn, args]);
    return Promise.resolve({ data: null, error: null });
  };
  const log = makeLogger('apple-token', (l) => lines.push(l));
  return { lines, rpcs, sent, fetchFn, call, log };
}

Deno.test('the adapter exchanges at Apple and stores through the one RPC', async () => {
  const h = harness(200, { access_token: 'a', refresh_token: REFRESH, id_token: 'i' });
  const a = makeAdapter(await testConfig(), h.fetchFn, h.call, h.log, () => 1_800_000_000_000);
  assertEquals(a.configured, true);
  assertEquals(await a.exchange(CODE), ok(REFRESH));
  assertEquals(h.sent[0]?.startsWith('https://appleid.apple.com/auth/token '), true);
  assertEquals(await a.store('acct-1', REFRESH), ok(null));
  assertEquals(h.rpcs, [['store_apple_token', { account: 'acct-1', refresh_token: REFRESH }]]);
  assertEquals(h.lines, []);
});

Deno.test(
  'the adapter logs a failed exchange or store by code, never the code or token',
  async () => {
    const h = harness(400, { error: 'invalid_grant' });
    const a = makeAdapter(await testConfig(), h.fetchFn, h.call, h.log);
    assertEquals(
      await a.exchange(CODE),
      err('provider_refused', { status: 400, apple_error: 'invalid_grant' }),
    );
    const line = JSON.parse(h.lines[0] ?? '{}');
    assertEquals(
      [line.level, line.event, line.code, line.status, line.apple_error],
      ['warn', 'apple_exchange_failed', 'provider_refused', 400, 'invalid_grant'],
    );

    const bad = harness(400, { error: 'invalid_client' });
    await makeAdapter(await testConfig(), bad.fetchFn, bad.call, bad.log).exchange(CODE);
    assertEquals(JSON.parse(bad.lines[0] ?? '{}').level, 'error');

    const down: RpcCall = () => Promise.resolve({ data: null, error: { message: 'kv:not_found' } });
    const s = harness(200, {});
    const failing = makeAdapter(await testConfig(), s.fetchFn, down, s.log);
    assertEquals(await failing.store('acct-1', REFRESH), err('not_found'));
    const stored = JSON.parse(s.lines[0] ?? '{}');
    assertEquals(
      [stored.event, stored.account_id, stored.code],
      ['apple_token_not_stored', 'acct-1', 'not_found'],
    );

    for (const l of [...h.lines, ...bad.lines, ...s.lines]) {
      assertEquals(l.includes(CODE) || l.includes(REFRESH), false);
    }
  },
);

Deno.test('without a config the adapter sends nothing', async () => {
  const h = harness(200, { refresh_token: REFRESH });
  const a = makeAdapter(null, h.fetchFn, h.call, h.log);
  assertEquals(a.configured, false);
  assertEquals(await a.exchange(CODE), err('provider_config'));
  assertEquals(h.sent, []);
});
