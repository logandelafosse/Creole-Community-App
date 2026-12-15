import { assertEquals } from '@std/assert';
import { err, ok } from '../_shared/result.ts';
import { handle, MAX_ECHO, parse, type PingAdapter } from './handler.ts';

const fakeAdapter: PingAdapter = { now: () => new Date('2026-12-15T12:00:00Z') };

Deno.test('ping answers with the adapter clock and the echo', async () => {
  assertEquals(
    await handle({ echo: 'hello' }, fakeAdapter),
    ok({ pong: true, at: '2026-12-15T12:00:00.000Z', echo: 'hello' }),
  );
});

Deno.test('ping accepts no body or no echo', () => {
  assertEquals(parse(null), ok({ echo: null }));
  assertEquals(parse({}), ok({ echo: null }));
});

Deno.test('ping rejects a bad echo', () => {
  assertEquals(parse({ echo: 3 }), err('invalid'));
  assertEquals(parse({ echo: 'x'.repeat(MAX_ECHO + 1) }), err('invalid'));
  assertEquals(parse([]), err('invalid'));
  assertEquals(parse('text'), err('invalid'));
});
