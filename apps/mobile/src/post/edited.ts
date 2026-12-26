// Tells the lists under a post's own screen (Home, a profile, a group) that
// the post was edited there, or how many comments it has now, so they show it at
// once, before their next refresh brings it from the server.
import type { PostChange } from '@kv/feed';
import { useEffect } from 'react';

type OnEdit = (id: string, change: PostChange) => void;

const listeners = new Set<OnEdit>();

export function announcePostEdit(id: string, change: PostChange): void {
  for (const listener of listeners) listener(id, change);
}

/** Calls `onEdit` for each post edited here while the list is mounted. Pass a stable function. */
export function usePostEdits(onEdit: OnEdit): void {
  useEffect(() => {
    listeners.add(onEdit);
    return () => {
      listeners.delete(onEdit);
    };
  }, [onEdit]);
}
