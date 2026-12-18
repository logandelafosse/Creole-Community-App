import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Composer } from '@/compose/Composer';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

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

function fakeClient({
  actors = [ME],
  handlers = {},
}: {
  actors?: unknown[];
  handlers?: Record<string, Handler>;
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
  const client = { rpc, view } as unknown as Client;
  const posts = () => rpc.mock.calls.filter(([name]) => name === 'create_post');
  return { client, rpc, posts };
}

async function open(client: Client | null) {
  const onDone = jest.fn();
  const onCancel = jest.fn();
  const view = await render(<Composer client={client} onDone={onDone} onCancel={onCancel} />);
  if (client) await screen.findByRole('radio', { name: 'Everyone' });
  return { view, onDone, onCancel };
}

const write = (text: string) => fireEvent.changeText(screen.getByLabelText('Your post'), text);
const send = () => fireEvent.press(screen.getByRole('button', { name: 'Post' }));
const checked = (name: string) =>
  screen.getByRole('radio', { name }).props.accessibilityState.checked;

describe('composer', () => {
  test('shows the title the device test expects, and the post form', async () => {
    const { client } = fakeClient();
    await open(client);
    expect(screen.getByText('New post')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'New post' })).toBeTruthy();
  });

  test('sends one createPost call with the text, the group, the language and me', async () => {
    const { client, posts } = fakeClient();
    const { onDone } = await open(client);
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
    const { onDone } = await open(client);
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

  test('Cancel waits while posting, and a closed composer does not navigate', async () => {
    let finish: () => void = () => undefined;
    const { client } = fakeClient({
      handlers: {
        create_post: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok([{ post_id: 'new', state: 'published', reason: null }]));
          }),
      },
    });
    const { onDone, onCancel, view } = await open(client);
    await write('Leaving early');
    await send();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(cancel);
    expect(onCancel).not.toHaveBeenCalled();
    await view.unmount();
    await act(async () => finish());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalledWith({ id: 'new', state: 'published', reason: null }, false);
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
    await render(<Composer client={client} onDone={jest.fn()} onCancel={jest.fn()} />);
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
    const { client } = fakeClient({ actors: [ME, PAGE] });
    const { view } = await open(client);
    const tree = view.toJSON();
    expect(unlabeledControls(tree)).toEqual([]);
    expect(smallTouchTargets(tree)).toEqual([]);
  });
});
