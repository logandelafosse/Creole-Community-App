import {
  createFeedbackStore,
  feedbackItemsKey,
  feedbackOwner,
  heldFeedback,
  holdFeedback,
  newFeedback,
  type FeedbackOwner,
} from '@kv/feedback';
import type { Client } from '@kv/kernel';
import { discardPhotoFiles } from '@kv/media/native';

jest.mock('@kv/notifications/native', () => ({ unregisterDevice: jest.fn(async () => undefined) }));
jest.mock('@kv/media/native', () => ({ discardPhotoFiles: jest.fn() }));
const mockData = new Map<string, string>();
const mockStorage = {
  getItem: async (k: string) => mockData.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockData.set(k, v),
  removeItem: async (k: string) => void mockData.delete(k),
};
jest.mock('@/storage', () => ({ deviceStorage: () => mockStorage }));

/* eslint-disable import/first -- loads after the mocks above */
import { endSessionHere, signOutOfApp } from '@/signOut';
/* eslint-enable import/first */

let ids = 0;
const makeId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
const store = createFeedbackStore(mockStorage);

/**
 * A client signed in as `account`, whose sign-out ends the session (or fails
 * with `error`). `clears`: the session goes even when the sign-out fails, as a
 * local sign-out does offline (auth-js removes it before asking the server).
 * `expired`: getSession can't refresh it (offline), though it is still stored.
 */
function client(
  account: string | null,
  error: unknown = null,
  opts: { clears?: boolean; expired?: boolean; onSignOut?: () => void } = {},
) {
  let session = account ? { user: { id: account } } : null;
  const signOut = jest.fn(async () => {
    if (!error || opts.clears) session = null;
    opts.onSignOut?.();
    return { error };
  });
  const getSession = async () =>
    opts.expired && session
      ? { data: { session: null }, error: { name: 'AuthRetryableFetchError' } }
      : { data: { session } };
  // auth-js's own storage, where the session is kept as JSON.
  const storage = { getItem: async () => (session ? JSON.stringify(session) : null) };
  return {
    auth: { getSession, signOut, storage, storageKey: 'sb-test-auth-token' },
  } as unknown as Client;
}

async function saveWaiting(account: string, uri: string) {
  const item = newFeedback(
    { kind: 'problem', text: 'The feed is blank', screenshots: [{ uri }] },
    makeId,
  );
  await store.save(feedbackOwner(account), item, 'offline');
  return item;
}

beforeEach(() => {
  mockData.clear();
  jest.mocked(discardPhotoFiles).mockReset();
});

test("signing out on purpose forgets this account's feedback and deletes its screenshot files", async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  await saveWaiting('a2', 'file:///shots/a2.jpg');
  holdFeedback('a1', newFeedback({ kind: 'idea', text: 'Dark map' }, makeId));

  expect(await signOutOfApp(client('a1'))).toEqual({ ok: true, value: null });

  expect(mockData.has(feedbackItemsKey('a1'))).toBe(false);
  expect(jest.mocked(discardPhotoFiles).mock.calls.flat(2)).toEqual(['file:///shots/a1.jpg']);
  expect(heldFeedback('a1')).toBeNull();
  // Another account's list on this phone stays.
  expect(await store.list('a2')).toHaveLength(1);
});

test('signing out on every phone forgets it too', async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  await signOutOfApp(client('a1'), 'global');
  expect(mockData.has(feedbackItemsKey('a1'))).toBe(false);
});

test('a sign-out that did not go through forgets nothing', async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  expect((await signOutOfApp(client('a1', new Error('offline')))).ok).toBe(false);
  expect(await store.list('a1')).toHaveLength(1);
  expect(discardPhotoFiles).not.toHaveBeenCalled();
});

test('a local sign-out that failed offline, with the session already gone, still forgets', async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  const out = await signOutOfApp(client('a1', new Error('offline'), { clears: true }));
  expect(out.ok).toBe(false);
  expect(mockData.has(feedbackItemsKey('a1'))).toBe(false);
  expect(jest.mocked(discardPhotoFiles).mock.calls.flat(2)).toEqual(['file:///shots/a1.jpg']);
});

test('an expired session read offline still names whose feedback goes', async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  await signOutOfApp(client('a1', new Error('offline'), { clears: true, expired: true }));
  expect(mockData.has(feedbackItemsKey('a1'))).toBe(false);
});

test("the held item's screenshot files go too, once each", async () => {
  const stored = await saveWaiting('a1', 'file:///shots/stored.jpg');
  // Held for Review: the stored item, edited, with a second screenshot.
  holdFeedback('a1', {
    ...stored,
    screenshots: [{ uri: 'file:///shots/stored.jpg' }, { uri: 'file:///shots/held.jpg' }],
  });
  await signOutOfApp(client('a1'));
  expect(heldFeedback('a1')).toBeNull();
  expect(jest.mocked(discardPhotoFiles).mock.calls.flat(2).sort()).toEqual([
    'file:///shots/held.jpg',
    'file:///shots/stored.jpg',
  ]);
});

test('a feedback owner read on SIGNED_OUT stays current; one read before is out of date', async () => {
  const before = feedbackOwner('a1');
  let onSignedOut: FeedbackOwner | null = null;
  await signOutOfApp(client('a1', null, { onSignOut: () => (onSignedOut = feedbackOwner(null)) }));
  const visitor = newFeedback({ kind: 'idea', text: 'Dark map' }, makeId);
  await expect(store.save(onSignedOut!, visitor, 'later')).resolves.toBe(true);
  await expect(store.save(before, visitor, 'later')).resolves.toBe(false);
  expect(await store.list('a1')).toEqual([]);
});

test('a failure to forget does not stop the sign-out', async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  jest.mocked(discardPhotoFiles).mockImplementation(() => {
    throw new Error('disk');
  });
  const signedIn = client('a1');
  expect(await signOutOfApp(signedIn)).toEqual({ ok: true, value: null });
  expect(signedIn.auth.signOut).toHaveBeenCalledTimes(1);
});

test('a session that ended (endSessionHere) keeps the list and its files', async () => {
  await saveWaiting('a1', 'file:///shots/a1.jpg');
  expect(await endSessionHere(client('a1'))).toEqual({ ok: true, value: null });
  expect(await store.list('a1')).toHaveLength(1);
  expect(discardPhotoFiles).not.toHaveBeenCalled();
});
