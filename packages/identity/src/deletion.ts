// Account deletion (US-61). The database moves the account to
// deletion_pending, hides the member's content at once and ends its sessions;
// the purge comes when the grace period ends. A cancel within the period
// returns the account to the state it came from.
import { err, ok, type Client, type Result } from '@kv/kernel';

import { isAccessState, type AccessState } from './gate';

/**
 * How many days a deletion waits before the purge, for the confirmation shown
 * before the request. The server's identity.deletion_grace_days decides; once
 * a deletion is pending the app shows the purge date the server returns.
 */
export const DELETION_GRACE_DAYS = 14;

/** Asks for the caller's account to be deleted; returns when it will be purged (ISO time). */
export async function requestDeletion(client: Client): Promise<Result<string>> {
  return client.rpc('request_deletion', {});
}

/** Cancels the caller's pending deletion; returns the access state it is back in. */
export async function cancelDeletion(client: Client): Promise<Result<AccessState>> {
  const res = await client.rpc('cancel_deletion', {});
  if (!res.ok) return res;
  return isAccessState(res.value) ? ok(res.value) : err('unknown');
}
