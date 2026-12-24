import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter({
      service: (fn, args) => rpc.rpc(fn, args),
      environment: denoEnv.get('KV_ENVIRONMENT'),
      ntfyTopic: denoEnv.get('KV_NTFY_TOPIC'),
      ntfyToken: denoEnv.get('KV_NTFY_TOKEN'),
      sentryDsn: denoEnv.get('KV_SENTRY_DSN'),
      fetch,
      now: () => new Date(),
      log,
    }),
    log,
  };
});
