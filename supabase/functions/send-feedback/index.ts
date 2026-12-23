import type { RpcCall } from '../_shared/db.ts';
import { githubConfig } from '../_shared/github.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { clientIp, makeAdapter, makeGitHub } from './adapter.ts';
import { RUN_BUDGET_MS, runBudget } from './budget.ts';
import { spec } from './handler.ts';

serve(spec, (req) => {
  // The run's deadline counts from here, the member check included.
  const budget = runBudget(Date.now(), RUN_BUDGET_MS, Date.now);
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  const call: RpcCall = (fn, args) => rpc.rpc(fn, args);
  const config = githubConfig(denoEnv);
  const callers = callerDeps(denoEnv, client);
  const verify = callers.verifyMember;
  // Past the deadline the token is not taken; the handler then answers timeout.
  callers.verifyMember = (token) =>
    budget
      .run(async () => ({ ok: true, value: await verify(token) }) as const)
      .then((r) => (r.ok ? r.value : null));
  return {
    callers,
    adapter: makeAdapter({
      github: config ? makeGitHub(fetch, config, budget, Date.now) : null,
      call,
      ip: clientIp(req.headers),
      ipSalt: denoEnv.get('KV_FEEDBACK_IP_SALT')?.trim() || null,
      log,
      now: Date.now,
      budget,
    }),
    log,
  };
});
