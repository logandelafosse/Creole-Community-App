import {
  createFeedbackStore,
  feedbackItemsKey,
  feedbackOwner,
  heldFeedback,
  holdFeedback,
  newFeedback,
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

/** A client signed in as `account`, whose sign-out ends the session (or fails with `error`). */
function client(account: string | null, error: unknown = null) {
  let session = account ? { user: { id: account } } : null;
  const signOut = jest.fn(async () => {
    if (!error) session = null;
    return { error };
  });
  return {
    auth: { getSession: async () => ({ data: { session } }), signOut },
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
