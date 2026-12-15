import { assertEquals } from '@std/assert';
import { callRpc, type RpcCall, rpcErrorCode } from './db.ts';
import { err, ok } from './result.ts';

Deno.test('rpc errors map to Result codes', () => {
  assertEquals(
    rpcErrorCode({ code: 'P0001', message: 'kv:rules_not_accepted' }),
    'rules_not_accepted',
  );
  assertEquals(rpcErrorCode({ code: '42501', message: 'permission denied' }), 'forbidden');
  assertEquals(rpcErrorCode({ code: 'PGRST301', message: 'JWT expired' }), 'unauthenticated');
  assertEquals(rpcErrorCode({ code: '', message: 'TypeError: fetch failed' }), 'network');
  assertEquals(rpcErrorCode({ code: 'XX000', message: 'odd' }), 'unknown');
});

Deno.test('callRpc returns data, maps errors, and never throws', async () => {
  const good: RpcCall = () => Promise.resolve({ data: 5, error: null });
  const bad: RpcCall = () => Promise.resolve({ data: null, error: { code: '23505' } });
  const thrown: RpcCall = () => Promise.reject(new Error('socket closed'));
  assertEquals(await callRpc<number>(good, 'f'), ok(5));
  assertEquals(await callRpc(bad, 'f'), err('conflict'));
  assertEquals(await callRpc(thrown, 'f'), err('network'));
});
