// The post just sent from the composer (K53), for the Home tab: it shows a
// note (why a held post waits, in plain words) and loads the timeline again.
import type { CreatedPost } from '@kv/content';
import { useSyncExternalStore } from 'react';

let current: CreatedPost | null = null;
const listeners = new Set<() => void>();

export function setPostedNotice(next: CreatedPost | null): void {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => current;

export function usePostedNotice(): CreatedPost | null {
  return useSyncExternalStore(subscribe, read, read);
}
