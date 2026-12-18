// Page edits (K80): a count bumped after each, so an open page view reads the
// page again and shows the edit at once.
import { useSyncExternalStore } from 'react';

let version = 0;
const listeners = new Set<() => void>();

export function pagesChanged(): void {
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

export function usePagesVersion(): number {
  return useSyncExternalStore(subscribe, read, read);
}
