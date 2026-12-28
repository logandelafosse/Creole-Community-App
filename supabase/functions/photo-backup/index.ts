import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter, TIMEOUT_MS } from './adapter.ts';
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
      files: {
        download: (bucket, name) =>
          client.storage.from(bucket).download(
            name,
            // Past any cache: a restore must know whether the file itself is there.
            { cacheNonce: crypto.randomUUID() },
            { signal: AbortSignal.timeout(TIMEOUT_MS) },
          ),
        upload: (bucket, name, body, options) =>
          client.storage.from(bucket).upload(name, body, options),
      },
      keyId: denoEnv.get('KV_BACKUP_B2_KEY_ID'),
      key: denoEnv.get('KV_BACKUP_B2_KEY'),
      fetch,
      now: () => Date.now(),
      log,
    }),
    log,
  };
});
