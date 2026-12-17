import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, memberClient, serviceClient } from '../_shared/service.ts';
import { makeAdapter } from './adapter.ts';
import { spec } from './handler.ts';

// Untyped calls: the api types live in packages/kernel, which Deno doesn't load.
const rpcOf =
  (client: unknown): RpcCall =>
  (fn, args) =>
    (client as { rpc: RpcCall }).rpc(fn, args);

serve(spec, (req) => {
  const client = serviceClient(denoEnv);
  const adapter = makeAdapter({
    member: rpcOf(memberClient(denoEnv, req.headers.get('authorization') ?? '')),
    service: rpcOf(client),
    resolveDns: (host, type, signal) => Deno.resolveDns(host, type, { signal }),
    fetch,
  });
  return { callers: callerDeps(denoEnv, client), adapter, log: makeLogger(spec.name) };
});
