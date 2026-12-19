import { appleConfig } from '../_shared/apple.ts';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { type GetUser, makeAdapter } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  const call: RpcCall = (fn, args) => rpc.rpc(fn, args);
  const getUser: GetUser = (id) => client.auth.admin.getUserById(id);
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter(appleConfig(denoEnv), fetch, call, getUser, log),
    log,
  };
});
