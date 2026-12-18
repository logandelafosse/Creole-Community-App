import { composeEpoch, composeStore, forgetCompose, type ComposeDraft } from '@/compose/draft';

function memoryStorage(slowSets = false) {
  const data = new Map<string, string>();
  const pending: (() => void)[] = [];
  return {
    data,
    // Lets a test finish slow writes in its own time.
    flush: () => pending.splice(0).forEach((done) => done()),
    storage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) =>
        slowSets
          ? new Promise<void>((resolve) =>
              pending.push(() => {
                data.set(k, v);
                resolve();
              }),
            )
          : void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    },
  };
}

const owner = (account: string) => ({ account, epoch: composeEpoch() });

const draft = (over: Partial<ComposeDraft> = {}): ComposeDraft => ({
  text: 'Half a thought',
  link: '',
  groupId: null,
  actingAs: null,
  language: 'en',
  photos: [],
  ...over,
});

describe('compose store', () => {
  test('a draft saved by one account is not restored for another', async () => {
    const { storage } = memoryStorage();
    const store = composeStore(storage);
    await store.saveDraft(owner('acct-a'), draft());
    await store.saveLanguage(owner('acct-a'), 'lou');
    await expect(store.loadDraft('acct-b')).resolves.toBeNull();
    await expect(store.lastLanguage('acct-b')).resolves.toBeNull();
    await expect(store.loadDraft('acct-a')).resolves.toEqual(draft());
    await expect(store.lastLanguage('acct-a')).resolves.toBe('lou');
  });

  test('signing out forgets the draft and the language', async () => {
    const { storage, data } = memoryStorage();
    const store = composeStore(storage);
    await store.saveDraft(owner('acct-a'), draft());
    await store.saveLanguage(owner('acct-a'), 'fr');
    await forgetCompose(storage);
    expect(data.size).toBe(0);
  });

  test('writes for an account read before a forget are dropped, even when made after it', async () => {
    const { storage, data } = memoryStorage();
    const store = composeStore(storage);
    const before = owner('acct-a');
    const saving = store.saveDraft(before, draft());
    const forgetting = forgetCompose(storage);
    // The screen closing, the app going to the background, a send that ends late.
    const late = [store.saveDraft(before, draft()), store.saveLanguage(before, 'fr')];
    await Promise.all([saving, forgetting, ...late]);
    expect([...data.keys()]).toEqual([]);
    // The next account to sign in keeps its draft again, in the same store.
    expect(composeStore(storage)).toBe(store);
    await store.saveDraft(owner('acct-b'), draft());
    await expect(store.loadDraft('acct-b')).resolves.toEqual(draft());
  });

  test('a save still writing when the draft is cleared does not bring it back', async () => {
    const { storage, data, flush } = memoryStorage(true);
    const store = composeStore(storage);
    const saving = store.saveDraft(owner('acct-a'), draft());
    const later = store.saveDraft(owner('acct-a'), draft({ text: 'Queued before the clear' }));
    const clearing = store.clearDraft();
    flush();
    await Promise.all([saving, later, clearing]);
    flush();
    expect(data.has('kv.compose.draft')).toBe(false);
    await expect(store.loadDraft('acct-a')).resolves.toBeNull();
  });

  test('photos keep only their file: no media id, and no web blob address', async () => {
    const { storage } = memoryStorage();
    const store = composeStore(storage);
    await store.saveDraft(owner('acct-a'), draft({ photos: [{ uri: 'file:///a.jpg' }] }));
    storage.setItem(
      'kv.compose.draft',
      JSON.stringify({
        account: 'acct-a',
        ...draft(),
        photos: [{ uri: 'file:///a.jpg', id: 'm1' }, { uri: 'blob:https://app.example/1' }],
      }),
    );
    await expect(store.loadDraft('acct-a')).resolves.toMatchObject({
      photos: [{ uri: 'file:///a.jpg' }],
    });
  });
});
