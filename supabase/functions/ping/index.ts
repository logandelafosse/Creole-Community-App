import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import { makeAdapter } from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => ({
  callers: callerDeps(denoEnv, serviceClient(denoEnv)),
  adapter: makeAdapter(),
  log: makeLogger(spec.name),
}));
