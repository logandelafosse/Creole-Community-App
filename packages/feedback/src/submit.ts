// The press of "Send to the team" (or "Try again"), and nothing else, calls
// this: it keeps the item on the phone as waiting, sends it once, and records
// what came back, so an item is never only in memory while it is sent (PRD 3.9).
import type { Client } from '@kv/kernel';

import type { FeedbackEnv, WaitingItem } from './item';
import { forgetUploads, uploadScreenshots, type ScreenshotUpload } from './screenshots';
import { sendFeedback, type SendOutcome, type SendTimer } from './send';
import { feedbackOwner, type FeedbackOwner, type FeedbackStore } from './store';

export async function submitFeedback(
  client: Client,
  store: FeedbackStore,
  owner: FeedbackOwner,
  item: WaitingItem,
  env: FeedbackEnv,
  timer?: SendTimer,
): Promise<SendOutcome> {
  // Not kept (the storage refused it, or a sign-out came between): nothing
  // goes out, and the screen offers the press again.
  if (!(await store.save(owner, item, item.savedWhy))) return { state: 'retry', admitted: false };
  const outcome = await sendFeedback(client, item, env, timer);
  // Recorded even when the screen has closed: the store drops it after a
  // sign-out, and the item stays waiting in every state but sent.
  await store.record(owner, item, outcome);
  return outcome;
}

export type Submitted = {
  outcome: SendOutcome;
  /** The item as it now stands on the phone: media ids so far, gone screenshots dropped. */
  item: WaitingItem;
  /** How many screenshots were dropped because their file has gone; nothing was sent then. */
  gone: number;
};

/**
 * The press of "Send to the team" for an item with screenshots (US-FB-04):
 * keeps it on the phone, uploads each screenshot not yet uploaded, keeps their
 * media ids on the waiting item, then sends. A failed upload, or a screenshot
 * whose file has gone, sends nothing: the screen shows it and offers the press
 * again (PRD 3.9).
 */
export async function submitWithScreenshots(
  client: Client,
  store: FeedbackStore,
  owner: FeedbackOwner,
  item: WaitingItem,
  env: FeedbackEnv,
  upload: ScreenshotUpload,
  timer?: SendTimer,
): Promise<Submitted> {
  const retry = (kept: WaitingItem, gone = 0): Submitted => ({
    outcome: { state: 'retry', admitted: false },
    item: kept,
    gone,
  });
  if (item.screenshots.some((s) => !s.mediaId)) {
    if (!(await store.save(owner, item, item.savedWhy))) return retry(item);
    // A sign-out while uploading: what is left stays on the phone, unsent.
    const same = () => feedbackOwner(owner.account).epoch === owner.epoch;
    const up = await uploadScreenshots(item, upload, same);
    if (up.failed || up.gone > 0) {
      await store.save(owner, up.item, up.item.savedWhy);
      return retry(up.item, up.gone);
    }
    item = up.item;
  }
  const outcome = await submitFeedback(client, store, owner, item, env, timer);
  // The uploads were removed while the item waited: the store forgot their
  // ids, and the next press uploads the files again.
  if (outcome.reupload) return { outcome, ...forgetUploads(item) };
  return { outcome, item, gone: 0 };
}
