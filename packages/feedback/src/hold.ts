// The item between the write screen and the review screen, in memory only:
// nothing here is stored or sent. It is given back only to the account that
// wrote it (null for a visitor), so another account never sees it.
import type { WaitingItem } from './item';

let held: { account: string | null; item: WaitingItem } | null = null;

export function holdFeedback(account: string | null, item: WaitingItem): void {
  held = { account, item };
}

/** The held item, when this account (null for a visitor) wrote it. */
export function heldFeedback(account: string | null): WaitingItem | null {
  return held && held.account === account ? held.item : null;
}

export function dropHeldFeedback(): void {
  held = null;
}
