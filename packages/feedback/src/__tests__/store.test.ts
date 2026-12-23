import {
  createFeedbackStore,
  feedbackItemsKey,
  feedbackOwner,
  forgetFeedback,
  MAX_SENT,
  newFeedback,
  retireFeedbackOwners,
  type SendOutcome,
  type WaitingItem,
} from '../index';
import { idMaker, memoryStorage } from './fakes';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

function setup() {
  const storage = memoryStorage();
  let t = Date.parse('2026-12-23T10:00:00Z');
  const clock = () => new Date((t += 1000));
  const store = createFeedbackStore(storage, clock);
  const makeId = idMaker();
  const item = (text = 'The feed is blank', extra: Partial<WaitingItem> = {}): WaitingItem => ({
    ...newFeedback({ kind: 'problem', text, area: 'home' }, makeId, new Date(0)),
    ...extra,
  });
  return { storage, store, item };
}

const sent = (reference = 'AAA-BBB'): SendOutcome => ({ state: 'sent', reference, admitted: true });

describe('the feedback store', () => {
  it('uses one key per account and one for visitors', () => {
    expect(feedbackItemsKey(A)).toBe(`kv.feedback.items.${A}`);
    expect(feedbackItemsKey(null)).toBe('kv.feedback.items.visitor');
  });

  it('keeps a waiting item with its text and the day it was saved', async () => {
    const { store, item, storage } = setup();
    const one = item();
    await expect(store.save(feedbackOwner(A), one, 'offline')).resolves.toBe(true);
    const [got] = await store.list(A);
    expect(got).toMatchObject({ id: one.id, state: 'waiting', text: 'The feed is blank' });
    expect(got?.savedWhy).toBe('offline');
    expect(got?.savedAt).toBe('2026-12-23T10:00:01.000Z');
    expect(storage.data.has(`kv.feedback.items.${A}`)).toBe(true);
  });

  it('saving the same item again replaces it', async () => {
    const { store, item } = setup();
    const one = item();
    await store.save(feedbackOwner(A), one, 'later');
    await store.save(feedbackOwner(A), { ...one, text: 'Edited' }, 'later');
    const list = await store.list(A);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ text: 'Edited' });
  });

  it('keeps the day an item was first saved when it is saved or answered again', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const one = item();
    await store.save(owner, one, 'later');
    await store.save(owner, { ...one, text: 'Edited' }, 'later');
    await store.record(owner, one, { state: 'offline', admitted: false });
    const [got] = await store.list(A);
    expect(got).toMatchObject({ text: 'The feed is blank', savedWhy: 'offline' });
    expect(got?.savedAt).toBe('2026-12-23T10:00:01.000Z');
    // Deleted, then saved again: a new first save.
    await store.remove(owner, one.id);
    await store.save(owner, one, 'later');
    expect((await store.list(A))[0]?.savedAt).not.toBe('2026-12-23T10:00:01.000Z');
  });

  it('lists waiting items, newest first, then sent items, newest first', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const [w1, w2, s1, s2] = [item('w1'), item('w2'), item('s1'), item('s2')];
    for (const i of [w1, w2, s1, s2]) await store.save(owner, i, 'later');
    await store.record(owner, s1, sent('S11-111'));
    await store.record(owner, s2, sent('S22-222'));
    const ids = (await store.list(A)).map((i) => i.id);
    expect(ids).toEqual([w2.id, w1.id, s2.id, s1.id]);
  });

  it('a sent item keeps its reference and drops the text, detail, screenshots and email', async () => {
    const { store, item, storage } = setup();
    const one = item('Private words', {
      kind: 'idea',
      detail: 'More words',
      screenshots: [{ uri: 'file:///shot.jpg', mediaId: 'm1' }],
      allowEmail: true,
      replyEmail: 'me@example.com',
    });
    await store.save(feedbackOwner(A), one, 'later');
    await store.record(feedbackOwner(A), one, sent('7KQ-4M2'));
    const [got] = await store.list(A);
    expect(got).toEqual({
      id: one.id,
      state: 'sent',
      kind: 'idea',
      area: 'home',
      crash: false,
      savedAt: expect.any(String),
      savedWhy: 'later',
      sentAt: expect.any(String),
      reference: '7KQ-4M2',
    });
    const raw = [...storage.data.values()].join('');
    for (const gone of ['Private words', 'More words', 'shot.jpg', 'me@example.com', one.key]) {
      expect(raw).not.toContain(gone);
    }
  });

  it('a send that was never saved is recorded as sent', async () => {
    const { store, item } = setup();
    const one = item();
    await store.record(feedbackOwner(A), one, sent());
    expect(await store.list(A)).toEqual([expect.objectContaining({ id: one.id, state: 'sent' })]);
  });

  it(`keeps at most ${MAX_SENT} sent items; the oldest drop`, async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const items = Array.from({ length: MAX_SENT + 2 }, (_, i) => item(`n${i}`));
    for (const i of items) await store.record(owner, i, sent());
    const waiting = item('still waiting');
    await store.save(owner, waiting, 'later');
    const list = await store.list(A);
    expect(list.filter((i) => i.state === 'sent')).toHaveLength(MAX_SENT);
    const ids = list.map((i) => i.id);
    expect(ids).not.toContain(items[0]?.id);
    expect(ids).not.toContain(items[1]?.id);
    expect(ids).toContain(items[2]?.id);
    expect(ids).toContain(waiting.id);
  });

  it('keeps each account, and visitors, apart', async () => {
    const { store, item } = setup();
    const a = item('from A');
    const b = item('from B');
    const v = item('from a visitor');
    await store.save(feedbackOwner(A), a, 'later');
    await store.save(feedbackOwner(B), b, 'later');
    await store.save(feedbackOwner(null), v, 'later');
    expect((await store.list(A)).map((i) => i.id)).toEqual([a.id]);
    expect((await store.list(B)).map((i) => i.id)).toEqual([b.id]);
    expect((await store.list(null)).map((i) => i.id)).toEqual([v.id]);
  });

  it('never keeps a blob: screenshot address', async () => {
    const { store, item, storage } = setup();
    const one = item('x', {
      screenshots: [{ uri: 'blob:http://localhost/123' }, { uri: 'file:///kept.jpg' }],
    });
    await store.save(feedbackOwner(A), one, 'later');
    const [got] = await store.list(A);
    expect(got?.state === 'waiting' && got.screenshots).toEqual([{ uri: 'file:///kept.jpg' }]);
    expect([...storage.data.values()].join('')).not.toContain('blob:');
  });

  it('stores an uploaded blob: screenshot by its media id only', async () => {
    const { store, item, storage } = setup();
    const one = item('x', { screenshots: [{ uri: 'blob:http://localhost/9', mediaId: 'm-9' }] });
    await store.save(feedbackOwner(A), one, 'later');
    expect([...storage.data.values()].join('')).not.toContain('blob:');
    const [got] = await store.list(A);
    expect(got?.state === 'waiting' && got.screenshots).toEqual([{ uri: null, mediaId: 'm-9' }]);
  });

  it('drops a blob: address found in storage', async () => {
    const { store, item, storage } = setup();
    const one = item();
    storage.data.set(
      feedbackItemsKey(A),
      JSON.stringify({ v: 1, items: [{ ...one, screenshots: [{ uri: 'blob:x' }] }] }),
    );
    const [got] = await store.list(A);
    expect(got?.state === 'waiting' && got.screenshots).toEqual([]);
  });

  it('counts a blob: screenshot dropped from the stored copy, so Review can say so', async () => {
    const { store, item } = setup();
    const one = item('x', {
      screenshots: [{ uri: 'blob:http://localhost/1' }, { uri: 'file:///kept.jpg' }],
    });
    await store.save(feedbackOwner(A), one, 'later');
    const [got] = await store.list(A);
    expect(got).toMatchObject({ screenshots: [{ uri: 'file:///kept.jpg' }], lostScreenshots: 1 });
    // Saved again from the same page, the count is not added twice.
    await store.save(feedbackOwner(A), one, 'later');
    expect(await store.list(A)).toEqual([expect.objectContaining({ lostScreenshots: 1 })]);
  });

  it('keeps the count of a stored item, and adds none when nothing was dropped', async () => {
    const { store, item } = setup();
    await store.save(feedbackOwner(A), item('x', { lostScreenshots: 2 }), 'later');
    expect(await store.list(A)).toEqual([expect.objectContaining({ lostScreenshots: 2 })]);
    await store.save(
      feedbackOwner(B),
      item('y', { screenshots: [{ uri: 'file:///b.jpg' }] }),
      'later',
    );
    const [got] = await store.list(B);
    expect(got).not.toHaveProperty('lostScreenshots');
  });

  it('a retry that asks for new uploads forgets the media ids, keeping the files', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const one = item('x', {
      screenshots: [
        { uri: 'file:///a.jpg', mediaId: 'm-1' },
        { uri: null, mediaId: 'm-2' },
      ],
    });
    await store.save(owner, one, 'later');
    await store.record(owner, one, { state: 'retry', admitted: true, reupload: true });
    expect(await store.list(A)).toEqual([
      expect.objectContaining({ screenshots: [{ uri: 'file:///a.jpg' }] }),
    ]);
  });

  it('reads nothing from a broken or foreign value', async () => {
    const { store, storage } = setup();
    storage.data.set(feedbackItemsKey(A), 'not json');
    expect(await store.list(A)).toEqual([]);
    storage.data.set(feedbackItemsKey(A), JSON.stringify({ v: 1, items: [{ id: 3 }, null] }));
    expect(await store.list(A)).toEqual([]);
  });

  it('removes an item', async () => {
    const { store, item } = setup();
    const [a, b] = [item('a'), item('b')];
    await store.save(feedbackOwner(A), a, 'later');
    await store.save(feedbackOwner(A), b, 'later');
    await store.remove(feedbackOwner(A), a.id);
    expect((await store.list(A)).map((i) => i.id)).toEqual([b.id]);
  });

  it('records how each answer leaves the item', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const cases: [SendOutcome, string][] = [
      [{ state: 'offline', admitted: false }, 'offline'],
      [{ state: 'limit', admitted: true }, 'limit'],
      [{ state: 'signedOut', admitted: true }, 'session'],
      [{ state: 'retry', admitted: true }, 'later'],
      [{ state: 'off', admitted: true }, 'later'],
    ];
    for (const [outcome, why] of cases) {
      const one = item(outcome.state);
      await store.save(owner, one, 'later');
      await store.record(owner, one, outcome);
      const got = (await store.list(A)).find((i) => i.id === one.id);
      expect(got).toMatchObject({ state: 'waiting', savedWhy: why, admitted: outcome.admitted });
    }
  });

  it('an invalid answer adds nothing, but marks a kept item admitted', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const fresh = item('fresh');
    await store.record(owner, fresh, { state: 'invalid', admitted: true });
    expect(await store.list(A)).toEqual([]);
    const kept = item('kept');
    await store.save(owner, kept, 'later');
    await store.record(owner, kept, { state: 'invalid', admitted: true });
    expect(await store.list(A)).toEqual([expect.objectContaining({ admitted: true })]);
  });

  it('once admitted, an item stays admitted', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const one = item();
    await store.save(owner, one, 'later');
    await store.record(owner, one, { state: 'retry', admitted: true });
    await store.record(owner, { ...one, admitted: false }, { state: 'offline', admitted: false });
    expect(await store.list(A)).toEqual([expect.objectContaining({ admitted: true })]);
  });

  it('a save from a stale copy keeps the stored admitted mark', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const one = item();
    await store.save(owner, one, 'later');
    await store.record(owner, one, { state: 'retry', admitted: true });
    await store.save(owner, { ...one, admitted: false, text: 'Edited' }, 'later');
    expect(await store.list(A)).toEqual([
      expect.objectContaining({ text: 'Edited', admitted: true }),
    ]);
  });

  it('a send that ends after the member deleted the item leaves it deleted', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const one = item();
    await store.save(owner, one, 'later');
    await store.remove(owner, one.id);
    await expect(store.record(owner, one, { state: 'retry', admitted: true })).resolves.toBe(true);
    await store.record(owner, one, { state: 'offline', admitted: true });
    expect(await store.list(A)).toEqual([]);
  });

  describe('forgetting at sign-out', () => {
    it("forgets that account's list only", async () => {
      const { store, item, storage } = setup();
      await store.save(feedbackOwner(A), item('a'), 'later');
      await store.save(feedbackOwner(B), item('b'), 'later');
      await forgetFeedback(storage, A);
      expect(await store.list(A)).toEqual([]);
      expect(await store.list(B)).toHaveLength(1);
    });

    it('drops a write from before the sign-out that lands after it', async () => {
      const { store, item, storage } = setup();
      const owner = feedbackOwner(A);
      await forgetFeedback(storage, A);
      await expect(
        store.record(owner, item('late'), { state: 'retry', admitted: true }),
      ).resolves.toBe(false);
      expect(await store.list(A)).toEqual([]);
      await expect(store.save(feedbackOwner(A), item('new'), 'later')).resolves.toBe(true);
      expect(await store.list(A)).toHaveLength(1);
    });

    it('retired ahead of the sign-out: owners read before go out of date, one read after stays current', async () => {
      const { store, item } = setup();
      const before = feedbackOwner(A);
      retireFeedbackOwners();
      const during = feedbackOwner(null);
      await store.forget(A, { retired: true });
      await expect(store.save(before, item('late'), 'later')).resolves.toBe(false);
      await expect(store.save(during, item('visitor'), 'later')).resolves.toBe(true);
      expect(await store.list(A)).toEqual([]);
    });

    it('shares one queue with the store for the same storage', async () => {
      const { storage, item } = setup();
      const store = createFeedbackStore(storage);
      const saving = store.save(feedbackOwner(A), item(), 'later');
      const forgetting = forgetFeedback(storage, A);
      await Promise.all([saving, forgetting]);
      expect(await store.list(A)).toEqual([]);
    });
  });

  it('reports a write the storage refused', async () => {
    const { storage, item } = setup();
    storage.setItem = async () => {
      throw new Error('full');
    };
    const store = createFeedbackStore(storage);
    await expect(store.save(feedbackOwner(A), item(), 'later')).resolves.toBe(false);
  });

  it('serialises writes so none is lost', async () => {
    const { store, item } = setup();
    const owner = feedbackOwner(A);
    const items = Array.from({ length: 5 }, (_, i) => item(`p${i}`));
    await Promise.all(items.map((i) => store.save(owner, i, 'later')));
    expect(await store.list(A)).toHaveLength(5);
  });
});
