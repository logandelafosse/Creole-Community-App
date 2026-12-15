// Where an account stands at the gate. The database owns every transition
// (identity.advance); the client only reads the state and records active days.
import { err, ok, type Client, type Result } from '@kv/kernel';

export const ACCESS_STATES = [
  'pending_age',
  'pending_invite',
  'pending_approval',
  'pending_rules',
  'active',
  'suspended',
  'deletion_pending',
  'age_ineligible',
] as const;

export type AccessState = (typeof ACCESS_STATES)[number];

export type Gate = {
  state: AccessState;
  /** The rules version still to accept, or null when nothing is due. */
  rulesVersionDue: number | null;
};

export function isAccessState(value: unknown): value is AccessState {
  return typeof value === 'string' && (ACCESS_STATES as readonly string[]).includes(value);
}

/** True when the account may post, comment and message: active, with the current rules accepted. */
export function isParticipant(gate: Gate): boolean {
  return gate.state === 'active' && gate.rulesVersionDue === null;
}

export async function getGate(client: Client): Promise<Result<Gate>> {
  const res = await client.rpc('get_gate', {});
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row) return err('not_found');
  if (!isAccessState(row.state)) return err('unknown');
  return ok({ state: row.state, rulesVersionDue: row.rules_version_due ?? null });
}

/** Records today as an active day. Call when the session refreshes; true when today was new. */
export async function touchActiveDay(client: Client): Promise<Result<boolean>> {
  return client.rpc('touch_active_day', {});
}
