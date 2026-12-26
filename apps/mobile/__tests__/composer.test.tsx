import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Composer } from '@/compose/Composer';
import { composeStore, forgetCompose, type ComposeDraft } from '@/compose/draft';
import { PREVIEW_WAIT_MS } from '@/compose/useLinkPreview';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';

const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('@kv/media/native', () => ({
  pickPhoto: (purpose: string) => mockPick(purpose),
  uploadFromDevice: (_client: unknown, uri: string, purpose: string) => mockUpload(uri, purpose),
}));

type Handler = (args: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>;

const ME = { actor_id: 'me', kind: 'member', name: 'Ada', avatar_media_id: null };
const PAGE = { actor_id: 'page1', kind: 'page', name: 'Parish Hall', avatar_media_id: null };
const group = (id: string, name: string, visibility = 'public') => ({
  group_id: id,
  name,
  photo_media_id: null,
  visibility,
  my_role: 'member',
});
const ACCOUNT = 'acct-me';

function fakeClient({
  actors = [ME],
  handlers = {},
  invoke = async () => err('unreachable'),
}: {
  actors?: unknown[];
  handlers?: Record<string, Handler>;
  invoke?: (name: string, body: Record<string, unknown>) => Promise<Result<unknown>>;
} = {}) {
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    const all: Record<string, Handler> = {
      postable_groups: () =>
        ok([group('g1', 'Bayou Walkers'), group('g2', 'Night Owls', 'private')]),
      create_post: () => ok([{ post_id: 'new', state: 'published', reason: null }]),
      ...handlers,
    };
    return all[name]?.(args) ?? err('not_found');
  });
  const view = jest.fn(async (name: string) => (name === 'my_actors' ? ok(actors) : ok([])));
  // The account signed in on the phone; a test may switch it.
  const who = { id: ACCOUNT };
  const auth = {
    getSession: async () => ({ data: { session: { user: { id: who.id } } }, error: null }),
  };
  const client = { rpc, view, auth, invoke: jest.fn(invoke) } as unknown as Client;
  const posts = () => rpc.mock.calls.filter(([name]) => name === 'create_post');
  return { client, rpc, posts, who };
}

function memoryStorage(start: Record<string, string> = {}) {
  const data = new Map(Object.entries(start));
  return {
    data,
    storage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    },
  };
}

const draftOf = (over: Partial<ComposeDraft> & { account?: string }): string =>
  JSON.stringify({
    account: ACCOUNT,
    text: '',
    link: '',
    groupId: null,
    actingAs: null,
    language: 'en',
    photos: [],
    ...over,
  });

let background: (() => void) | null = null;
const onBackground = (listener: () => void) => {
  background = listener;
  return () => {
    background = null;
  };
};

async function open(
  client: Client | null,
  storageStart: Record<string, string> = {},
  more: { onDone?: jest.Mock; initialGroupId?: string; initialActingAs?: string } = {},
) {
  const { storage, data } = memoryStorage(storageStart);
  const onDone = more.onDone ?? jest.fn();
  const onCancel = jest.fn();
  const onUnsure = jest.fn();
  const view = await render(
    <Composer
      client={client}
      store={composeStore(storage)}
      onDone={onDone}
      onUnsure={onUnsure}
      onCancel={onCancel}
      onBackground={onBackground}
      initialGroupId={more.initialGroupId}
      initialActingAs={more.initialActingAs}
    />,
  );
  if (client) await screen.findByRole('radio', { name: 'Everyone' });
  return { view, data, storage, onDone, onCancel, onUnsure };
}

const write = (text: string) => fireEvent.changeText(screen.getByLabelText('Your post'), text);
const send = () => fireEvent.press(screen.getByRole('button', { name: 'Post' }));
const checked = (name: string) =>
  screen.getByRole('radio', { name }).props.accessibilityState.checked;
const sendDisabled = () =>
  screen.getByRole('button', { name: 'Post' }).props.accessibilityState?.disabled === true;
const composeKeys = (data: Map<string, string>) =>
  [...data.keys()].filter((k) => k.startsWith('kv.compose'));
const saveNow = async (data: Map<string, string>) => {
  await act(async () => background?.());
  return JSON.parse(data.get('kv.compose.draft') ?? 'null') as Record<string, unknown> | null;
};

beforeEach(() => {
  mockPick.mockReset();
  mockUpload.mockReset();
  background = null;
});

describe('composer', () => {
  test('shows the title the device test expects, and the post form', async () => {
    const { client } = fakeClient();
    await open(client);
    expect(screen.getByText('New post')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'New post' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add photos' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a link' })).toBeTruthy();
  });

  test('sends one createPost call with the text, the group, the language and me', async () => {
    const { client, posts } = fakeClient();
    const { onDone, data } = await open(client);
    await write('  The dance starts at seven.  ');
    await fireEvent.press(screen.getByRole('radio', { name: 'Night Owls (private)' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'French' }));
    await send();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts()).toEqual([
      [
        'create_post',
        {
          acting_as: 'me',
          content_language: 'fr',
          text: 'The dance starts at seven.',
          group: 'g2',
        },
      ],
    ]);
    expect(onDone).toHaveBeenCalledWith({ id: 'new', state: 'published', reason: null }, true);
    // The language is kept for next time, and the sent draft is forgotten.
    expect(JSON.parse(data.get('kv.compose.language')!)).toEqual({
      account: ACCOUNT,
      language: 'fr',
    });
    expect(data.has('kv.compose.draft')).toBe(false);
  });

  describe('validation', () => {
    test('an empty post says what is missing and sends nothing', async () => {
      const { client, posts } = fakeClient();
      const { onDone } = await open(client);
      await write('   ');
      await send();
      expect(await screen.findByText('Write something, or add a photo or a link.')).toBeTruthy();
      expect(posts()).toHaveLength(0);
      expect(onDone).not.toHaveBeenCalled();
    });

    test('text over the limit is refused before sending', async () => {
      const { client, posts } = fakeClient();
      await open(client);
      await write('a'.repeat(5001));
      await send();
      expect(
        await screen.findByText('Posts can be up to 5000 characters. Shorten it and try again.'),
      ).toBeTruthy();
      expect(posts()).toHaveLength(0);
    });

    test('more photos than a post holds are refused, and none is uploaded', async () => {
      const { client, posts } = fakeClient();
      const photos = [1, 2, 3, 4, 5].map((n) => ({ uri: `file:///${n}.jpg` }));
      await open(client, { 'kv.compose.draft': draftOf({ photos }) });
      await screen.findByLabelText('Photo 5');
      expect(screen.getByRole('button', { name: 'Add photos' }).props.accessibilityState).toEqual({
        disabled: true,
      });
      await send();
      expect(
        await screen.findByText('A post can have up to 4 photos. Remove some and try again.'),
      ).toBeTruthy();
      expect(mockUpload).not.toHaveBeenCalled();
      expect(posts()).toHaveLength(0);
    });

    test('a link must be a full web address', async () => {
      const { client, posts } = fakeClient();
      await open(client);
      await fireEvent.press(screen.getByRole('button', { name: 'Add a link' }));
      await fireEvent.changeText(screen.getByLabelText('Link'), 'example.com');
      await send();
      expect(
        await screen.findByText('Enter a web address starting with http:// or https://.'),
      ).toBeTruthy();
      expect(posts()).toHaveLength(0);
    });
  });

  test('a post can be sent in Spanish, which is kept for next time', async () => {
    const { client, posts } = fakeClient();
    const { onDone, data } = await open(client);
    await write('Dance on Saturday.');
    await fireEvent.press(screen.getByRole('radio', { name: 'Spanish' }));
    await send();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts()).toEqual([
      ['create_post', { acting_as: 'me', content_language: 'es', text: 'Dance on Saturday.' }],
    ]);
    expect(JSON.parse(data.get('kv.compose.language')!)).toEqual({
      account: ACCOUNT,
      language: 'es',
    });
  });

  test('the language starts as the one used last', async () => {
    const { client } = fakeClient();
    await open(client, {
      'kv.compose.language': JSON.stringify({ account: ACCOUNT, language: 'lou' }),
    });
    await waitFor(() => expect(checked('Kouri-Vini')).toBe(true));
    expect(checked('English')).toBe(false);
  });

  test('group choices are Everyone and the groups I may post in', async () => {
    const { client, rpc } = fakeClient();
    await open(client);
    expect(
      screen.getAllByRole('radio', { name: /^(Everyone|Bayou Walkers|Night Owls \(private\))$/ }),
    ).toHaveLength(3);
    expect(checked('Everyone')).toBe(true);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['postable_groups']);
  });

  describe('opened from a group page', () => {
    const KEPT = 'Your saved draft still goes where you chose before.';

    test('with no saved draft, that group is chosen', async () => {
      const { client } = fakeClient();
      await open(client, {}, { initialGroupId: 'g2' });
      await waitFor(() => expect(checked('Night Owls (private)')).toBe(true));
      expect(checked('Everyone')).toBe(false);
      expect(screen.queryByText(KEPT)).toBeNull();
    });

    test('a saved draft aimed at another group keeps its group and says so', async () => {
      const { client, posts } = fakeClient();
      const { onDone } = await open(
        client,
        { 'kv.compose.draft': draftOf({ text: 'Old', groupId: 'g1' }) },
        { initialGroupId: 'g2' },
      );
      await screen.findByDisplayValue('Old');
      expect(checked('Bayou Walkers')).toBe(true);
      expect(checked('Night Owls (private)')).toBe(false);
      expect(screen.getByText(KEPT)).toBeTruthy();
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(posts()[0]?.[1]).toMatchObject({ group: 'g1' });
    });

    test('the note goes once I choose where to post, or discard the draft', async () => {
      const { client } = fakeClient();
      const draft = { 'kv.compose.draft': draftOf({ text: 'Old', groupId: 'g1' }) };
      const first = await open(client, draft, { initialGroupId: 'g2' });
      await screen.findByText(KEPT);
      await fireEvent.press(screen.getByRole('radio', { name: 'Night Owls (private)' }));
      expect(screen.queryByText(KEPT)).toBeNull();
      await first.view.unmount();

      await open(client, draft, { initialGroupId: 'g2' });
      await screen.findByText(KEPT);
      await fireEvent.press(screen.getByRole('button', { name: 'Discard draft' }));
      expect(screen.queryByText(KEPT)).toBeNull();
    });

    test('a saved draft for Everyone stays with Everyone', async () => {
      const { client } = fakeClient();
      await open(
        client,
        { 'kv.compose.draft': draftOf({ text: 'Old' }) },
        { initialGroupId: 'g2' },
      );
      await screen.findByDisplayValue('Old');
      expect(checked('Everyone')).toBe(true);
      expect(checked('Night Owls (private)')).toBe(false);
      expect(screen.getByText(KEPT)).toBeTruthy();
    });

    test('a saved draft aimed at the same group needs no note', async () => {
      const { client } = fakeClient();
      await open(
        client,
        { 'kv.compose.draft': draftOf({ text: 'Old', groupId: 'g2' }) },
        { initialGroupId: 'g2' },
      );
      await screen.findByDisplayValue('Old');
      expect(checked('Night Owls (private)')).toBe(true);
      expect(screen.queryByText(KEPT)).toBeNull();
    });

    test('a saved draft with nothing written takes the group', async () => {
      const { client } = fakeClient();
      await open(
        client,
        { 'kv.compose.draft': draftOf({ groupId: 'g1' }) },
        { initialGroupId: 'g2' },
      );
      await waitFor(() => expect(checked('Night Owls (private)')).toBe(true));
      expect(screen.queryByText(KEPT)).toBeNull();
    });

    test('a group I may not post in is not chosen, says so, and Send waits', async () => {
      const { client, posts } = fakeClient();
      await open(client, {}, { initialGroupId: 'closed' });
      expect(screen.getByText("That group isn't available. Choose where to post.")).toBeTruthy();
      expect(checked('Everyone')).toBe(false);
      expect(checked('Bayou Walkers')).toBe(false);
      await write('Hello');
      expect(sendDisabled()).toBe(true);
      await send();
      expect(posts()).toHaveLength(0);
    });
  });

  test('if my groups cannot be read, only Everyone is offered', async () => {
    const { client } = fakeClient({ handlers: { postable_groups: () => err('network') } });
    await open(client);
    expect(screen.queryByRole('radio', { name: /Night Owls/ })).toBeNull();
    expect(screen.getByText(/Your groups couldn't be loaded/)).toBeTruthy();
  });

  describe('acting as', () => {
    test('no page option when I manage no page', async () => {
      const { client } = fakeClient();
      await open(client);
      expect(screen.queryByText('Post as')).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Myself' })).toBeNull();
    });

    test('a page I manage can be chosen, and the post goes as the page', async () => {
      const { client, posts } = fakeClient({ actors: [ME, PAGE] });
      const { onDone } = await open(client);
      expect(screen.getByText('Post as')).toBeTruthy();
      expect(checked('Myself')).toBe(true);
      await fireEvent.press(screen.getByRole('radio', { name: 'Parish Hall' }));
      await write('Hall is open Saturday.');
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(posts()[0]?.[1]).toMatchObject({ acting_as: 'page1' });
    });

    test('opened from a page I manage, that page is chosen', async () => {
      const { client } = fakeClient({ actors: [ME, PAGE] });
      await open(client, {}, { initialActingAs: 'page1' });
      expect(checked('Parish Hall')).toBe(true);
    });

    test('a saved draft keeps who it was written as over the page it opened from', async () => {
      const { client } = fakeClient({ actors: [ME, PAGE] });
      const saved = { 'kv.compose.draft': draftOf({ text: 'Mine', actingAs: null }) };
      await open(client, saved, { initialActingAs: 'page1' });
      expect(checked('Myself')).toBe(true);
      expect(
        screen.getByText('Your saved draft still posts as who you chose before.'),
      ).toBeTruthy();
    });

    test('an empty saved draft gives way to the page, with no notice', async () => {
      const { client } = fakeClient({ actors: [ME, PAGE] });
      const saved = { 'kv.compose.draft': draftOf({ text: '', actingAs: null }) };
      await open(client, saved, { initialActingAs: 'page1' });
      expect(checked('Parish Hall')).toBe(true);
      expect(
        screen.queryByText('Your saved draft still posts as who you chose before.'),
      ).toBeNull();
    });
  });

  describe('photos', () => {
    test('photos upload through media before the post is sent', async () => {
      const order: string[] = [];
      mockPick
        .mockResolvedValueOnce(ok('file:///a.jpg'))
        .mockResolvedValueOnce(ok('file:///b.jpg'));
      mockUpload.mockImplementation(async (uri: string) => {
        order.push(`upload ${uri}`);
        return ok(uri === 'file:///a.jpg' ? 'm1' : 'm2');
      });
      const { client, posts } = fakeClient({
        handlers: {
          create_post: () => {
            order.push('create_post');
            return ok([{ post_id: 'new', state: 'published', reason: null }]);
          },
        },
      });
      const { onDone } = await open(client);
      await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
      await screen.findByLabelText('Photo 1');
      await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
      await screen.findByLabelText('Photo 2');
      expect(screen.getByText('2 of 4 photos')).toBeTruthy();
      expect(mockUpload).not.toHaveBeenCalled();
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(mockPick).toHaveBeenCalledWith('post');
      expect(mockUpload).toHaveBeenCalledWith('file:///a.jpg', 'post');
      expect(order[order.length - 1]).toBe('create_post');
      expect(posts()[0]?.[1]).toEqual({
        acting_as: 'me',
        content_language: 'en',
        photo_ids: ['m1', 'm2'],
      });
    });

    test('a failed upload sends nothing, says why, and keeps the photo to retry', async () => {
      mockPick.mockResolvedValue(ok('file:///big.jpg'));
      mockUpload.mockResolvedValueOnce(err('too_large')).mockResolvedValueOnce(ok('m9'));
      const { client, posts } = fakeClient();
      const { onDone } = await open(client);
      await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
      await screen.findByLabelText('Photo 1');
      await send();
      expect(await screen.findByText('That photo is too large. Try a smaller one.')).toBeTruthy();
      expect(screen.getByText(/Some photos didn't upload/)).toBeTruthy();
      expect(posts()).toHaveLength(0);
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(posts()[0]?.[1]).toMatchObject({ photo_ids: ['m9'] });
    });

    test('a post refused as invalid uploads its photos again when sent again', async () => {
      mockPick.mockResolvedValue(ok('file:///a.jpg'));
      mockUpload.mockResolvedValueOnce(ok('m1')).mockResolvedValueOnce(ok('m2'));
      let refuse = true;
      const { client, posts } = fakeClient({
        handlers: {
          create_post: () =>
            refuse ? err('invalid') : ok([{ post_id: 'new', state: 'published', reason: null }]),
        },
      });
      const { onDone } = await open(client);
      await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
      await screen.findByLabelText('Photo 1');
      await send();
      await waitFor(() => expect(posts()).toHaveLength(1));
      refuse = false;
      await waitFor(() => expect(sendDisabled()).toBe(false));
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(mockUpload).toHaveBeenCalledTimes(2);
      expect(posts()[1]?.[1]).toMatchObject({ photo_ids: ['m2'] });
    });

    test('a photo can be removed', async () => {
      mockPick.mockResolvedValue(ok('file:///a.jpg'));
      const { client } = fakeClient();
      await open(client);
      await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
      await screen.findByLabelText('Photo 1');
      await fireEvent.press(screen.getByRole('button', { name: 'Remove photo 1' }));
      expect(screen.queryByLabelText('Photo 1')).toBeNull();
    });
  });

  test('the link waits while posting too', async () => {
    let finish: () => void = () => undefined;
    const { client } = fakeClient({
      handlers: {
        create_post: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok([{ post_id: 'new', state: 'published', reason: null }]));
          }),
      },
    });
    const { onDone } = await open(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a link' }));
    await fireEvent.changeText(screen.getByLabelText('Link'), 'https://example.com');
    await send();
    expect(screen.getByLabelText('Link').props.editable).toBe(false);
    await act(async () => finish());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  test('a link gets a preview card that can be removed', async () => {
    const { client, posts } = fakeClient({
      invoke: async () =>
        ok({
          preview: { title: 'Festival dates', imageUrl: null, siteName: 'Example News' },
          cached: false,
        }),
    });
    const { onDone } = await open(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a link' }));
    const field = screen.getByLabelText('Link');
    await fireEvent.changeText(field, 'https://example.com/festival');
    await fireEvent(field, 'blur');
    expect(await screen.findByText('Festival dates')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove link preview' }));
    expect(screen.queryByText('Festival dates')).toBeNull();
    expect(screen.queryByLabelText('Link')).toBeNull();
    await write('No link after all.');
    await send();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts()[0]?.[1]).not.toHaveProperty('link');
  });

  test('a slow preview for an earlier link does not replace the newer one', async () => {
    const replies: Record<string, (v: Result<unknown>) => void> = {};
    const { client } = fakeClient({
      invoke: (_name, body) =>
        new Promise((resolve) => {
          replies[body.url as string] = resolve;
        }),
    });
    await open(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a link' }));
    const field = screen.getByLabelText('Link');
    const preview = (title: string) =>
      ok({ preview: { title, imageUrl: null, siteName: 'Example' }, cached: false });
    await fireEvent.changeText(field, 'https://example.com/old');
    await fireEvent(field, 'blur');
    await fireEvent.changeText(field, 'https://example.com/new');
    await fireEvent(field, 'blur');
    await act(async () => replies['https://example.com/new']?.(preview('Newer page')));
    expect(await screen.findByText('Newer page')).toBeTruthy();
    await act(async () => replies['https://example.com/old']?.(preview('Older page')));
    expect(screen.getByText('Newer page')).toBeTruthy();
  });

  describe('Post tapped with the cursor still in the link', () => {
    const linkOf = (posts: () => unknown[][]) => (posts()[0]?.[1] as { link?: string }).link;
    async function typed(invoke: () => Promise<Result<unknown>>) {
      const made = fakeClient({ invoke });
      const opened = await open(made.client);
      await fireEvent.press(screen.getByRole('button', { name: 'Add a link' }));
      await fireEvent.changeText(screen.getByLabelText('Link'), 'https://Example.com ');
      return { ...made, ...opened };
    }
    const page = {
      preview: { title: 'Festival dates', imageUrl: null, siteName: 'Example' },
      cached: false,
      url: 'https://example.com/',
    };
    const reply = ok(page);

    test('asks for the title first, and sends the address it is kept under', async () => {
      const { client, posts, onDone } = await typed(async () => reply);
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(client.invoke).toHaveBeenCalledWith('unfurl-link', { url: 'https://Example.com' });
      expect(linkOf(posts)).toBe('https://example.com/');
    });

    test('asks once when the field is left by the same tap', async () => {
      const answer = deferred<Result<unknown>>();
      const { client, posts, onDone } = await typed(() => answer.promise);
      await fireEvent(screen.getByLabelText('Link'), 'blur');
      await send();
      expect(posts()).toHaveLength(0);
      await act(() => answer.resolve(reply));
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(client.invoke).toHaveBeenCalledTimes(1);
      expect(linkOf(posts)).toBe('https://example.com/');
    });

    test('waits a moment at most, then posts the link as typed', async () => {
      const answer = deferred<Result<unknown>>();
      const { posts, onDone } = await typed(() => answer.promise);
      jest.useFakeTimers();
      try {
        await send();
        await act(async () => jest.advanceTimersByTime(PREVIEW_WAIT_MS - 1));
        expect(posts()).toHaveLength(0);
        await act(async () => jest.advanceTimersByTime(1));
      } finally {
        jest.useRealTimers();
      }
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(linkOf(posts)).toBe('https://Example.com');
      // The late answer changes nothing.
      await act(() => answer.resolve(reply));
      expect(posts()).toHaveLength(1);
    });

    test.each([
      ['a refusal', err('rate_limited')],
      ['an address the server would refuse', ok({ ...page, url: 'not a link' })],
    ])('%s keeps the link as typed', async (_name, answer) => {
      const { posts, onDone } = await typed(async () => answer);
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(linkOf(posts)).toBe('https://Example.com');
    });

    test('nothing is posted when another account signs in during the wait', async () => {
      const answer = deferred<Result<unknown>>();
      const { posts, who, onDone } = await typed(() => answer.promise);
      await send();
      who.id = 'someone-else';
      await act(() => answer.resolve(reply));
      await waitFor(() => expect(sendDisabled()).toBe(false));
      expect(posts()).toHaveLength(0);
      expect(onDone).not.toHaveBeenCalled();
    });
  });

  test('a kept draft holds no media ids: its photos upload again when sent', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValue(ok('m1'));
    const { client } = fakeClient({ handlers: { create_post: () => err('blocked_term') } });
    const first = await open(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
    await screen.findByLabelText('Photo 1');
    await send();
    await screen.findByText(/doesn't allow/);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    const saved = await saveNow(first.data);
    expect(saved?.photos).toEqual([{ uri: 'file:///a.jpg' }]);
    await first.view.unmount();

    const again = fakeClient();
    const { onDone } = await open(again.client, { 'kv.compose.draft': JSON.stringify(saved) });
    await screen.findByLabelText('Photo 1');
    await send();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(again.posts()[0]?.[1]).toMatchObject({ photo_ids: ['m1'] });
  });

  test('Discard draft also drops the photos and the link', async () => {
    const { client } = fakeClient();
    await open(client, {
      'kv.compose.draft': draftOf({
        link: 'https://example.com/a',
        photos: [{ uri: 'file:///a.jpg' }],
      }),
    });
    await screen.findByLabelText('Photo 1');
    await fireEvent.press(screen.getByRole('button', { name: 'Discard draft' }));
    expect(screen.queryByLabelText('Photo 1')).toBeNull();
    expect(screen.queryByLabelText('Link')).toBeNull();
  });

  test('a held post is reported with its reason', async () => {
    const { client } = fakeClient({
      handlers: {
        create_post: () => ok([{ post_id: 'h1', state: 'held', reason: 'held_for_review' }]),
      },
    });
    const { onDone } = await open(client);
    await write('Hello');
    await send();
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        { id: 'h1', state: 'held', reason: 'held_for_review' },
        true,
      ),
    );
  });

  test('a rejected post keeps my draft and says why in plain words', async () => {
    const { client, posts } = fakeClient({
      handlers: { create_post: () => err('blocked_term') },
    });
    const { onDone, data } = await open(client);
    await write('Draft I want to keep');
    await send();
    expect(
      await screen.findByText(
        "That includes a word the community doesn't allow. Please change it and try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByDisplayValue('Draft I want to keep')).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => background?.());
    await waitFor(() =>
      expect(JSON.parse(data.get('kv.compose.draft') ?? '{}')).toMatchObject({
        text: 'Draft I want to keep',
      }),
    );
  });

  test('the draft is saved when the app goes to the background and restored on open', async () => {
    const { client } = fakeClient();
    const first = await open(client);
    await write('Half a thought');
    await fireEvent.press(screen.getByRole('radio', { name: 'Bayou Walkers' }));
    await act(async () => background?.());
    await waitFor(() => expect(first.data.has('kv.compose.draft')).toBe(true));
    const saved = first.data.get('kv.compose.draft')!;
    await first.view.unmount();

    await open(client, { 'kv.compose.draft': saved });
    expect(await screen.findByDisplayValue('Half a thought')).toBeTruthy();
    expect(checked('Bayou Walkers')).toBe(true);
  });

  describe('a restored draft whose choice is gone', () => {
    const GROUP_GONE = "That group isn't available. Choose where to post.";
    const PAGE_GONE = "That page isn't available. Choose who to post as.";

    test('a group I may no longer post in is kept, nothing is chosen, and Send waits', async () => {
      const { client } = fakeClient();
      const { data } = await open(client, {
        'kv.compose.draft': draftOf({ text: 'Old', groupId: 'gone' }),
      });
      await screen.findByDisplayValue('Old');
      expect(checked('Everyone')).toBe(false);
      expect(screen.getByText(GROUP_GONE)).toBeTruthy();
      expect(sendDisabled()).toBe(true);
      expect(await saveNow(data)).toMatchObject({ groupId: 'gone' });
      await fireEvent.press(screen.getByRole('radio', { name: 'Everyone' }));
      expect(screen.queryByText(GROUP_GONE)).toBeNull();
      expect(sendDisabled()).toBe(false);
    });

    test('when my groups cannot be read, the saved group is kept, not Everyone', async () => {
      const { client, posts } = fakeClient({ handlers: { postable_groups: () => err('network') } });
      const { data } = await open(client, {
        'kv.compose.draft': draftOf({ text: 'Old', groupId: 'g2' }),
      });
      await screen.findByDisplayValue('Old');
      expect(checked('Everyone')).toBe(false);
      // Not known to be gone: the groups weren't read. Only the retry is offered.
      expect(screen.queryByText(GROUP_GONE)).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(sendDisabled()).toBe(true);
      await send();
      expect(posts()).toHaveLength(0);
      expect(await saveNow(data)).toMatchObject({ groupId: 'g2' });
    });

    test('a page I no longer manage is kept, Myself is offered, and Send waits', async () => {
      const { client, posts } = fakeClient();
      const { data, onDone } = await open(client, {
        'kv.compose.draft': draftOf({ text: 'Old', actingAs: 'page-gone' }),
      });
      await screen.findByDisplayValue('Old');
      expect(checked('Myself')).toBe(false);
      expect(screen.getByText(PAGE_GONE)).toBeTruthy();
      expect(sendDisabled()).toBe(true);
      expect(await saveNow(data)).toMatchObject({ actingAs: 'page-gone' });
      await fireEvent.press(screen.getByRole('radio', { name: 'Myself' }));
      await send();
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(posts()[0]?.[1]).toMatchObject({ acting_as: 'me' });
    });
  });

  test.each(['the screen closes', 'the app goes to the background'])(
    'a saved draft is not overwritten when %s before it is shown',
    async (when) => {
      const { client } = fakeClient();
      const { storage, data } = memoryStorage({ 'kv.compose.draft': draftOf({ text: 'Old' }) });
      const store = composeStore(storage);
      let release: () => void = () => undefined;
      const read = new Promise<void>((resolve) => (release = resolve));
      const view = await render(
        <Composer
          client={client}
          store={{ ...store, loadDraft: async (who) => (await read, store.loadDraft(who)) }}
          onDone={jest.fn()}
          onUnsure={jest.fn()}
          onCancel={jest.fn()}
          onBackground={onBackground}
        />,
      );
      // The draft is read, but the screen closes before it renders.
      release();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      if (when === 'the screen closes') await view.unmount();
      else background?.();
      await store.loadDraft(ACCOUNT); // Waits for every queued write.
      expect(JSON.parse(data.get('kv.compose.draft') ?? '{}')).toMatchObject({ text: 'Old' });
    },
  );

  test("another account's draft is not restored", async () => {
    const { client } = fakeClient();
    await open(client, {
      'kv.compose.draft': draftOf({ text: 'Not mine', account: 'acct-other' }),
      'kv.compose.language': JSON.stringify({ account: 'acct-other', language: 'lou' }),
    });
    expect(screen.queryByDisplayValue('Not mine')).toBeNull();
    expect(checked('English')).toBe(true);
  });

  test('two quick presses of Post make one post', async () => {
    let finish: () => void = () => undefined;
    const { client, posts } = fakeClient({
      handlers: {
        create_post: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok([{ post_id: 'new', state: 'published', reason: null }]));
          }),
      },
    });
    const { onDone } = await open(client);
    await write('Once only');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Post' }));
      fireEvent.press(screen.getByRole('button', { name: 'Post' }));
    });
    await act(async () => finish());
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
  });

  test('Cancel works while posting, and a closed composer does not navigate', async () => {
    let finish: () => void = () => undefined;
    const { client } = fakeClient({
      handlers: {
        create_post: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok([{ post_id: 'new', state: 'published', reason: null }]));
          }),
      },
    });
    const { onDone, onCancel, view, data } = await open(client);
    await write('Leaving early');
    await send();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel.props.accessibilityState?.disabled).not.toBe(true);
    await fireEvent.press(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
    await view.unmount();
    await act(async () => finish());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalledWith({ id: 'new', state: 'published', reason: null }, false);
    await waitFor(() => expect(data.has('kv.compose.draft')).toBe(false));
  });

  test('a post refused for where or who it goes says so and reads my choices again', async () => {
    const { client, rpc } = fakeClient({ handlers: { create_post: () => err('forbidden') } });
    await open(client);
    await write('Hello');
    await send();
    expect(
      await screen.findByText(
        "You can't post there right now. Check where and who it's posted as, then try again.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(rpc.mock.calls.filter(([name]) => name === 'postable_groups')).toHaveLength(2),
    );
  });

  test('Discard draft empties the post and forgets the saved draft', async () => {
    const { client } = fakeClient();
    const { data } = await open(client, { 'kv.compose.draft': draftOf({ text: 'Old' }) });
    await screen.findByDisplayValue('Old');
    await fireEvent.press(screen.getByRole('button', { name: 'Discard draft' }));
    expect(screen.queryByDisplayValue('Old')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull();
    await waitFor(() => expect(data.has('kv.compose.draft')).toBe(false));
  });

  test('the draft is saved a moment after typing stops', async () => {
    const { client } = fakeClient();
    const { data } = await open(client);
    await write('Saved while I type');
    await waitFor(
      () =>
        expect(JSON.parse(data.get('kv.compose.draft') ?? '{}')).toMatchObject({
          text: 'Saved while I type',
        }),
      { timeout: 2500 },
    );
  });

  test('signing out forgets the draft, though the closing screen and the background save', async () => {
    const { client } = fakeClient();
    const { view, data, storage } = await open(client, {
      'kv.compose.language': JSON.stringify({ account: ACCOUNT, language: 'fr' }),
    });
    await write('Not for whoever signs in next');
    expect(await saveNow(data)).toMatchObject({ text: 'Not for whoever signs in next' });
    await act(() => forgetCompose(storage));
    await write('Still typing as the session ends');
    await act(async () => background?.());
    await view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 1100)); // The save after typing too.
    await composeStore(storage).loadDraft(ACCOUNT); // Waits for every queued write.
    expect(composeKeys(data)).toEqual([]);
  });

  test('a post is not sent when another account signed in since the composer opened', async () => {
    const { client, posts, who } = fakeClient();
    const { data, onDone } = await open(client);
    await write('Written as the first account');
    who.id = 'acct-other';
    await send();
    await waitFor(() => expect(sendDisabled()).toBe(false));
    expect(posts()).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
    expect(data.has('kv.compose.language')).toBe(false);
  });

  test('Cancel while my sign-in is checked posts nothing and keeps a newer draft', async () => {
    const { client, posts } = fakeClient();
    const { data, view, onDone } = await open(client);
    await write('First');
    let checked: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (checked = resolve));
    const auth = (client as unknown as { auth: { getSession: () => Promise<unknown> } }).auth;
    const read = auth.getSession;
    const getSession = jest.fn(async () => (await slow, read()));
    auth.getSession = getSession;
    await send();
    await waitFor(() => expect(getSession).toHaveBeenCalled());
    await view.unmount();
    data.set('kv.compose.draft', draftOf({ text: 'Second' }));
    await act(async () => checked());
    for (let i = 0; i < 20; i++) await act(async () => Promise.resolve());
    expect(posts()).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
    expect(JSON.parse(data.get('kv.compose.draft') ?? '{}')).toMatchObject({ text: 'Second' });
  });

  test('while posting, the text and every choice wait', async () => {
    let finish: () => void = () => undefined;
    const { client } = fakeClient({
      actors: [ME, PAGE],
      handlers: {
        create_post: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok([{ post_id: 'new', state: 'published', reason: null }]));
          }),
      },
    });
    const { onDone } = await open(client);
    await write('Hold still');
    await send();
    expect(screen.getByLabelText('Your post').props.editable).toBe(false);
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.props.accessibilityState).toMatchObject({ disabled: true });
    }
    await fireEvent.press(screen.getByRole('radio', { name: 'Night Owls (private)' }));
    expect(checked('Night Owls (private)')).toBe(false);
    await act(async () => finish());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  test('the form waits for who I may post as, and is not shown when that fails', async () => {
    let answer: (r: Result<unknown>) => void = () => undefined;
    const { client } = fakeClient();
    (client.view as jest.Mock).mockImplementation(
      (name: string) =>
        new Promise((resolve) => (name === 'my_actors' ? (answer = resolve) : resolve(ok([])))),
    );
    await render(
      <Composer
        client={client}
        store={composeStore(memoryStorage().storage)}
        onDone={jest.fn()}
        onUnsure={jest.fn()}
        onCancel={jest.fn()}
        onBackground={onBackground}
      />,
    );
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByLabelText('Your post')).toBeNull();
    await act(async () => answer(err('network')));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByLabelText('Your post')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Post' })).toBeNull();
  });

  test('Cancel leaves the screen', async () => {
    const { client } = fakeClient();
    const { onCancel } = await open(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  test('without a backend it says so and cannot send', async () => {
    await open(null);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
    expect(screen.queryByLabelText('Your post')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Post' })).toBeNull();
  });

  test('every control is labelled and big enough to touch', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    const { client } = fakeClient({ actors: [ME, PAGE] });
    const { view } = await open(client);
    await fireEvent.press(screen.getByRole('button', { name: 'Add photos' }));
    await screen.findByLabelText('Photo 1');
    await fireEvent.press(screen.getByRole('button', { name: 'Add a link' }));
    const tree = view.toJSON();
    expect(unlabeledControls(tree)).toEqual([]);
    expect(smallTouchTargets(tree)).toEqual([]);
  });
});
