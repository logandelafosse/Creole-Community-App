// The database client's failures, passed on when they say that the account's
// standing isn't what the app thinks. session.ts reports them here and the
// gate controller listens, so neither imports the other.
const STANDING = new Set(['rules_not_accepted', 'not_active', 'suspended']);
const listeners = new Set<(code: string) => void>();

/** Given every failed call's code by the client (session.ts). */
export function callFailed(code: string): void {
  if (!STANDING.has(code)) return;
  for (const listener of listeners) listener(code);
}

/** Calls `listener` with each refusal over the account's standing. Returns the unsubscribe. */
export function watchRefusals(listener: (code: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
