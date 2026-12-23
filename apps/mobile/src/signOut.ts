// Signing out on this phone. The push token is removed first, while the
// session can still remove it, so this phone gets no more pushes for the
// account. Every sign-out in the app goes through here.
import { createFeedbackStore, retireFeedbackOwners } from '@kv/feedback';
import { signOut, storedAccount } from '@kv/identity';
import type { Client, Result } from '@kv/kernel';
import { unregisterDevice } from '@kv/notifications/native';

import { forgetAccountFeedback } from './feedback/files';
import { easProjectId } from './push';
import { deviceStorage } from './storage';

/** Signs out on this phone, or on every phone with 'global' (after a deletion request). */
export async function signOutOfApp(
  client: Client,
  scope: 'local' | 'global' = 'local',
): Promise<Result<null>> {
  // Read while the session is there, without a refresh (offline, an expired
  // one still names its account): whose feedback this phone forgets.
  const account = await storedAccount(client);
  // Best effort, and time-limited: offline, the token stays until the next
  // sign-in on this phone moves it, or Expo reports the device gone.
  await unregisterDevice(client, easProjectId());
  // Before SIGNED_OUT, so a feedback owner read on it stays current after the forget.
  if (account) retireFeedbackOwners();
  const out = await signOut(client, scope);
  // Signed out on purpose: the account's feedback list leaves this phone
  // (US-FB-12). Decided by whether the session is gone, not by the result: a
  // local sign-out removes it before asking the server, so offline it fails
  // with the session already gone. Best effort; never undoes the sign-out.
  if (account && (out.ok || (await storedAccount(client)) === null)) {
    await forgetAccountFeedback(createFeedbackStore(deviceStorage()), account, {
      retired: true,
    }).catch(() => undefined);
  }
  return out;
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
