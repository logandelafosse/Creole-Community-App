// The signed-in member's own profile, shared by every screen that shows it, so
// a saved edit shows everywhere at once without a refresh.
import { getMyProfile, type MyProfile } from '@kv/actors';
import type { Client } from '@kv/kernel';
import { useSyncExternalStore } from 'react';

let current: MyProfile | null = null;
const listeners = new Set<() => void>();
/** How many times the profile was forgotten; an answer asked for before is out of date. */
let forgets = 0;
export const profileEpoch = () => forgets;

export function myProfile(): MyProfile | null {
  return current;
}

export function setMyProfile(next: MyProfile | null): void {
  current = next;
  for (const listener of listeners) listener();
}

/** Forgets the profile: when its account signs out, or another signs in. */
export function clearMyProfile(): void {
  forgets += 1;
  setMyProfile(null);
}

/** Reads the profile from the server into the store. Returns the error code, if any. */
export async function loadMyProfile(client: Client): Promise<string | null> {
  const epoch = forgets;
  const res = await getMyProfile(client);
  if (epoch !== forgets) return null;
  if (!res.ok) return res.code;
  setMyProfile(res.value);
  return null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMyProfile(): MyProfile | null {
  return useSyncExternalStore(subscribe, myProfile, myProfile);
}
