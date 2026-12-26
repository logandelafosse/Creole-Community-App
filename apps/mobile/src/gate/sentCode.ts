// The emailed code that is out: the address it went to and when, so the
// sign-in screen opens on the code step again after the app was closed to read
// the mail. Kept with the device storage the session uses until someone signs
// in or out, another address is asked for, or the code runs out. The code
// itself is never kept.
import { EMAIL_CODE_TTL_SECONDS } from '@kv/identity';
import type { StorageAdapter } from '@kv/kernel';

export type SentCode = { email: string; sentAt: number };

export type SentCodeStore = {
  /** The code still out; null when there is none or it no longer works. */
  load(): Promise<SentCode | null>;
  /** Read before asking for a code: `save` keeps nothing once the store forgot since. */
  epoch(): number;
  save(sent: SentCode, epoch: number): Promise<void>;
  forget(): Promise<void>;
};

const KEY = 'kv.sign_in.sent_code';

function parse(raw: string | null): SentCode | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<SentCode> | null;
    if (typeof v?.email !== 'string' || typeof v.sentAt !== 'number') return null;
    const age = Date.now() - v.sentAt;
    // Sent in the future: the phone's clock was set back, so its age is unknown.
    if (age < 0 || age >= EMAIL_CODE_TTL_SECONDS * 1000) return null;
    return { email: v.email, sentAt: v.sentAt };
  } catch {
    return null;
  }
}

const stores = new WeakMap<StorageAdapter, SentCodeStore>();

/** One store per storage, so the screen's saves and the gate's forget share one queue. */
export function sentCodeStore(storage: StorageAdapter): SentCodeStore {
  let store = stores.get(storage);
  if (!store) {
    store = makeStore(storage);
    stores.set(storage, store);
  }
  return store;
}

function makeStore(storage: StorageAdapter): SentCodeStore {
  let forgets = 0;
  let queue: Promise<void> = Promise.resolve();
  const run = (write: () => unknown) => {
    queue = queue.then(write).then(
      () => undefined,
      () => undefined, // Nothing to show: the sign-in screen only opens on its first step.
    );
    return queue;
  };
  return {
    async load() {
      await queue;
      try {
        const raw = await storage.getItem(KEY);
        const sent = parse(raw);
        if (raw !== null && !sent) void run(() => storage.removeItem(KEY));
        return sent;
      } catch {
        return null;
      }
    },
    epoch: () => forgets,
    save: ({ email, sentAt }, epoch) =>
      run(() =>
        epoch === forgets ? storage.setItem(KEY, JSON.stringify({ email, sentAt })) : undefined,
      ),
    forget() {
      forgets += 1;
      return run(() => storage.removeItem(KEY));
    },
  };
}
