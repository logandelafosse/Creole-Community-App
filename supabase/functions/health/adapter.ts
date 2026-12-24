// Outside calls for health: the one RPC. KV_DEPLOY_SHA is written at deploy.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { HealthAdapter, Pulse } from './handler.ts';

export function makeAdapter(service: RpcCall, version: string | undefined): HealthAdapter {
  return {
    version: /^[0-9a-f]{7,40}$/.test(version ?? '') ? (version ?? null) : null,
    pulse: () => callRpc<Pulse>(service, 'health_pulse'),
  };
}
