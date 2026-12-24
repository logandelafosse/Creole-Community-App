// health: whether the project answers, for a check from outside (monitoring
// plan v2, F0). Anyone may GET it. It runs one small read, so an answer means
// the public address, the functions and the database all work, and says whether
// health-watch still runs, since nothing inside the project can report that it
// has stopped. 200 when all is well, 503 (or the database's own error) when not.

import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

/** ok, late (health-watch stopped) or off (it has never run here). */
export type Pulse = 'ok' | 'late' | 'off';

export interface HealthOutput {
  watch: Pulse;
  /** Git commit of the deployed functions, or null when not recorded. */
  version: string | null;
}

export interface HealthAdapter {
  version: string | null;
  pulse(): Promise<Result<Pulse>>;
}

export async function handle(_input: null, adapter: HealthAdapter): Promise<Result<HealthOutput>> {
  const pulse = await adapter.pulse();
  if (!pulse.ok) return pulse;
  if (pulse.value === 'late') return err('watch_late');
  return ok({ watch: pulse.value, version: adapter.version });
}

export const spec: FunctionSpec<null, HealthOutput, HealthAdapter> = {
  name: 'health',
  methods: ['GET', 'HEAD'],
  callers: ['visitor'],
  parse: () => ok(null),
  handle,
};
