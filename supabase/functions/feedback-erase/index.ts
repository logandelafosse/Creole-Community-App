import type { RpcCall } from '../_shared/db.ts';
import { githubConfig } from '../_shared/github.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter, makeGitHub } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  const call: RpcCall = (fn, args) => rpc.rpc(fn, args);
  const config = githubConfig(denoEnv);
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter({
      github: config ? makeGitHub(fetch, config, elapsed, Date.now) : null,
      call,
      log,
      elapsed,
    }),
    log,
  };
});
