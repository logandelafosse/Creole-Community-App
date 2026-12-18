// Joins and leaves (K55): a count bumped after each, so the Community tab's
// list and a profile's groups read their groups again and show no old role.
import { useSyncExternalStore } from 'react';

let version = 0;
const listeners = new Set<() => void>();

export function groupsChanged(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => version;

export function useGroupsVersion(): number {
  return useSyncExternalStore(subscribe, read, read);
}
