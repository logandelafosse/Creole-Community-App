import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter((fn, args) => rpc.rpc(fn, args), denoEnv.get('KV_DEPLOY_SHA')),
    log: makeLogger(spec.name),
  };
});
