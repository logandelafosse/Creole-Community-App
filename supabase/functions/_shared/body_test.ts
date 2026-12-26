import { assertEquals } from '@std/assert';
import type { CallerDeps } from './caller.ts';
import { makeLogger } from './log.ts';
import { ok } from './result.ts';
import { respond, type FunctionSpec } from './serve.ts';

const callers: CallerDeps = {
  cronSecret: undefined,
  serviceKey: undefined,
  verifyMember: () => Promise.resolve(null),
};

const KB = 1024;

const spec = (over: Partial<FunctionSpec<unknown, unknown, null>> = {}) =>
  ({
    name: 'sample',
    callers: ['visitor'],
    parse: (body: unknown) => ok(body),
    handle: (input: unknown) => Promise.resolve(ok(input)),
    ...over,
  }) as FunctionSpec<unknown, unknown, null>;

/** Sends a body made of 16 KB parts, and counts the bytes the function took. */
async function send(
  bytes: number,
  { length, over }: { length?: number; over?: Parameters<typeof spec>[0] } = {},
) {
  const text = new TextEncoder().encode(`"${'a'.repeat(bytes - 2)}"`);
  let taken = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (taken >= text.length) return c.close();
        const part = text.subarray(taken, taken + 16 * KB);
        taken += part.length;
        c.enqueue(part);
      },
    },
    { highWaterMark: 0 },
  );
  const lines: string[] = [];
  const res = await respond(
    new Request('http://local/sample', {
      method: 'POST',
      body: stream,
      headers: length === undefined ? {} : { 'content-length': String(length) },
    }),
    spec(over),
    { callers, adapter: null, log: makeLogger('sample', (l) => lines.push(l)) },
  );
  return { status: res.status, body: await res.json(), taken, lines };
}

const refused = { ok: false, code: 'body_too_large' };

Deno.test('a body over the limit is refused by its content-length, unread', async () => {
  const r = await send(1000 * KB, { length: 1000 * KB });
  assertEquals([r.status, r.body, r.taken], [413, refused, 0]);
  const line = JSON.parse(r.lines[0] ?? '{}');
  assertEquals([line.level, line.event, line.code], ['warn', 'body_refused', 'body_too_large']);
});

Deno.test('a body that gives no length, or a wrong one, is read only up to the limit', async () => {
  for (const length of [undefined, 10, Number.NaN]) {
    const r = await send(1000 * KB, { length });
    assertEquals([r.status, r.body], [413, refused]);
    assertEquals(r.taken <= 80 * KB, true, `took ${r.taken} bytes`);
  }
});

Deno.test('a body of 64 KB is taken whole; one byte more is not', async () => {
  const most = await send(64 * KB);
  assertEquals([most.status, most.body.value.length], [200, 64 * KB - 2]);
  assertEquals((await send(64 * KB + 1)).status, 413);
});

Deno.test('a function may set its own limit', async () => {
  assertEquals((await send(100 * KB, { over: { maxBodyBytes: 100 * KB } })).status, 200);
  assertEquals((await send(3 * KB, { over: { maxBodyBytes: 2 * KB } })).status, 413);
});

Deno.test('a caller who may not call gets that answer first, and nothing is read', async () => {
  const r = await send(1000 * KB, { length: 1000 * KB, over: { callers: ['member'] } });
  assertEquals([r.status, r.body.code, r.taken], [401, 'unauthenticated', 0]);
});

Deno.test('text split across parts reads the same, and an empty body is no body', async () => {
  const text = new TextEncoder().encode('{"say":"caf\u00e9 \u{1f41f}"}');
  const ask = async (body: BodyInit | undefined) => {
    const req = new Request('http://local/sample', { method: 'POST', body });
    const res = await respond(req, spec(), { callers, adapter: null, log: () => {} });
    return [res.status, await res.json()];
  };
  const byBytes = new ReadableStream<Uint8Array>({
    start(c) {
      for (const byte of text) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  assertEquals(await ask(byBytes), [200, { ok: true, value: { say: 'caf\u00e9 \u{1f41f}' } }]);
  assertEquals(await ask(undefined), [200, { ok: true, value: null }]);
  assertEquals(await ask(''), [200, { ok: true, value: null }]);
  assertEquals(await ask('{not json'), [400, { ok: false, code: 'invalid' }]);
});
