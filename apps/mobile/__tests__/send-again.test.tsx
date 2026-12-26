// Sending again after an answer was lost, and Cancel while sending: the post,
// event, group and comment forms (the chat's is in ChatThread.test.tsx).
import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';

import { deferred } from '../../../tools/jest/deferred';

import { Composer } from '@/compose/Composer';
import { composeStore, forgetCompose } from '@/compose/draft';
import { NewEvent } from '@/events/NewEvent';
import { NewGroup } from '@/groups/NewGroup';
import { usePostDetail } from '@/post/usePostDetail';

let mockIds = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `key-${++mockIds}` }));
const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('@kv/media/native', () => ({
  pickPhoto: () => mockPick(),
  uploadFromDevice: (_client: unknown, uri: string) => mockUpload(uri),
}));

type Answer = Result<unknown> | Promise<Result<unknown>>;
type Args = Record<string, unknown>;

const POSTED = ok([{ post_id: 'p1', state: 'published', reason: null }]);
const EVENT = ok([{ event_id: 'e1', post_id: 'p2', state: 'published', reason: null }]);
const DRAFT = 'kv.compose.draft';

/** A client whose create calls give `answers` in turn. */
function fakeClient(...answers: Answer[]) {
  const sent: Args[] = [];
  const reads: Record<string, Answer> = {
    postable_groups: ok([]),
    can_create_group: ok([{ allowed: true, reason: null, active_days: 40, required_days: 30 }]),
  };
  const rpc = jest.fn(async (name: string, args: Args) => {
    if (!/^(create_|add_comment)/.test(name)) return reads[name] ?? err('not_found');
    sent.push(args);
    return answers.shift() ?? err('unexpected');
  });
  const me = { actor_id: 'me', kind: 'member', name: 'Ada', avatar_media_id: null };
  const view = async () => ok([me]);
  const auth = {
    getSession: async () => ({ data: { session: { user: { id: 'acct' } } }, error: null }),
  };
  const client = { rpc, view, auth } as unknown as Client;
  return { client, sent, reads, keys: () => sent.map((a) => a.key) };
}

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const TOO_LONG = 'This is taking too long. Please try again.';

beforeEach(() => {
  mockIds = 0;
  mockPick.mockReset();
  mockUpload.mockReset();
});

describe('a post', () => {
  async function open(client: Client, storage = memory()) {
    const calls = { onDone: jest.fn(), onUnsure: jest.fn(), onCancel: jest.fn() };
    const view = await render(
      <Composer
        client={client}
        store={composeStore(storage)}
        onBackground={() => () => {}}
        {...calls}
      />,
    );
    await screen.findByRole('radio', { name: 'Everyone' });
    return { view, storage, ...calls };
  }
  const write = (text: string) => fireEvent.changeText(screen.getByLabelText('Your post'), text);

  test('sent again after a lost answer has the same key; with other words, a new one', async () => {
    const { client, keys } = fakeClient(err('timeout'), err('network'), err('timeout'), POSTED);
    const { onDone } = await open(client);
    await write('Hello');
    await press('Post');
    expect(await screen.findByText(TOO_LONG)).toBeTruthy();
    await press('Post');
    await waitFor(() => expect(keys()).toHaveLength(2));
    await write('Hello all');
    await press('Post');
    await waitFor(() => expect(keys()).toHaveLength(3));
    await press('Post');
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys()).toEqual(['key-1', 'key-1', 'key-2', 'key-2']);
  });

  test('a refusal after a lost answer keeps the key, also in the draft', async () => {
    const { client, keys } = fakeClient(err('timeout'), err('unauthenticated'), POSTED);
    const first = await open(client);
    await write('Hello');
    await press('Post');
    await screen.findByText(TOO_LONG);
    await press('Post');
    await waitFor(() => expect(keys()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText(TOO_LONG)).toBeNull());
    await first.view.unmount();
    const second = await open(client, first.storage);
    await screen.findByDisplayValue('Hello');
    await press('Post');
    await waitFor(() => expect(second.onDone).toHaveBeenCalled());
    expect(keys()).toEqual(['key-1', 'key-1', 'key-1']);
  });

  test('a refusal of the first try settles it: the next try is a new send', async () => {
    const { client, keys } = fakeClient(err('rate_limited'), POSTED);
    const { onDone } = await open(client);
    await write('Hello');
    await press('Post');
    await screen.findByText(/too many times/);
    await press('Post');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(keys()).toEqual(['key-1', 'key-2']);
  });

  test('the draft keeps the key and the uploaded photo, so a composer opened again posts once', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValueOnce(ok('media-1')).mockResolvedValue(ok('media-2'));
    const lost = deferred<Result<unknown>>();
    const { client, sent } = fakeClient(lost.promise, POSTED);
    const { storage, ...first } = await open(client);
    await write('With a photo');
    await press('Add photos');
    await screen.findByRole('button', { name: 'Remove photo 1' });
    await press('Post');
    await waitFor(() => expect(sent).toHaveLength(1));
    // Kept before any answer: the app may be closed while it waits.
    await waitFor(() =>
      expect(JSON.parse(storage.data.get(DRAFT) ?? '{}')).toMatchObject({
        text: 'With a photo',
        photos: [{ uri: 'file:///a.jpg', id: 'media-1' }],
        unanswered: { key: 'key-1' },
      }),
    );
    await press('Cancel');
    expect(first.onCancel).toHaveBeenCalled();
    await first.view.unmount();
    await act(() => lost.resolve(err('timeout')));
    expect(first.onUnsure).toHaveBeenCalledTimes(1);

    const second = await open(client, storage);
    await screen.findByDisplayValue('With a photo');
    await press('Post');
    await waitFor(() => expect(second.onDone).toHaveBeenCalled());
    expect(sent[1]).toEqual(sent[0]);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(storage.data.has(DRAFT)).toBe(false));
  });

  test('a draft that was never sent keeps no media id', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValue(ok('media-1'));
    const { client } = fakeClient(err('rate_limited'));
    const { view, storage } = await open(client);
    await press('Add photos');
    await screen.findByRole('button', { name: 'Remove photo 1' });
    await press('Post');
    await screen.findByText(/too many times/);
    await view.unmount();
    await waitFor(() =>
      expect(JSON.parse(storage.data.get(DRAFT) ?? '{}')).toMatchObject({
        photos: [{ uri: 'file:///a.jpg' }],
        unanswered: null,
      }),
    );
    expect(storage.data.get(DRAFT)).not.toContain('media-1');
  });

  test('Cancel while a post goes out: it says what became of it when the answer comes', async () => {
    const answer = deferred<Result<unknown>>();
    const { client } = fakeClient(answer.promise);
    const { view, onDone, onUnsure } = await open(client);
    await write('Hello');
    await press('Post');
    await press('Cancel');
    await view.unmount();
    await act(() => answer.resolve(POSTED));
    expect(onDone).toHaveBeenCalledWith({ id: 'p1', state: 'published', reason: null }, false);
    expect(onUnsure).not.toHaveBeenCalled();
  });

  test('an answer that comes after Cancel clears the draft that was posted, not a newer one', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValue(ok('media-1'));
    for (const newer of [null, 'Second']) {
      const answer = deferred<Result<unknown>>();
      const { client } = fakeClient(answer.promise);
      const { view, storage, onDone } = await open(client);
      await write('First');
      await press('Add photos');
      await screen.findByRole('button', { name: 'Remove photo 1' });
      await press('Post');
      await waitFor(() => expect(storage.data.get(DRAFT)).toContain('key-'));
      await press('Cancel');
      await view.unmount();
      if (newer) {
        const again = await open(client, storage);
        await screen.findByDisplayValue('First');
        await write(newer);
        await again.view.unmount();
      }
      await act(() => answer.resolve(POSTED));
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
      const kept = storage.data.get(DRAFT);
      expect(kept ? JSON.parse(kept).text : null).toBe(newer);
    }
  });

  test('Cancel while its photos go up posts nothing and keeps the draft', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    const upload = deferred<Result<string>>();
    mockUpload.mockReturnValue(upload.promise);
    const { client, sent } = fakeClient(POSTED);
    const { view, storage, onDone } = await open(client);
    await write('With a photo');
    await press('Add photos');
    await screen.findByRole('button', { name: 'Remove photo 1' });
    await press('Post');
    await press('Cancel');
    await view.unmount();
    await act(() => upload.resolve(ok('media-1')));
    expect(sent).toEqual([]);
    expect(onDone).not.toHaveBeenCalled();
    expect(JSON.parse(storage.data.get(DRAFT) ?? '{}')).toMatchObject({
      text: 'With a photo',
      photos: [{ uri: 'file:///a.jpg' }],
      unanswered: null,
    });
  });

  test.each([
    ['posted', POSTED],
    ['lost', err('timeout')],
  ] as const)(
    'a late answer (%s) after sign-out says nothing and leaves the next draft alone',
    async (_name, late) => {
      const answer = deferred<Result<unknown>>();
      const { client } = fakeClient(answer.promise);
      const { view, storage, onDone, onUnsure } = await open(client);
      await write('Mine');
      await press('Post');
      await view.unmount();
      await forgetCompose(storage);
      storage.setItem(DRAFT, 'the next account');
      await act(() => answer.resolve(late));
      expect(onDone).not.toHaveBeenCalled();
      expect(onUnsure).not.toHaveBeenCalled();
      expect(storage.data.get(DRAFT)).toBe('the next account');
    },
  );

  test('Discard draft forgets the key', async () => {
    const { client, keys } = fakeClient(err('timeout'), POSTED);
    const { onDone } = await open(client);
    await write('Hello');
    await press('Post');
    await screen.findByText(TOO_LONG);
    await press('Discard draft');
    await write('Hello');
    await press('Post');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(keys()).toEqual(['key-1', 'key-2']);
  });
});

describe('an event', () => {
  async function open(client: Client) {
    const calls = {
      onCreated: jest.fn(),
      onOpen: jest.fn(),
      onUnsure: jest.fn(),
      onCancel: jest.fn(),
    };
    const view = await render(<NewEvent client={client} {...calls} />);
    const year = new Date().getFullYear() + 1;
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Supper');
    await fireEvent.changeText(screen.getByLabelText('Date'), `${year}-03-06`);
    await fireEvent.changeText(screen.getByLabelText('Start time'), '18:00');
    await fireEvent.changeText(screen.getByLabelText('Place'), 'The hall');
    return { view, ...calls };
  }

  test('sent again after a lost answer has the same key; changed, a new one', async () => {
    const { client, sent, keys } = fakeClient(err('timeout'), err('timeout'), EVENT);
    const { onOpen } = await open(client);
    await press('Create event');
    expect(await screen.findByText(TOO_LONG)).toBeTruthy();
    await press('Create event');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Dinner');
    await press('Create event');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p2'));
    expect(keys()).toEqual(['key-1', 'key-1', 'key-2']);
  });

  test('Cancel while it is made: a lost answer is told, one after sign-out is not', async () => {
    for (const signedOut of [false, true]) {
      const answer = deferred<Result<unknown>>();
      const { client } = fakeClient(answer.promise);
      const { view, onCancel, onUnsure, onOpen } = await open(client);
      await press('Create event');
      await press('Cancel');
      expect(onCancel).toHaveBeenCalled();
      await view.unmount();
      if (signedOut) await forgetCompose(memory());
      await act(() => answer.resolve(err('network')));
      expect(onUnsure).toHaveBeenCalledTimes(signedOut ? 0 : 1);
      expect(onOpen).not.toHaveBeenCalled();
    }
  });
});

describe('a group', () => {
  async function open(client: Client) {
    const calls = { onCreated: jest.fn(), onUnsure: jest.fn(), onCancel: jest.fn() };
    const view = await render(<NewGroup client={client} {...calls} />);
    await fireEvent.changeText(await screen.findByLabelText('Group name'), 'Cooks');
    return { view, ...calls };
  }

  test('sent again after a lost answer has the same key; changed, a new one', async () => {
    const { client, keys } = fakeClient(err('timeout'), err('timeout'), ok('g1'));
    const { onCreated } = await open(client);
    await press('Create group');
    expect(await screen.findByText(TOO_LONG)).toBeTruthy();
    await press('Create group');
    await waitFor(() => expect(keys()).toHaveLength(2));
    await fireEvent.press(screen.getByRole('radio', { name: 'Private' }));
    await press('Create group');
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('g1', true));
    expect(keys()).toEqual(['key-1', 'key-1', 'key-2']);
  });

  test('Cancel while it is made: its page does not open, and a lost answer is told', async () => {
    for (const [late, made, unsure] of [
      [ok('g1'), [['g1', false]], 0],
      [err('timeout'), [], 1],
      [err('rate_limited'), [], 0],
    ] as const) {
      const answer = deferred<Result<unknown>>();
      const { client } = fakeClient(answer.promise);
      const { view, onCreated, onUnsure, onCancel } = await open(client);
      await press('Create group');
      await press('Cancel');
      expect(onCancel).toHaveBeenCalled();
      await view.unmount();
      await act(() => answer.resolve(late));
      expect(onCreated.mock.calls).toEqual(made);
      expect(onUnsure).toHaveBeenCalledTimes(unsure);
    }
  });
});

describe('a comment', () => {
  const me = { id: 'me', kind: 'member', name: 'Ada', avatarMediaId: null } as const;
  const added = ok([{ comment_id: 'c1', state: 'published', reason: null }]);

  test('sent again after a lost answer has the same key; with other words, a new one', async () => {
    const { client, keys } = fakeClient(err('timeout'), added, added);
    const { result } = await renderHook(() => usePostDetail(client, 'p1'));
    const add = (text: string) => act(async () => result.current.addComment(text, me as never));
    expect(await add('Hi')).toBe(false);
    expect(result.current.actionError).toBe('timeout');
    expect(await add('Hi')).toBe(true);
    expect(await add('Hi again')).toBe(true);
    expect(keys()).toEqual(['key-1', 'key-1', 'key-2']);
  });

  test('one that a refresh brought before the repeat was answered is counted once', async () => {
    const { client, reads } = fakeClient(err('timeout'), added);
    const row = { author_actor_id: 'me', text: 'Hi', created_at: '2026-12-10T11:00:00Z' };
    const post = (count: number) => ok([{ ...row, post_id: 'p1', comment_count: count }]);
    Object.assign(reads, { get_post: post(0), list_comments: ok([]) });
    const { result } = await renderHook(() => usePostDetail(client, 'p1'));
    const shown = () => {
      const s = result.current.state;
      return s.kind === 'ready' ? [s.post.commentCount, s.comments.map((c) => c.id)] : s.kind;
    };
    const add = () => act(async () => result.current.addComment('Hi', me as never));
    await waitFor(() => expect(shown()).toEqual([0, []]));
    expect(await add()).toBe(false);
    expect(shown()).toEqual([0, []]);
    // It was stored all the same.
    Object.assign(reads, { get_post: post(1), list_comments: ok([{ ...row, comment_id: 'c1' }]) });
    await act(() => result.current.refresh());
    expect(shown()).toEqual([1, ['c1']]);
    expect(await add()).toBe(true);
    expect(shown()).toEqual([1, ['c1']]);
  });
});
