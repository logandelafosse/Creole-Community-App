import { err, ok, type Client, type Result } from '@kv/kernel';
import { setUiLanguage } from '@kv/localization';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { renderRouter, screen as routerScreen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { setPostedNotice, setUnsureNotice } from '@/compose/posted';
import { HomeFeed } from '@/feed/HomeFeed';
import { clearAvatarCache } from '@/media/avatars';
import { announcePostEdit } from '@/post/edited';
import { clearRemovedPosts, markPostRemoved } from '@/post/removed';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

// Feed items' parts are hidden from screen readers (each item speaks as one).
configure({ defaultIncludeHiddenElements: true });

const row = (id: string, over: Record<string, unknown> = {}) => ({
  post_id: id,
  author_actor_id: 'a1',
  author_kind: 'member',
  author_name: 'Ada Broussard',
  author_avatar_media_id: null,
  text: `Post ${id}`,
  photo_media_ids: [],
  link_url: null,
  group_id: null,
  content_language: 'en',
  state: 'published',
  subject_type: null,
  subject_id: null,
  subject_preview: null,
  created_at: '2026-12-10T11:00:00Z',
  edited_at: null,
  mine: false,
  comment_count: 1,
  reaction_counts: { like: 3 },
  my_reaction: null,
  next_cursor: null as string | null,
  ...over,
});

type Answer = Result<unknown> | Promise<Result<unknown>>;
type Handler = (args: Record<string, unknown>) => Answer;

function fakeClient(handlers: Record<string, Handler>) {
  const calls: [string, Record<string, unknown>][] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return handlers[name]?.(args) ?? err('not_found');
  });
  return { client: { rpc, view: async () => ok([]) } as unknown as Client, calls };
}

const nav = () => ({
  onCompose: jest.fn(),
  onOpenPost: jest.fn(),
  onOpenAuthor: jest.fn(),
  onFindPeople: jest.fn(),
  onEvents: jest.fn(),
});

// The list's host scroll view carries its end-reached and refresh handlers.
const list = () => screen.getByTestId('home-feed').props;
const shown = () => screen.getAllByTestId('feed-item').length;
const likes = () => screen.getByTestId('feed-item-likes');
const liked = () => screen.getByTestId('feed-item-like').props.accessibilityState.checked;

beforeEach(() => {
  clearAvatarCache();
  clearRemovedPosts();
});

describe('an article on Home', () => {
  // English placeholders stand in for every language's text.
  const version = (lang: string) => ({
    headline: `Placeholder headline, ${lang} version`,
    teaser: null,
    url: `https://example.com/${lang}/a`,
    image_url: null,
    published_at: '2026-12-10T10:00:00Z',
    section_name: null,
  });
  const article = (id: string, preview: Record<string, unknown>) =>
    row(id, {
      author_kind: 'page',
      author_name: 'Parish News',
      text: null,
      content_language: 'lou',
      subject_type: 'article',
      subject_id: `s-${id}`,
      subject_preview: preview,
    });
  const both = { ...version('lou'), versions: { lou: version('lou'), en: version('en') } };
  const label = (at: number) => screen.getAllByTestId('feed-item')[at]!.props.accessibilityLabel;
  const pill = (at: number) => screen.getAllByTestId('language-pill')[at]!;
  afterEach(() => act(async () => setUiLanguage('en')));

  test('shows in the app language, and changes with it without asking again', async () => {
    const { client, calls } = fakeClient({ get_timeline: () => ok([article('p1', both)]) });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText('Placeholder headline, en version')).toBeTruthy();
    expect(pill(0)).toHaveTextContent('English');
    expect(label(0)).toMatch(/in English\. .*Placeholder headline, en version/);
    expect(screen.getByTestId('feed-item').props.accessibilityLanguage).toBe('en');
    const before = calls.length;

    await act(async () => setUiLanguage('lou'));
    expect(screen.getByText('Placeholder headline, lou version')).toBeTruthy();
    expect(screen.queryByText('Placeholder headline, en version')).toBeNull();
    expect(pill(0)).toHaveTextContent(/^Kouri-Vini/);
    expect(label(0)).toMatch(/in Kouri-Vini\. .*Placeholder headline, lou version/);
    expect(screen.getByTestId('feed-item').props.accessibilityLanguage).toBe('lou');

    await act(async () => setUiLanguage('fr'));
    expect(screen.getByText('Placeholder headline, en version')).toBeTruthy();
    expect(calls).toHaveLength(before);
  });

  test('without versions, or with a preview it cannot read, shows as the server sent it', async () => {
    const { client } = fakeClient({
      get_timeline: () =>
        ok([article('p1', version('lou')), article('p2', { title: 'Old title' })]),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText('Placeholder headline, lou version')).toBeTruthy();
    expect(screen.getByText('Old title')).toBeTruthy();
    expect(pill(0)).toHaveTextContent('Kouri-Vini');
    expect(pill(1)).toHaveTextContent('Kouri-Vini');
  });
});

describe('home feed', () => {
  test('shows the greeting, the write bar and Everyone, with a page as a source item author', async () => {
    const { client, calls } = fakeClient({
      get_timeline: () =>
        ok([
          row('p1'),
          row('p2', {
            author_kind: 'page',
            author_name: 'Parish News',
            text: null,
            subject_type: 'article',
            subject_id: 's1',
            subject_preview: { title: 'Festival dates set' },
          }),
        ]),
    });
    const n = nav();
    await render(<HomeFeed client={client} {...n} />);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    expect(screen.getByText('Good to see you')).toBeTruthy();
    expect(screen.getByText('Parish News')).toBeTruthy();
    expect(screen.getByText('Festival dates set')).toBeTruthy();
    expect(calls[0]).toEqual(['get_timeline', { kind: 'everyone' }]);

    await fireEvent.press(screen.getByRole('button', { name: 'Write a post' }));
    expect(n.onCompose).toHaveBeenCalled();
    await fireEvent.press(screen.getAllByTestId('feed-item')[0]!);
    expect(n.onOpenPost).toHaveBeenCalledWith('p1');
    await fireEvent.press(screen.getAllByTestId('feed-item-author')[0]!);
    expect(n.onOpenAuthor).toHaveBeenCalledWith('a1');
    await fireEvent.press(screen.getByRole('button', { name: 'Events' }));
    expect(n.onEvents).toHaveBeenCalled();
    expectAccessible(screen.toJSON() as never);
  });

  test('Following with no follows points to the Community tab; Everyone empty offers a post', async () => {
    const { client, calls } = fakeClient({ get_timeline: () => ok([]) });
    const n = nav();
    await render(<HomeFeed client={client} {...n} />);
    expect(await screen.findByText('No posts yet')).toBeTruthy();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Write a post' })[1]!);
    expect(n.onCompose).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByRole('tab', { name: 'Following' }));
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
    expect(calls.at(-1)).toEqual(['get_timeline', { kind: 'following' }]);
    await fireEvent.press(screen.getByRole('button', { name: 'Go to Community' }));
    expect(n.onFindPeople).toHaveBeenCalled();
  });

  test('loads more at the end, and keeps the loaded items with an error row when offline', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) =>
      row(`p${i}`, i === 19 ? { next_cursor: 'c1' } : {}),
    );
    let offline = false;
    const { client, calls } = fakeClient({
      get_timeline: (args) =>
        !args.cursor
          ? ok(page1)
          : offline
            ? err('network')
            : args.cursor === 'c1'
              ? ok([row('p20', { next_cursor: 'c2' })])
              : ok([row('p21', { next_cursor: 'c3' })]),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p0');
    await act(() => list().onEndReached());
    expect(calls.at(-1)).toEqual(['get_timeline', { kind: 'everyone', cursor: 'c1' }]);

    // The next load starts after the appended page.
    offline = true;
    await act(() => list().onEndReached());
    expect(calls.at(-1)).toEqual(['get_timeline', { kind: 'everyone', cursor: 'c2' }]);
    expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
    expect(screen.getByText('Post p0')).toBeTruthy();
    expect(shown()).toBeGreaterThan(5);
    // No more loads while the error row shows; Try again asks again.
    const asked = calls.length;
    await act(() => list().onEndReached());
    expect(calls.length).toBe(asked);
    expect(screen.getByTestId('feed-more-error')).toBeTruthy();
    expect(screen.queryByTestId('feed-refresh-error')).toBeNull();
    offline = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(calls.at(-1)).toEqual(['get_timeline', { kind: 'everyone', cursor: 'c2' }]);
    await waitFor(() => expect(screen.queryByTestId('feed-more-error')).toBeNull());
    expect(screen.queryByText(/You seem to be offline/)).toBeNull();
    // The retried page was appended: the next load goes on from its cursor.
    await act(() => list().onEndReached());
    expect(calls.at(-1)).toEqual(['get_timeline', { kind: 'everyone', cursor: 'c3' }]);
  });

  test('a failed refresh keeps the items and shows the error at the top, and Try again refreshes', async () => {
    let fail = false;
    const { client, calls } = fakeClient({
      get_timeline: () => (fail ? err('network') : ok([row('p1')])),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    fail = true;
    await act(() => list().refreshControl.props.onRefresh());
    expect(await screen.findByTestId('feed-refresh-error')).toHaveTextContent(
      /You seem to be offline/,
    );
    expect(screen.queryByTestId('feed-more-error')).toBeNull();
    expect(screen.getByText('Post p1')).toBeTruthy();
    fail = false;
    const asked = calls.length;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(calls.slice(asked)).toEqual([['get_timeline', { kind: 'everyone' }]]);
    await waitFor(() => expect(screen.queryByTestId('feed-refresh-error')).toBeNull());
  });

  test('a refresh that adds posts on top does not hold the old first post in view', async () => {
    const { client } = fakeClient({ get_timeline: () => ok([row('p1')]) });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    expect(list().maintainVisibleContentPosition).toBeUndefined();
  });

  test('pull to refresh loads the first page again', async () => {
    let fresh = false;
    const { client, calls } = fakeClient({
      get_timeline: () => ok(fresh ? [row('p9'), row('p1')] : [row('p1')]),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    fresh = true;
    await act(() => list().refreshControl.props.onRefresh());
    expect(await screen.findByText('Post p9')).toBeTruthy();
    expect(calls.filter(([name]) => name === 'get_timeline')).toHaveLength(2);
    expect(calls.at(-1)).toEqual(['get_timeline', { kind: 'everyone' }]);
  });

  test('a post deleted on its own screen leaves Home at once', async () => {
    const { client } = fakeClient({ get_timeline: () => ok([row('p1'), row('p2')]) });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    await act(async () => markPostRemoved('p1'));
    expect(screen.queryByText('Post p1')).toBeNull();
    expect(screen.getByText('Post p2')).toBeTruthy();
  });

  test('a post edited on its own screen shows its new text at once', async () => {
    const { client, calls } = fakeClient({ get_timeline: () => ok([row('p1'), row('p2')]) });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    const reads = calls.length;
    await act(async () =>
      announcePostEdit('p1', {
        text: 'Post p1, corrected',
        contentLanguage: 'en',
        state: 'published',
        editedAt: '2026-12-10T12:00:00Z',
      }),
    );
    expect(screen.queryByText('Post p1')).toBeNull();
    expect(screen.getByText('Post p1, corrected')).toBeTruthy();
    expect(screen.getByText(/Edited/)).toBeTruthy();
    expect(screen.getByText('Post p2')).toBeTruthy();
    expect(calls).toHaveLength(reads);
  });

  test('the heart updates at once and goes back when the reaction fails', async () => {
    let answer: (r: Result<unknown>) => void = () => undefined;
    const { client, calls } = fakeClient({
      get_timeline: () => ok([row('p1')]),
      react: () => new Promise((resolve) => (answer = resolve)),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('4');
    expect(calls.at(-1)).toEqual(['react', { target_type: 'post', target_id: 'p1', kind: 'like' }]);
    await act(async () => answer(err('rate_limited')));
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3');
    expect(screen.getByTestId('feed-item-like').props.accessibilityState).toEqual({
      checked: false,
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/too many times/);
  });

  test('after a react, a refresh shows the server counts again', async () => {
    let likes = 3;
    const { client } = fakeClient({
      get_timeline: () => ok([row('p1', { reaction_counts: { like: likes } })]),
      react: () => ok(null),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await waitFor(() => expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('4'));
    likes = 10;
    await act(() => list().refreshControl.props.onRefresh());
    await waitFor(() => expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('10'));
    expect(screen.getByTestId('feed-item-like').props.accessibilityState).toEqual({
      checked: false,
    });
  });

  test('a second tap while the first is sending is sent after it, in order', async () => {
    const answers: ((r: Result<unknown>) => void)[] = [];
    const { client, calls } = fakeClient({
      get_timeline: () => ok([row('p1')]),
      react: () => new Promise((resolve) => answers.push(resolve)),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3');
    expect(calls.filter(([n]) => n === 'react')).toHaveLength(1);
    await act(async () => answers[0]!(ok(null)));
    expect(calls.at(-1)).toEqual(['react', { target_type: 'post', target_id: 'p1' }]);
    await act(async () => answers[1]!(ok(null)));
    expect(calls.filter(([n]) => n === 'react')).toHaveLength(2);
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3');
  });

  test('a queued tap that fails goes back to what the server last took', async () => {
    const answers: ((r: Result<unknown>) => void)[] = [];
    const { client } = fakeClient({
      get_timeline: () => ok([row('p1')]),
      react: () => new Promise((resolve) => answers.push(resolve)),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(likes()).toHaveTextContent('3');
    // The like is taken; the unlike sent after it fails.
    await act(async () => answers[0]!(ok(null)));
    await act(async () => answers[1]!(err('rate_limited')));
    expect(likes()).toHaveTextContent('4');
    expect(liked()).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent(/too many times/);
  });

  test('a send that ends after a refresh does not stand in for the fresh counts', async () => {
    const answers: ((r: Result<unknown>) => void)[] = [];
    let server = { reaction_counts: { like: 3 }, my_reaction: null as string | null };
    const { client } = fakeClient({
      get_timeline: () => ok([row('p1', server)]),
      react: () => new Promise((resolve) => answers.push(resolve)),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(likes()).toHaveTextContent('4');

    // The refresh already has my like, and others'.
    server = { reaction_counts: { like: 10 }, my_reaction: 'like' };
    await act(() => list().refreshControl.props.onRefresh());
    await waitFor(() => expect(likes()).toHaveTextContent('10'));
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(likes()).toHaveTextContent('9');

    await act(async () => answers[0]!(ok(null)));
    await act(async () => answers[1]!(err('rate_limited')));
    expect(likes()).toHaveTextContent('10');
    expect(liked()).toBe(true);
  });

  test('a pull to refresh asks again for photos that failed', async () => {
    const photo = { media_id: 'm1', purpose: 'avatar', bucket: 'media', path: 'av/m1' };
    const view = jest
      .fn()
      .mockResolvedValueOnce(err('network'))
      .mockResolvedValue(ok([photo]));
    const { client } = fakeClient({
      get_timeline: () => ok([row('p1', { author_avatar_media_id: 'm1' })]),
    });
    Object.assign(client, {
      view,
      storage: { publicUrl: (_b: string, path: string) => `https://cdn/${path}` },
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await waitFor(() => expect(view).toHaveBeenCalledTimes(1));
    await act(() => list().refreshControl.props.onRefresh());
    await waitFor(() => expect(view).toHaveBeenCalledTimes(2));
  });

  test('the reaction error goes away on refresh and on a tab change', async () => {
    const { client } = fakeClient({
      get_timeline: () => ok([row('p1')]),
      react: () => err('rate_limited'),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many times/);
    await act(() => list().refreshControl.props.onRefresh());
    expect(screen.queryByRole('alert')).toBeNull();

    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many times/);
    await fireEvent.press(screen.getByRole('tab', { name: 'Following' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a hidden author has no avatar lookup', async () => {
    const { client } = fakeClient({
      get_timeline: () =>
        ok([row('p1', { author_name: null, author_avatar_media_id: 'm9', author_hidden: true })]),
    });
    const view = jest.fn(async () => ok([]));
    (client as unknown as { view: typeof view }).view = view;
    await render(<HomeFeed client={client} {...nav()} />);
    await screen.findByText('Post p1');
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(view).not.toHaveBeenCalled();
  });

  test('a first page that fails shows the error with Try again', async () => {
    let fail = true;
    const { client } = fakeClient({
      get_timeline: () => (fail ? err('network') : ok([row('p1')])),
    });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Post p1')).toBeTruthy();
  });

  test('a post just sent loads the timeline again; a held one says why it waits', async () => {
    let page = [row('p1')];
    const { client, calls } = fakeClient({ get_timeline: () => ok(page) });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText('Post p1')).toBeTruthy();

    page = [row('mine', { mine: true, state: 'held' }), row('p1')];
    await act(async () => setPostedNotice({ id: 'mine', state: 'held', reason: 'held_term' }));
    expect(await screen.findByText('Post mine')).toBeTruthy();
    expect(calls.filter(([name]) => name === 'get_timeline')).toHaveLength(2);
    expect(
      screen.getByText(
        'Thanks. A moderator will look at this before others see it. ' +
          'Only you can see this for now. Others will see it once it has been checked.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/A moderator will look at this/)).toBeNull();

    await act(async () => setPostedNotice({ id: 'next', state: 'published', reason: null }));
    expect(await screen.findByText('Your post is up.')).toBeTruthy();
    await act(async () => setPostedNotice(null));
  });

  test('when no answer came to a post, says it may be up and loads the timeline each time', async () => {
    const { client, calls } = fakeClient({ get_timeline: () => ok([row('p1')]) });
    await render(<HomeFeed client={client} {...nav()} />);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    for (const reads of [2, 3]) {
      await act(async () => setUnsureNotice());
      expect(screen.getByText(/What you sent may already be up/)).toBeTruthy();
      expect(calls.filter(([name]) => name === 'get_timeline')).toHaveLength(reads);
    }
    await act(async () => setPostedNotice(null));
  });

  test('a build with no backend says so under the write bar', async () => {
    await render(<HomeFeed client={null} {...nav()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Write a post' })).toBeTruthy();
  });
});

test('the write bar on the Home tab opens the composer', async () => {
  const { client } = fakeClient({ get_timeline: () => ok([]) });
  jest.doMock('@/session', () => ({ getClient: () => client }));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Home = require('../app/(app)/(tabs)/home').default;
  await renderRouter(
    { '(app)/(tabs)/home': Home, '(app)/compose': () => <Text>composer</Text> },
    { initialUrl: '/home' },
  );
  await fireEvent.press(routerScreen.getAllByRole('button', { name: 'Write a post' })[0]!);
  expect(routerScreen).toHavePathname('/compose');
});
