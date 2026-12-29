// The real outside calls for the adapter. In a file of its own so that the local proof
// (tools/local/robots.mjs) runs exactly what the server runs.

import type { RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { memberClient, visitorClient, type Env, type ServiceClient } from '../_shared/service.ts';
import type { MemberApi, RobotDeps } from './adapter.ts';

export function robotDeps(env: Env, client: ServiceClient, log: Logger): RobotDeps {
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  return {
    service: (fn, args) => rpc.rpc(fn, args),
    admin: client.auth.admin,
    // A client for each sign-in: a client keeps the session it made.
    verify: (code) => visitorClient(env).auth.verifyOtp(code),
    member: (token) => memberClient(env, `Bearer ${token}`) as unknown as MemberApi,
    environment: env.get('KV_ENVIRONMENT'),
    sentryDsn: env.get('KV_SENTRY_DSN'),
    fetch,
    now: () => new Date(),
    clock: () => performance.now(),
    log,
  };
}
