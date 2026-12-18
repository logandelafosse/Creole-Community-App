import { callRpc, type RpcCall } from '../_shared/db.ts';
import { functionInvoker } from '../_shared/invoke.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, requireEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter, makeRoutes } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  const call: RpcCall = (fn, args) => rpc.rpc(fn, args);
  const invoke = functionInvoker(
    requireEnv(denoEnv, 'SUPABASE_URL'),
    requireEnv(denoEnv, 'SUPABASE_SERVICE_ROLE_KEY'),
  );
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter(
      call,
      log,
      makeRoutes(
        invoke,
        () => callRpc<number>(call, 'screening_timeout_ms', {}),
        (id) => callRpc<number>(call, 'deliver_notifications', { event_id: id }),
        (id) => callRpc<number>(call, 'drop_push_tokens', { event_id: id }),
      ),
      invoke,
    ),
    log,
  };
});
