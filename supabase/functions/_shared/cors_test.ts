import { assertEquals } from '@std/assert';
import type { CallerDeps } from './caller.ts';
import { webOrigins } from './cors.ts';
import { makeLogger } from './log.ts';
import { err, ok } from './result.ts';
import { answer, type FunctionSpec } from './serve.ts';

const WEB = 'https://app.example.com';
const MEMBER_TOKEN = ['member', 'jwt'].join('-');

const callers: CallerDeps = {
  cronSecret: undefined,
  serviceKey: undefined,
  verifyMember: (token) => Promise.resolve(token === MEMBER_TOKEN ? 'acct-1' : null),
};

const spec = (web: boolean): FunctionSpec<string, string, null> => ({
  name: 'sample',
  callers: ['member'],
  ...(web ? { web } : {}),
  parse: (body) => (typeof body === 'string' ? ok(body) : err('invalid')),
  handle: (input) => Promise.resolve(input === 'no' ? err('rules_not_accepted') : ok(input)),
});

/** One request as the function answers it, with KV_WEB_ORIGINS as given. */
async function ask(
  setting: string | undefined,
  init: { method?: string; origin?: string; token?: string; body?: unknown; web?: boolean },
) {
  let made = 0;
  const { method = 'POST', origin, token = MEMBER_TOKEN, body = 'hi', web = true } = init;
  const res = await answer(
    new Request('http://local/sample', {
      method,
      headers: {
        ...(origin ? { origin } : {}),
        ...(method === 'POST' ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    }),
    spec(web),
    () => {
      made++;
      return { callers, adapter: null, log: makeLogger('sample', () => {}) };
    },
    setting,
  );
  const cors = [...res.headers].filter(([k]) => /^(access-control-|vary$)/.test(k));
  return { status: res.status, body: await res.text(), cors: Object.fromEntries(cors), made };
}

const listed = { 'access-control-allow-origin': WEB, vary: 'Origin' };

Deno.test('the web origins setting is a list of exact origins', () => {
  assertEquals(webOrigins(undefined), []);
  assertEquals(webOrigins(' '), []);
  assertEquals(webOrigins(`${WEB}, https://dev.example.com:8443/ ,http://localhost:8081`), [
    WEB,
    'https://dev.example.com:8443',
    'http://localhost:8081',
  ]);
  // Never a wildcard, a page's address, a file's `null` origin, or plain http elsewhere.
  for (const bad of [
    '*',
    'https://*.example.com',
    'null',
    'app.example.com',
    `${WEB}/app`,
    `${WEB}?x`,
    'http://app.example.com',
    'https://user@app.example.com',
  ]) {
    assertEquals(webOrigins(bad), [], bad);
  }
});

Deno.test('a browser on a listed origin may ask first, then call and read the answer', async () => {
  const preflight = await ask(WEB, { method: 'OPTIONS', origin: WEB });
  assertEquals([preflight.status, preflight.body, preflight.made], [204, '', 0]);
  assertEquals(preflight.cors, {
    ...listed,
    'access-control-allow-headers':
      'authorization, apikey, content-type, x-client-info, x-retry-count',
    'access-control-allow-methods': 'POST',
    'access-control-max-age': '3600',
  });
  const good = await ask(`https://other.example.com,${WEB}`, { origin: WEB });
  assertEquals([good.status, good.body, good.cors], [200, '{"ok":true,"value":"hi"}', listed]);
});

Deno.test('a refusal can be read too, so the app can say why', async () => {
  const cases: Array<[Parameters<typeof ask>[1], number, string]> = [
    [{ token: 'expired' }, 401, 'unauthenticated'],
    [{ body: 1 }, 400, 'invalid'],
    [{ body: 'no' }, 422, 'rules_not_accepted'],
  ];
  for (const [init, status, code] of cases) {
    const r = await ask(WEB, { ...init, origin: WEB });
    assertEquals([r.status, JSON.parse(r.body).code, r.cors], [status, code, listed]);
  }
});

Deno.test('any other origin gets no headers, and its OPTIONS is refused as before', async () => {
  for (const origin of [
    'https://other.example.com',
    'https://app.example.com.other.example',
    'http://app.example.com',
    'null',
    undefined,
  ]) {
    const options = await ask(WEB, { method: 'OPTIONS', origin });
    assertEquals([options.status, options.cors], [405, { vary: 'Origin' }], origin);
    const post = await ask(WEB, { origin });
    assertEquals([post.status, post.cors], [200, { vary: 'Origin' }], origin);
  }
});

Deno.test(
  'without the setting, or for a function the web app does not call, nothing changes',
  async () => {
    for (const [setting, web] of [
      [undefined, true],
      ['', true],
      ['*', true],
      [WEB, false],
    ] as const) {
      const options = await ask(setting, { method: 'OPTIONS', origin: WEB, web });
      assertEquals([options.status, options.cors], [405, {}]);
      const post = await ask(setting, { origin: WEB, web });
      assertEquals([post.status, post.cors], [200, {}]);
    }
  },
);
