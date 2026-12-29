import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter, makeEventsAdapter, makeFeedsAdapter, type SyncDeps } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  const deps: SyncDeps = { service: (fn, args) => rpc.rpc(fn, args), fetch, log };
  return {
    callers: callerDeps(denoEnv, client),
    adapter: { ...makeAdapter(deps), ...makeEventsAdapter(deps), ...makeFeedsAdapter(deps) },
    log,
  };
});
