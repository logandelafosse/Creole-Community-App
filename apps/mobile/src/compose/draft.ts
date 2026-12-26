// What the composer keeps on this device (K53): the draft, saved while writing
// and when the app goes to the background, and read back when the composer
// opens; and the language tag of the last post sent, which new posts start
// with. Both belong to the account that wrote them: another account never gets
// them back, and signing out forgets them. Kept with the device storage the
// session uses (secure store on phones, localStorage on web).
import { isContentLanguage, type ContentLanguage } from '@kv/content';
import type { StorageAdapter, UnansweredSend } from '@kv/kernel';

/**
 * A picked photo's file on this device. Its media id is kept only while the
 * draft was sent and not answered, so that sending it again is the same post.
 * Otherwise a photo uploaded for a post that was never sent is deleted after a
 * day, so a saved draft uploads its photos again.
 */
export type DraftPhoto = { uri: string; id?: string | null };

export type ComposeDraft = {
  text: string;
  link: string;
  /** Null for Everyone. */
  groupId: string | null;
  /** Null for the member themselves. */
  actingAs: string | null;
  language: ContentLanguage;
  photos: DraftPhoto[];
  /** The draft was sent and no answer came: what was sent, and its key. */
  unanswered?: UnansweredSend | null;
};

/**
 * Who the composer writes for: the account, and composeEpoch() read before the
 * account was. Its writes are dropped once the device forgets (sign-out).
 */
export type DraftOwner = { account: string; epoch: number };

export type ComposeStore = {
  /** The account's saved draft; null when there is none or it is another account's. */
  loadDraft(account: string): Promise<ComposeDraft | null>;
  /** Saves the draft, or forgets it when nothing has been written or picked. */
  saveDraft(owner: DraftOwner, draft: ComposeDraft): Promise<void>;
  /** Forgets the draft, and any save still waiting. */
  clearDraft(): Promise<void>;
  /** Forgets the draft if it still is what was sent: one written since is kept. */
  clearSent(owner: DraftOwner, sent: ComposeDraft): Promise<void>;
  lastLanguage(account: string): Promise<ContentLanguage | null>;
  saveLanguage(owner: DraftOwner, language: ContentLanguage): Promise<void>;
  /** Forgets the draft and the last language, whoever wrote them, and every write still to come for an owner read before. */
  forget(): Promise<void>;
};

const DRAFT_KEY = 'kv.compose.draft';
const LANGUAGE_KEY = 'kv.compose.language';

export const isEmptyDraft = (d: ComposeDraft) =>
  d.text.trim() === '' && d.link.trim() === '' && d.photos.length === 0;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const idOrNull = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
// A web page's blob: address dies with the page, so it is never read back.
const keptUri = (v: unknown): v is string => typeof v === 'string' && !v.startsWith('blob:');

/** The saved value, when `account` saved it. */
function own(raw: string | null, account: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    return v && typeof v === 'object' && v.account === account ? v : null;
  } catch {
    return null;
  }
}

function parse(v: Record<string, unknown> | null): ComposeDraft | null {
  if (!v) return null;
  const photos: unknown[] = Array.isArray(v.photos) ? v.photos : [];
  const sent = v.unanswered as Partial<UnansweredSend> | null | undefined;
  const unanswered =
    typeof sent?.content === 'string' && typeof sent.key === 'string'
      ? { content: sent.content, key: sent.key }
      : null;
  return {
    text: str(v.text),
    link: str(v.link),
    groupId: idOrNull(v.groupId),
    actingAs: idOrNull(v.actingAs),
    language: isContentLanguage(v.language) ? v.language : 'en',
    photos: photos.flatMap((p) => {
      const { uri, id } = (p ?? {}) as { uri?: unknown; id?: unknown };
      return keptUri(uri) ? [{ uri, ...(unanswered ? { id: idOrNull(id) } : {}) }] : [];
    }),
    ...(unanswered ? { unanswered } : {}),
  };
}

/** What a post says and where it goes, as it reads back, to compare two drafts. */
function content(raw: string | null, account: string): string | null {
  const d = parse(own(raw, account));
  return d && JSON.stringify([d.text, d.link, d.groupId, d.actingAs, d.photos.map((p) => p.uri)]);
}

/** How many times this device forgot the composer's data; an owner read before is out of date. */
let forgets = 0;
export const composeEpoch = () => forgets;

const stores = new WeakMap<StorageAdapter, ComposeStore>();

/**
 * The composer's store over the device storage, one per storage, so the
 * screen's saves and sign-out's forget share one queue. Writes run one at a
 * time, in order, and a clear drops the saves queued before it, so a slow save
 * can't bring a sent draft back. A store that fails loses only the draft.
 */
export function composeStore(storage: StorageAdapter): ComposeStore {
  let store = stores.get(storage);
  if (!store) {
    store = makeStore(storage);
    stores.set(storage, store);
  }
  return store;
}

function makeStore(storage: StorageAdapter): ComposeStore {
  let queue: Promise<void> = Promise.resolve();
  let clears = 0;
  const run = (write: () => unknown) => {
    queue = queue.then(write).then(
      () => undefined,
      () => undefined, // Nothing to show: the draft is only a convenience.
    );
    return queue;
  };
  const read = async (key: string) => {
    await queue;
    try {
      return await storage.getItem(key);
    } catch {
      return null;
    }
  };
  const current = (owner: DraftOwner) => owner.epoch === forgets;
  const written = (owner: DraftOwner, draft: ComposeDraft) =>
    JSON.stringify({ account: owner.account, ...draft });
  return {
    loadDraft: async (account) => parse(own(await read(DRAFT_KEY), account)),
    saveDraft: (owner, draft) => {
      const queuedAt = clears;
      return run(() => {
        if (queuedAt !== clears || !current(owner)) return;
        return isEmptyDraft(draft)
          ? storage.removeItem(DRAFT_KEY)
          : storage.setItem(DRAFT_KEY, written(owner, draft));
      });
    },
    clearDraft: () => {
      clears += 1;
      return run(() => storage.removeItem(DRAFT_KEY));
    },
    clearSent: (owner, sent) =>
      run(async () => {
        const now = content(await storage.getItem(DRAFT_KEY), owner.account);
        if (!current(owner) || now !== content(written(owner, sent), owner.account)) return;
        await storage.removeItem(DRAFT_KEY);
      }),
    lastLanguage: async (account) => {
      const saved = own(await read(LANGUAGE_KEY), account)?.language;
      return isContentLanguage(saved) ? saved : null;
    },
    saveLanguage: (owner, language) =>
      run(() => {
        if (!current(owner)) return;
        return storage.setItem(LANGUAGE_KEY, JSON.stringify({ account: owner.account, language }));
      }),
    forget: () => {
      forgets += 1;
      clears += 1;
      return run(async () => {
        for (const key of [DRAFT_KEY, LANGUAGE_KEY]) {
          try {
            await storage.removeItem(key);
          } catch {
            // Left behind, it still belongs to the account that wrote it.
          }
        }
      });
    },
  };
}

/** Forgets the draft and the last language, whoever wrote them (at sign-out). */
export const forgetCompose = (storage: StorageAdapter): Promise<void> =>
  composeStore(storage).forget();
