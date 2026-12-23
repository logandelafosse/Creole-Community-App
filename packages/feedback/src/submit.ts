// The press of "Send to the team" (or "Try again"), and nothing else, calls
// this: it keeps the item on the phone as waiting, sends it once, and records
// what came back, so an item is never only in memory while it is sent (PRD 3.9).
import type { Client } from '@kv/kernel';

import type { FeedbackEnv, WaitingItem } from './item';
import { sendFeedback, type SendOutcome, type SendTimer } from './send';
import type { FeedbackOwner, FeedbackStore } from './store';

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
