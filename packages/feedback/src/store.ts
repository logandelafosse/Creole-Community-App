// "Your feedback" on this phone (PRD 3.9, US-FB-12): one list per account and
// one for visitors, in the device storage the session uses. Waiting items keep
// what the member wrote; a sent item keeps only its reference. The store never
// sends: it records what a send the member pressed answered.
import type { StorageAdapter } from '@kv/kernel';

import {
  isArea,
  keptScreenshots,
  type FeedbackItem,
  type SavedWhy,
  type SentItem,
  type WaitingItem,
} from './item';
import { forgetUploads } from './screenshots';
import type { SendOutcome } from './send';

/** The most sent items kept; the oldest drop off. */
export const MAX_SENT = 50;

export const feedbackItemsKey = (account: string | null) =>
  `kv.feedback.items.${account ?? 'visitor'}`;

/**
 * Who a write is for: the account (null for a visitor) and how many times this
 * device forgot feedback when it was read. A write for an owner read before a
 * sign-out is dropped, so a send that ends late can't bring a list back.
 */
export type FeedbackOwner = { account: string | null; epoch: number };

// One counter for the whole device: a sign-out drops the in-flight writes of
// every owner, not only the account that signed out. That is harmless: the
// item stays on screen and the member's next save or send writes it again.
let forgets = 0;
export const feedbackOwner = (account: string | null): FeedbackOwner => ({
  account,
  epoch: forgets,
});

/**
 * Puts every owner read so far out of date, ahead of a sign-out whose forget()
 * then passes { retired: true }. A session watcher that reads its owner during
 * the sign-out (on SIGNED_OUT) so gets one the forget leaves current.
 */
export function retireFeedbackOwners(): void {
  forgets += 1;
}

export type FeedbackStore = {
  /** Waiting items, newest saved first, then sent items, newest sent first. */
  list(account: string | null): Promise<FeedbackItem[]>;
  /** Keeps the item as waiting, replacing the one with its id. False if not kept. */
  save(owner: FeedbackOwner, item: WaitingItem, why: SavedWhy): Promise<boolean>;
  remove(owner: FeedbackOwner, id: string): Promise<boolean>;
  /**
   * Applies what a send answered: sent drops the text; others keep the item
   * waiting, but only while it is in the list (save it before the send), so a
   * send that ends after the member deleted it can't bring it back.
   */
  record(owner: FeedbackOwner, item: WaitingItem, outcome: SendOutcome): Promise<boolean>;
  /**
   * Forgets the account's list, and every write still to come for an owner read
   * before; with retired, those read before retireFeedbackOwners().
   */
  forget(account: string, opts?: { retired?: boolean }): Promise<void>;
};

const WHY: Partial<Record<SendOutcome['state'], SavedWhy>> = {
  offline: 'offline',
  limit: 'limit',
  signedOut: 'session',
};

const SAVED_WHY: readonly SavedWhy[] = ['offline', 'later', 'limit', 'session'];
const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const strOrNull = (v: unknown) => (typeof v === 'string' ? v : null);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** One stored item, or null when it is not one this version wrote. */
function readItem(v: unknown): FeedbackItem | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!isStr(o.id) || (o.kind !== 'problem' && o.kind !== 'idea') || !isStr(o.savedAt)) return null;
  const common = {
    id: o.id,
    kind: o.kind,
    area: isArea(o.area) ? o.area : null,
    crash: o.crash === true,
    savedAt: o.savedAt,
    savedWhy: SAVED_WHY.includes(o.savedWhy as SavedWhy) ? (o.savedWhy as SavedWhy) : 'later',
  } as const;
  if (o.state === 'sent') {
    return isStr(o.reference) && isStr(o.sentAt)
      ? { ...common, state: 'sent', sentAt: o.sentAt, reference: o.reference }
      : null;
  }
  if (o.state !== 'waiting' || !isStr(o.key) || typeof o.text !== 'string') return null;
  const raw = Array.isArray(o.screenshots) ? o.screenshots : [];
  const screenshots = keptScreenshots(raw, true);
  const lost =
    (isCount(o.lostScreenshots) ? o.lostScreenshots : 0) + raw.length - screenshots.length;
  return {
    ...common,
    state: 'waiting',
    key: o.key,
    admitted: o.admitted === true,
    text: o.text,
    detail: strOrNull(o.detail),
    screenshots,
    allowEmail: o.allowEmail === true,
    replyEmail: strOrNull(o.replyEmail),
    ...(lost > 0 ? { lostScreenshots: lost } : {}),
  };
}

function parse(raw: string | null): FeedbackItem[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as { items?: unknown } | null;
    return Array.isArray(v?.items) ? v.items.flatMap((i) => readItem(i) ?? []) : [];
  } catch {
    return [];
  }
}

const newest = (at: (i: FeedbackItem) => string) => (a: FeedbackItem, b: FeedbackItem) =>
  at(b).localeCompare(at(a));

function ordered(items: FeedbackItem[]): FeedbackItem[] {
  const waiting = items.filter((i) => i.state === 'waiting').sort(newest((i) => i.savedAt));
  const sent = items
    .filter((i): i is SentItem => i.state === 'sent')
    .sort(newest((i) => (i as SentItem).sentAt))
    .slice(0, MAX_SENT);
  return [...waiting, ...sent];
}

const stores = new WeakMap<StorageAdapter, FeedbackStore>();

/**
 * The feedback store over the device storage, one per storage, so the screens
 * and sign-out share one queue. Writes run one at a time, in order.
 */
export function createFeedbackStore(
  storage: StorageAdapter,
  clock: () => Date = () => new Date(),
): FeedbackStore {
  let store = stores.get(storage);
  if (!store) {
    store = makeStore(storage, clock);
    stores.set(storage, store);
  }
  return store;
}

function makeStore(storage: StorageAdapter, clock: () => Date): FeedbackStore {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };
  const load = async (account: string | null) => {
    try {
      return parse(await storage.getItem(feedbackItemsKey(account)));
    } catch {
      return [];
    }
  };
  /** Read, change and write the owner's list, unless a sign-out came between. */
  const change = (owner: FeedbackOwner, edit: (items: FeedbackItem[]) => FeedbackItem[] | null) =>
    enqueue(async () => {
      if (owner.epoch !== forgets) return false;
      const next = edit(await load(owner.account));
      if (!next) return true;
      try {
        await storage.setItem(
          feedbackItemsKey(owner.account),
          JSON.stringify({ v: 1, items: ordered(next) }),
        );
        return true;
      } catch {
        return false;
      }
    });
  const put = (items: FeedbackItem[], item: FeedbackItem) => [
    ...items.filter((i) => i.id !== item.id),
    item,
  ];
  /** `kept`: the stored copy, whose first save day stays ("Saved <day>" in the history). */
  const waiting = (
    item: WaitingItem,
    why: SavedWhy,
    admitted: boolean,
    kept: FeedbackItem | undefined,
  ): WaitingItem => {
    const screenshots = keptScreenshots(item.screenshots, true);
    // A web page's blob: screenshot not yet uploaded can't be kept: counted,
    // so Review says it was taken out rather than dropping it unseen.
    const lost = (item.lostScreenshots ?? 0) + item.screenshots.length - screenshots.length;
    const { lostScreenshots: _counted, ...rest } = item;
    return {
      ...rest,
      admitted,
      savedWhy: why,
      savedAt: kept?.savedAt ?? clock().toISOString(),
      screenshots,
      ...(lost > 0 ? { lostScreenshots: lost } : {}),
    };
  };
  /** Admitted once, admitted for good: a stale copy can't clear the stored mark. */
  const stillAdmitted = (kept: FeedbackItem | undefined, item: WaitingItem) =>
    item.admitted || (kept?.state === 'waiting' && kept.admitted);

  return {
    list: (account) => enqueue(async () => ordered(await load(account))),
    save: (owner, item, why) =>
      change(owner, (items) => {
        const kept = items.find((i) => i.id === item.id);
        return put(items, waiting(item, why, stillAdmitted(kept, item), kept));
      }),
    remove: (owner, id) => change(owner, (items) => items.filter((i) => i.id !== id)),
    record: (owner, item, outcome) =>
      change(owner, (items) => {
        const kept = items.find((i) => i.id === item.id);
        const admitted = outcome.admitted || stillAdmitted(kept, item);
        if (outcome.state === 'sent') {
          const sent: SentItem = {
            id: item.id,
            kind: item.kind,
            area: item.area,
            crash: item.crash,
            savedAt: item.savedAt,
            savedWhy: item.savedWhy,
            state: 'sent',
            sentAt: clock().toISOString(),
            reference: outcome.reference,
          };
          return put(items, sent);
        }
        // Deleted during the send (or a sent item): leave the list as it is.
        if (kept?.state !== 'waiting') return null;
        if (outcome.state === 'invalid') return put(items, { ...kept, admitted });
        // The server no longer has the uploads: the next press uploads the files again.
        const left = outcome.reupload ? forgetUploads(item).item : item;
        return put(items, waiting(left, WHY[outcome.state] ?? left.savedWhy, admitted, kept));
      }),
    forget: (account, opts) => {
      if (!opts?.retired) forgets += 1;
      return enqueue(async () => {
        try {
          await storage.removeItem(feedbackItemsKey(account));
        } catch {
          // Left behind, it is still under the account that wrote it.
        }
      });
    },
  };
}

/** Forgets the account's feedback list on this device (deliberate sign-out, FB12). */
export const forgetFeedback = (storage: StorageAdapter, account: string): Promise<void> =>
  createFeedbackStore(storage).forget(account);
