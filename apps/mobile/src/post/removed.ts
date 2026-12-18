// Posts deleted on this device since the app started. A screen that lists
// posts (Home, a profile) leaves these out at once, before its next refresh
// brings a list without them.
import { useSyncExternalStore } from 'react';

let removed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function markPostRemoved(id: string): void {
  if (removed.has(id)) return;
  removed = new Set([...removed, id]);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => removed;

/** The ids of posts deleted here; a new set each time one is added. */
export function useRemovedPosts(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Forget every removal: on sign-out, and between tests. */
export function clearRemovedPosts(): void {
  removed = new Set();
  for (const listener of listeners) listener();
}
