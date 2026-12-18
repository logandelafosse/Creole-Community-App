// Signing out on this phone. The push token is removed first, while the
// session can still remove it, so this phone gets no more pushes for the
// account. Every sign-out in the app goes through here.
import type { Client, Result } from '@kv/kernel';
import { signOut } from '@kv/identity';
import { unregisterDevice } from '@kv/notifications/native';

import { easProjectId } from './push';

export async function signOutOfApp(client: Client): Promise<Result<null>> {
  // Best effort, and time-limited: offline, the token stays until the next
  // sign-in on this phone moves it, or Expo reports the device gone.
  await unregisterDevice(client, easProjectId());
  return signOut(client);
}
