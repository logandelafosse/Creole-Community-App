import { assertEquals } from '@std/assert';
import { functionInvoker } from './invoke.ts';
import { err, ok } from './result.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeFetch(reply: () => Promise<Response>) {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fn = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push([String(url), init]);
    return reply();
  }) as typeof fetch;
  return { fn, calls };
}

Deno.test('invoke posts to the function as the server and returns its value', async () => {
  const f = fakeFetch(() => Promise.resolve(json({ ok: true, value: { state: 'passed' } })));
  const invoke = functionInvoker('https://project.example/', 'service-key', f.fn);
  assertEquals(
    await invoke('screen-content', { event_type: 'post.published' }, 1000),
    ok({ state: 'passed' }),
  );
  const [url, init] = f.calls[0] ?? [];
  assertEquals(url, 'https://project.example/functions/v1/screen-content');
  assertEquals(init?.method, 'POST');
  assertEquals(new Headers(init?.headers).get('authorization'), 'Bearer service-key');
  assertEquals(JSON.parse(String(init?.body)), { event_type: 'post.published' });
});

Deno.test('invoke passes on the function failure code, or the HTTP status', async () => {
  const coded = fakeFetch(() => Promise.resolve(json({ ok: false, code: 'timeout' }, 504)));
  assertEquals(
    await functionInvoker('https://p.example', 'k', coded.fn)('f', {}, 1000),
    err('timeout'),
  );
  const bare = fakeFetch(() => Promise.resolve(new Response('Bad gateway', { status: 502 })));
  assertEquals(
    await functionInvoker('https://p.example', 'k', bare.fn)('f', {}, 1000),
    err('http_502'),
  );
});

Deno.test('invoke turns a broken connection into network, never a throw', async () => {
  const down = fakeFetch(() => Promise.reject(new TypeError('connection refused')));
  assertEquals(
    await functionInvoker('https://p.example', 'k', down.fn)('f', {}, 1000),
    err('network'),
  );
  const slow = fakeFetch(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
  assertEquals(
    await functionInvoker('https://p.example', 'k', slow.fn)('f', {}, 1000),
    err('timeout'),
  );
});

Deno.test('invoke gives up on a function that hangs past the time limit', async () => {
  const fn = ((_url: string | URL | Request, init?: RequestInit) => {
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  }) as typeof fetch;
  // The abort timer may not hold the event loop open by itself.
  const keepAlive = setTimeout(() => {}, 5000);
  const started = Date.now();
  try {
    assertEquals(await functionInvoker('https://p.example', 'k', fn)('f', {}, 20), err('timeout'));
  } finally {
    clearTimeout(keepAlive);
  }
  assertEquals(Date.now() - started < 1000, true);
});
