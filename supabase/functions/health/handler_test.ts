import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import { respond } from '../_shared/serve.ts';
import { makeAdapter } from './adapter.ts';
import { spec, type Pulse } from './handler.ts';

const SHA = '84b0512';

function get(pulse: Result<Pulse>, init: RequestInit = {}): Promise<Response> {
  return respond(new Request('https://project.test/functions/v1/health', init), spec, {
    callers: {
      cronSecret: undefined,
      serviceKey: undefined,
      verifyMember: () => Promise.resolve(null),
    },
    adapter: { version: SHA, pulse: () => Promise.resolve(pulse) },
    log: () => {},
  });
}

Deno.test('anyone may GET it, and a running project answers 200', async () => {
  const res = await get(ok('ok'));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, value: { watch: 'ok', version: SHA } });
  assertEquals((await get(ok('ok'), { method: 'HEAD' })).status, 200);
});

Deno.test('a project where health-watch was never turned on answers 200 and says so', async () => {
  const res = await get(ok('off'));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).value.watch, 'off');
});

Deno.test('it answers 503 when health-watch has stopped', async () => {
  const res = await get(ok('late'));
  assertEquals(res.status, 503);
  assertEquals(await res.json(), { ok: false, code: 'watch_late' });
});

Deno.test('it answers an error when the database does not', async () => {
  assertEquals((await get(err('network'))).status, 502);
  assertEquals((await get(err('timeout'))).status, 504);
  assertEquals((await get(err('unknown'))).status, 500);
});

Deno.test('it takes no POST', async () => {
  assertEquals((await get(ok('ok'), { method: 'POST', body: '{}' })).status, 405);
});

Deno.test('the adapter reads one RPC and shows only a commit as the version', async () => {
  const called: string[] = [];
  const rpc = (fn: string) => {
    called.push(fn);
    return Promise.resolve({ data: 'ok', error: null });
  };
  assertEquals(await makeAdapter(rpc, SHA).pulse(), ok('ok'));
  assertEquals(called, ['health_pulse']);
  assertEquals(makeAdapter(rpc, SHA).version, SHA);
  assertEquals(makeAdapter(rpc, undefined).version, null);
  assertEquals(makeAdapter(rpc, 'not a commit').version, null);
});
