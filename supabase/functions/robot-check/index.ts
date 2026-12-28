import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter } from './adapter.ts';
import { robotDeps } from './deps.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter(robotDeps(denoEnv, client, log)),
    log,
  };
});
