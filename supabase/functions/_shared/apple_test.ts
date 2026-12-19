import { assertEquals } from '@std/assert';
import {
  APPLE_AUDIENCE,
  appleConfig,
  type AppleConfig,
  clientSecret,
  exchangeCode,
  REVOKE_URL,
  revokeToken,
  SECRET_TTL_SECONDS,
  TOKEN_URL,
} from './apple.ts';
import { err, ok } from './result.ts';

// A P-256 key made for each run; nothing key-like is stored in the repo.
async function testKey(literalNewlines = false) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  let b64 = '';
  for (const b of der) b64 += String.fromCharCode(b);
  const fence = (word: string) => ['-----', word, ' PRIVATE KEY-----'].join('');
  const nl = literalNewlines ? '\\n' : '\n';
  const lines = btoa(b64).match(/.{1,64}/g) ?? [];
  const pem = [fence('BEGIN'), ...lines, fence('END'), ''].join(nl);
  return { pem, publicKey: pair.publicKey };
}

const fromB64url = (s: string) =>
  Uint8Array.from(
    atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)),
    (c) => c.charCodeAt(0),
  );
const json = (s: string) => JSON.parse(new TextDecoder().decode(fromB64url(s)));

const NOW = 1_800_000_000;
const config = (privateKey: string): AppleConfig => ({
  teamId: 'TEAM123456',
  keyId: 'KEY9876543',
  privateKey,
  clientId: 'org.creolecommunity.app',
});

interface Sent {
  url: string;
  form: URLSearchParams;
}

function fakeFetch(reply: () => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const fn = ((url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), form: new URLSearchParams(String(init?.body ?? '')) });
    return Promise.resolve(reply());
  }) as typeof fetch;
  return { fn, sent };
}

const reply = (status: number, body?: unknown) => () =>
  new Response(body === undefined ? '' : JSON.stringify(body), { status });

Deno.test('the client secret is an ES256 JWT with the claims Apple asks for', async () => {
  const { pem, publicKey } = await testKey();
  const jwt = await clientSecret(config(pem), NOW);
  const [header = '', claims = '', signature = ''] = jwt.split('.');
  assertEquals(json(header), { alg: 'ES256', kid: 'KEY9876543' });
  assertEquals(json(claims), {
    iss: 'TEAM123456',
    iat: NOW,
    exp: NOW + SECRET_TTL_SECONDS,
    aud: APPLE_AUDIENCE,
    sub: 'org.creolecommunity.app',
  });
  assertEquals(APPLE_AUDIENCE, 'https://appleid.apple.com');
  // Apple refuses a secret that lives longer than six months.
  assertEquals(SECRET_TTL_SECONDS > 0 && SECRET_TTL_SECONDS <= 15_777_000, true);
  const raw = fromB64url(signature);
  assertEquals(raw.length, 64);
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    raw,
    new TextEncoder().encode(`${header}.${claims}`),
  );
  assertEquals(valid, true);
});

Deno.test('a key pasted with literal \\n line breaks signs too', async () => {
  const { pem, publicKey } = await testKey(true);
  const [header = '', claims = '', signature = ''] = (await clientSecret(config(pem), NOW)).split(
    '.',
  );
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    fromB64url(signature),
    new TextEncoder().encode(`${header}.${claims}`),
  );
  assertEquals(valid, true);
});

Deno.test('the config needs every Apple secret', () => {
  const all: Record<string, string> = {
    APPLE_TEAM_ID: 'T',
    APPLE_KEY_ID: 'K',
    APPLE_PRIVATE_KEY: 'P',
    APPLE_CLIENT_ID: 'org.creolecommunity.app',
  };
  const env = (vars: Record<string, string>) => ({ get: (n: string) => vars[n] });
  assertEquals(appleConfig(env(all)), {
    teamId: 'T',
    keyId: 'K',
    privateKey: 'P',
    clientId: 'org.creolecommunity.app',
  });
  for (const name of Object.keys(all)) {
    assertEquals(appleConfig(env({ ...all, [name]: '' })), null, `${name} empty`);
    const { [name]: _gone, ...rest } = all;
    assertEquals(appleConfig(env(rest)), null, `${name} missing`);
  }
});

Deno.test(
  'exchange: posts the code with a client secret and returns the refresh token',
  async () => {
    const { pem } = await testKey();
    const f = fakeFetch(reply(200, { access_token: 'a', refresh_token: 'rt-1', id_token: 'i' }));
    assertEquals(await exchangeCode(f.fn, config(pem), 'code-1', NOW), ok('rt-1'));
    const sent = f.sent[0];
    assertEquals(sent?.url, TOKEN_URL);
    assertEquals(sent?.form.get('client_id'), 'org.creolecommunity.app');
    assertEquals(sent?.form.get('grant_type'), 'authorization_code');
    assertEquals(sent?.form.get('code'), 'code-1');
    assertEquals(sent?.form.get('client_secret')?.split('.').length, 3);
  },
);

Deno.test("exchange: Apple's refusals and outages become codes", async () => {
  const { pem } = await testKey();
  const run = async (r: () => Response | Promise<Response>) =>
    await exchangeCode(fakeFetch(r).fn, config(pem), 'code-1', NOW);
  assertEquals(
    await run(reply(400, { error: 'invalid_grant' })),
    err('provider_refused', { status: 400, apple_error: 'invalid_grant' }),
  );
  assertEquals(
    await run(reply(400, { error: 'invalid_client' })),
    err('provider_config', { status: 400, apple_error: 'invalid_client' }),
  );
  assertEquals(await run(reply(503)), err('provider_unavailable', { status: 503 }));
  assertEquals(await run(reply(429, 'busy')), err('provider_unavailable', { status: 429 }));
  // Apple's error text is passed on only as a known word.
  assertEquals(
    await run(reply(400, { error: 'code-1 is bad' })),
    err('provider_refused', { status: 400 }),
  );
  assertEquals(
    await run(reply(200, { access_token: 'a' })),
    err('provider_refused', { status: 200, reason: 'no_refresh_token' }),
  );
  assertEquals(
    await run(() => {
      throw new TypeError('fetch failed');
    }),
    err('network'),
  );
  assertEquals(
    await run(() => {
      throw new DOMException('signal timed out', 'TimeoutError');
    }),
    err('timeout'),
  );
});

Deno.test('a key that does not load is a config failure and nothing is sent', async () => {
  const f = fakeFetch(reply(200, { refresh_token: 'rt' }));
  assertEquals(
    await exchangeCode(f.fn, config('not a key'), 'code-1', NOW),
    err('provider_config', { reason: 'bad_key' }),
  );
  assertEquals(f.sent, []);
});

Deno.test('revoke: posts the refresh token with its hint; 200 is revoked', async () => {
  const { pem } = await testKey();
  const f = fakeFetch(reply(200));
  assertEquals(await revokeToken(f.fn, config(pem), 'rt-1', NOW), ok(null));
  const sent = f.sent[0];
  assertEquals(sent?.url, REVOKE_URL);
  assertEquals(sent?.form.get('token'), 'rt-1');
  assertEquals(sent?.form.get('token_type_hint'), 'refresh_token');
  assertEquals(sent?.form.get('client_id'), 'org.creolecommunity.app');
  assertEquals(sent?.form.get('client_secret')?.split('.').length, 3);

  const refused = fakeFetch(reply(400, { error: 'invalid_request' }));
  assertEquals(
    await revokeToken(refused.fn, config(pem), 'rt-1', NOW),
    err('provider_refused', { status: 400, apple_error: 'invalid_request' }),
  );
  const down = fakeFetch(reply(500));
  assertEquals(
    await revokeToken(down.fn, config(pem), 'rt-1', NOW),
    err('provider_unavailable', { status: 500 }),
  );
});
