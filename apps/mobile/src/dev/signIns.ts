// Tells a sign-in from an app that opens already signed in. The device keeps
// the account that was told; signing out forgets it. This also covers the
// web's Google and Apple sign-in, where the page reloads and comes back signed
// in, which looks like a kept session.
import { signedInAccount, storedAccount, watchSession } from '@kv/identity';
import type { Client, StorageAdapter } from '@kv/kernel';

export const TOLD_KEY = 'kv.dev.told';

/** Calls `onSignIn` once for each sign-in on this device. Returns the stop. */
export function watchSignIns(
  client: Client,
  storage: StorageAdapter,
  onSignIn: () => void,
): () => void {
  let live = true;
  let heard = false;
  // One at a time, so a sign-out right after a sign-in is written after it.
  let last = Promise.resolve();
  const see = (account: string | null) => {
    last = last
      .then(async () => {
        if (!live) return;
        const told = await storage.getItem(TOLD_KEY);
        if (account === told) return;
        // Opened offline with an expired session, the auth library says nobody
        // is signed in while it keeps the session. That is no sign-out.
        if (!account && (await storedAccount(client))) return;
        if (account) await storage.setItem(TOLD_KEY, account);
        else await storage.removeItem(TOLD_KEY);
        if (account && live) onSignIn();
      })
      // Storage that can't be read or written: this sign-in goes untold.
      .catch(() => undefined);
  };
  const stop = watchSession(client, (_signedIn, account) => {
    heard = true;
    see(account);
  });
  void signedInAccount(client).then((account) => {
    // An event since then is newer than this read.
    if (!heard) see(account);
  });
  return () => {
    live = false;
    stop();
  };
}
