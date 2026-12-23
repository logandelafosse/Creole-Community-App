// Signing out on this phone. The push token is removed first, while the
// session can still remove it, so this phone gets no more pushes for the
// account. Every sign-out in the app goes through here.
import type { Client, Result } from '@kv/kernel';
import { signOut } from '@kv/identity';
import { unregisterDevice } from '@kv/notifications/native';

import { easProjectId } from './push';

/** Signs out on this phone, or on every phone with 'global' (after a deletion request). */
export async function signOutOfApp(
  client: Client,
  scope: 'local' | 'global' = 'local',
): Promise<Result<null>> {
  // Best effort, and time-limited: offline, the token stays until the next
  // sign-in on this phone moves it, or Expo reports the device gone.
  await unregisterDevice(client, easProjectId());
  return signOut(client, scope);
}

/**
 * Ends a session the server no longer accepts, on this phone only, so the
 * member can sign in again (feedback's "Please sign in again"). Not the
 * member's own sign-out: what this phone saved for the account (its waiting
 * feedback) stays, and the push token is left for the next sign-in to move,
 * since removing it needs the session the server refused.
 */
export function endSessionHere(client: Client): Promise<Result<null>> {
  return signOut(client, 'local');
}
