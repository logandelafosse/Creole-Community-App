// Screenshot files of feedback that is gone from this phone (US-FB-12): an
// item deleted from "Your feedback", a draft discarded on Write, an item the
// team has, and an account's whole list when it signs out on purpose.
// Deleting them is best effort; @kv/media deletes only files in the app's own
// directories (on the web it revokes blob: URLs).
import {
  dropHeldFeedback,
  type FeedbackOwner,
  type FeedbackStore,
  type Screenshot,
} from '@kv/feedback';
import { discardPhotoFiles } from '@kv/media/native';

/** Deletes the files of these screenshots. */
export function discardScreenshots(...lists: (readonly Screenshot[] | undefined)[]): void {
  const uris = lists.flatMap((list) => (list ?? []).map((s) => s.uri));
  if (uris.some(Boolean)) discardPhotoFiles(uris);
}

/**
 * Removes item `id` from the owner's list on this phone, then the screenshot
 * files of the stored copy and of `also` (copies still on screen). False, and
 * no file deleted, when the list was not changed.
 */
export async function deleteFeedback(
  store: FeedbackStore,
  owner: FeedbackOwner,
  id: string,
  also: readonly Screenshot[] = [],
): Promise<boolean> {
  const stored = (await store.list(owner.account)).find((i) => i.id === id);
  if (!(await store.remove(owner, id))) return false;
  discardScreenshots(stored?.state === 'waiting' ? stored.screenshots : [], also);
  return true;
}

/**
 * Forgets the account's list on this phone, the item held for Review, and the
 * screenshot files of its waiting items (a deliberate sign-out). The list is
 * read in the same queue just before it goes; forget() drops the writes still
 * to come, so nothing comes back after.
 */
export async function forgetAccountFeedback(store: FeedbackStore, account: string): Promise<void> {
  dropHeldFeedback();
  const listed = store.list(account);
  const forgot = store.forget(account);
  const items = await listed;
  await forgot;
  discardScreenshots(...items.map((i) => (i.state === 'waiting' ? i.screenshots : [])));
}
