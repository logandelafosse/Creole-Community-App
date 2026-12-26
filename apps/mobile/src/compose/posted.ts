// The post just sent from the composer (K53), for the Home tab: it shows a
// note (why a held post waits, in plain words) and loads the timeline again.
// When the screen that sent it closed and no answer came, the note says that
// nobody knows, and the lists read again to show it if it is up.
import type { CreatedPost } from '@kv/content';
import { useSyncExternalStore } from 'react';

export type PostedNotice = CreatedPost | { id: string; state: 'unsure' };

let current: PostedNotice | null = null;
const listeners = new Set<() => void>();

export function setPostedNotice(next: PostedNotice | null): void {
  current = next;
  for (const listener of listeners) listener();
}

let unsure = 0;
/** Something was sent and its answer never came. A new id each time, so the lists read again. */
export function setUnsureNotice(): void {
  unsure += 1;
  setPostedNotice({ id: `unsure-${unsure}`, state: 'unsure' });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => current;

export function usePostedNotice(): PostedNotice | null {
  return useSyncExternalStore(subscribe, read, read);
}
