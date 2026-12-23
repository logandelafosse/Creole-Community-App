// A visitor's device id (PRD 3.10): a random UUID made the first time and kept
// in device storage. No permission, no hardware or advertising id; reinstalling
// the app or clearing the browser resets it. The server keeps only its hash.
import type { StorageAdapter } from '@kv/kernel';

export const DEVICE_ID_KEY = 'kv.feedback.device';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ids = new WeakMap<StorageAdapter, Promise<string>>();

async function readOrMake(storage: StorageAdapter, makeId: () => string): Promise<string> {
  try {
    const saved = await storage.getItem(DEVICE_ID_KEY);
    if (saved && UUID.test(saved)) return saved.toLowerCase();
  } catch {
    // Unreadable: a new id still works for this run.
  }
  const id = makeId().toLowerCase();
  try {
    await storage.setItem(DEVICE_ID_KEY, id);
  } catch {
    // Not kept: the next run makes another, which only resets the visitor's count.
  }
  return id;
}

/** This device's id for signed-out feedback; makeId is the app's randomUUID. */
export function getDeviceId(storage: StorageAdapter, makeId: () => string): Promise<string> {
  let id = ids.get(storage);
  if (!id) {
    id = readOrMake(storage, makeId);
    ids.set(storage, id);
  }
  return id;
}
