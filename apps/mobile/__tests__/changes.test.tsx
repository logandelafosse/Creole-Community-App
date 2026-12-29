// What I do on one screen shows in the lists on others at once: whom I block or
// mute, my likes, and how many comments a post has.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { measureParentSize } from '@shopify/flash-list/dist/recyclerview/utils/measureLayout';
import {
  act,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react-native';
import { Fragment, type ReactNode } from 'react';

import { FollowsView } from '@/actor/FollowsView';
import { ProfileView } from '@/actor/ProfileView';
import {
  announceLike,
  clearChanges,
  hidingChanged,
  hidingRead,
  moment,
  useHiddenPeople,
} from '@/changes';
import { HomeFeed } from '@/feed/HomeFeed';
import { GroupMembers } from '@/groups/GroupMembers';
import { PostDetail } from '@/post/PostDetail';
import { setMyProfile } from '@/profile/store';
import { BlockedView } from '@/settings/BlockedView';
import { MutedView } from '@/settings/MutedView';

import { deferred } from '../../../tools/jest/deferred';

configure({ defaultIncludeHiddenElements: true });

const person = (id: string, name: string) => ({
  actor_id: id,
  kind: 'member',
  name,
  avatar_media_id: null,
});
const post = (id: string, author: string, over: Record<string, unknown> = {}) => ({
  post_id: id,
  author_actor_id: author,
  author_kind: 'member',
  author_name: author,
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
  comment_count: 2,
  reaction_counts: { like: 3 },
  my_reaction: null,
  unavailable: null,
  shareable: true,
  next_cursor: null,
  ...over,
});
const comment = (id: string, author: string) => ({
  comment_id: id,
  author_actor_id: author,
  author_kind: 'member',
  author_name: author,
  author_avatar_media_id: null,
  text: `Comment ${id}`,
  state: 'published',
  created_at: '2026-12-10T11:30:00Z',
  mine: false,
  reaction_counts: {},
  my_reaction: null,
});

type Handler = (args: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const all: Record<string, Handler> = {
    get_timeline: (a) => ok(a.kind === 'everyone' ? [post('p1', 'rosa'), post('p2', 'jules')] : []),
    get_post: () => ok([post('p2', 'jules')]),
    list_comments: () => ok([comment('c1', 'rosa'), comment('c2', 'jules')]),
    follow_counts: () => ok([{ followers: 0, following: 0 }]),
    relationship: () =>
      ok([
        { following: false, followed_by: false, blocking: false, muting: false, can_mute: true },
      ]),
    actor_groups: () => ok([]),
    list_conversations: () => ok([]),
    block: () => ok(null),
    unblock: () => ok(null),
    mute: () => ok(null),
    unmute: () => ok(null),
    react: () => ok(null),
    ...handlers,
  };
  const rpc = jest.fn(
    async (name: string, args: Record<string, unknown>) => all[name]?.(args) ?? err('not_found'),
  );
  const view = jest.fn(async (name: string) =>
    ok(
      name === 'my_actors'
        ? [person('me', 'Ada')]
        : name === 'actor_view'
          ? [{ ...person('rosa', 'Rosa'), languages: [] }]
          : [],
    ),
  );
  return { client: { rpc, view } as unknown as Client, rpc };
}

const fn = jest.fn;
const home = (client: Client) => (
  <HomeFeed
    client={client}
    onCompose={fn()}
    onOpenPost={fn()}
    onOpenAuthor={fn()}
    onFindPeople={fn()}
    onEvents={fn()}
  />
);
const profile = (client: Client) => (
  <ProfileView
    client={client}
    actorId="rosa"
    onFollowers={fn()}
    onFollowing={fn()}
    onEdit={fn()}
    onOpenPost={fn()}
    onOpenGroup={fn()}
    onMessage={fn()}
  />
);
const detail = (client: Client) => (
  <PostDetail
    client={client}
    postId="p2"
    onBack={fn()}
    onOpenAuthor={fn()}
    onDeleted={fn()}
    onEditEvent={fn()}
  />
);
const show = (ui: ReactNode) =>
  render(
    <>
      {ui}
      <PortalHost />
    </>,
  );
/** Block or mute Rosa from her open profile. */
async function pick(what: 'block' | 'mute') {
  await fireEvent.press(await screen.findByTestId('profile-more'));
  await fireEvent.press(await screen.findByTestId(`actor-menu-${what}`));
  await fireEvent.press(await screen.findByTestId(`actor-menu-${what}-confirm`));
}
const hide = (now: { blocking?: boolean; muting?: boolean }, id = 'rosa') =>
  act(async () => hidingChanged(id, now, moment()));

const size = jest.mocked(measureParentSize).getMockImplementation()!;
beforeEach(() => {
  jest.mocked(measureParentSize).mockImplementation(size);
  clearChanges();
  setMyProfile({
    actorId: 'me',
    displayName: 'Ada',
    avatarMediaId: null,
    bio: null,
    place: null,
    languages: [],
    kvLevel: null,
    professions: [],
    setupDone: true,
  });
});

describe('someone I block or mute', () => {
  test.each(['block', 'mute'] as const)('leaves the open Home list after %s', async (what) => {
    const { client, rpc } = fakeClient();
    await show([
      <Fragment key="h">{home(client)}</Fragment>,
      <Fragment key="p">{profile(client)}</Fragment>,
    ]);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    await pick(what);
    await waitFor(() => expect(screen.queryByText('Post p1')).toBeNull());
    expect(screen.getByText('Post p2')).toBeTruthy();
    // Dropped here, not by reading the list again.
    expect(
      rpc.mock.calls.filter(([n, a]) => n === 'get_timeline' && a.kind === 'everyone'),
    ).toHaveLength(1);
  });

  test('stays when the server refuses', async () => {
    const { client } = fakeClient({ block: () => err('network') });
    await show([
      <Fragment key="h">{home(client)}</Fragment>,
      <Fragment key="p">{profile(client)}</Fragment>,
    ]);
    await screen.findByText('Post p1');
    await pick('block');
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(screen.getByText('Post p1')).toBeTruthy();
  });

  test('when all that was loaded was theirs, Home reads the next page', async () => {
    const { client } = fakeClient({
      get_timeline: (a) =>
        ok(a.cursor ? [post('p9', 'jules')] : [post('p1', 'rosa', { next_cursor: 'more' })]),
    });
    await show(home(client));
    await screen.findByText('Post p1');
    await hide({ blocking: true });
    expect(await screen.findByText('Post p9')).toBeTruthy();
    expect(screen.queryByText('Post p1')).toBeNull();
  });

  test('when a refresh from before the block brings only theirs, Home still reads the next page', async () => {
    const late = deferred<Result<unknown>>();
    const theirs = ok([post('p1', 'rosa', { next_cursor: 'more' })]);
    const first: (Result<unknown> | Promise<Result<unknown>>)[] = [theirs, late.promise];
    const { client, rpc } = fakeClient({
      get_timeline: (a) => (a.cursor ? ok([post('p9', 'jules')]) : first.shift()!),
    });
    // Under another screen the list has no size, so it never says its end was reached.
    jest.mocked(measureParentSize).mockReturnValue({ width: 0, height: 0 });
    await show(home(client));
    await waitFor(() => expect(screen.getByTestId('home-feed').props.refreshControl).toBeTruthy());
    await act(async () => {
      screen.getByTestId('home-feed').props.refreshControl.props.onRefresh();
    });
    await hide({ blocking: true });
    await act(() => late.resolve(theirs));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('get_timeline', { kind: 'everyone', cursor: 'more' }),
    );
  });

  test('blocking reads the conversation list again', async () => {
    const { client, rpc } = fakeClient();
    await show(profile(client));
    await screen.findByTestId('profile-more');
    const reads = () => rpc.mock.calls.filter(([n]) => n === 'list_conversations').length;
    const before = reads();
    await pick('block');
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  test('leaves a post’s comments and its count, and a post of theirs is gone', async () => {
    const { client } = fakeClient();
    await show(detail(client));
    expect(await screen.findByText('Comment c1')).toBeTruthy();
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('2');
    await hide({ muting: true });
    expect(screen.queryByText('Comment c1')).toBeNull();
    expect(screen.getByText('Comment c2')).toBeTruthy();
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('1');
    await hide({ blocking: true }, 'jules');
    expect(screen.queryByText('Post p2')).toBeNull();
    expect(screen.getByText("This post isn't available")).toBeTruthy();
  });

  test('leaves a group’s members and a follow list', async () => {
    const rows = [person('rosa', 'Rosa'), person('jules', 'Jules')];
    const { client } = fakeClient({
      group_members: () =>
        ok(rows.map((r) => ({ ...r, hidden: false, role: 'member', joined_at: '2026-12-01Z' }))),
      followers: () => ok(rows.map((r) => ({ ...r, followed_at: '2026-12-01Z' }))),
    });
    await show([
      <GroupMembers key="g" client={client} groupId="g1" onOpenAuthor={fn()} />,
      <FollowsView key="f" client={client} actorId="me" list="followers" onOpen={fn()} />,
    ]);
    await waitFor(() => expect(screen.getAllByText('Rosa')).toHaveLength(2));
    await hide({ blocking: true });
    expect(screen.queryByText('Rosa')).toBeNull();
    expect(screen.getAllByText('Jules')).toHaveLength(2);
  });

  test.each([
    ['unblock', 'my_blocked', 'Unblock Rosa', { blocking: true }],
    ['unmute', 'my_muted', 'Unmute Rosa', { muting: true }],
  ])('comes back after %s in Settings', async (_what, read, button, hidden) => {
    const at = { blocked_at: '2026-12-01Z', muted_at: '2026-12-01Z' };
    const { client } = fakeClient({ [read]: () => ok([{ ...person('rosa', 'Rosa'), ...at }]) });
    const Settings = read === 'my_blocked' ? BlockedView : MutedView;
    await show([<Fragment key="h">{home(client)}</Fragment>, <Settings key="s" client={client} />]);
    await screen.findByText('Post p1');
    await hide(hidden);
    expect(screen.queryByText('Post p1')).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: button }));
    expect(await screen.findByText('Post p1')).toBeTruthy();
  });

  test('an answer after I signed out hides nobody from the next account', async () => {
    const late = deferred<Result<unknown>>();
    const { client } = fakeClient({ block: () => late.promise });
    const { result } = await renderHook(() => useHiddenPeople());
    await show(profile(client));
    await pick('block');
    await act(async () => clearChanges());
    await act(() => late.resolve(ok(null)));
    expect(result.current.all.size).toBe(0);
  });

  test('signing out forgets everyone hidden', async () => {
    const { result } = await renderHook(() => useHiddenPeople());
    await hide({ blocking: true });
    await hide({ muting: true }, 'jules');
    expect([...result.current.all].sort()).toEqual(['jules', 'rosa']);
    expect([...result.current.blocked]).toEqual(['rosa']);
    await act(async () => clearChanges());
    expect(result.current.all.size).toBe(0);
  });

  test('a profile read says a block was undone elsewhere, unless it is older than the block', async () => {
    const { result } = await renderHook(() => useHiddenPeople());
    const none = { blocking: false, muting: false };
    const before = moment();
    await hide({ blocking: true });
    await act(async () => hidingRead('rosa', none, before));
    expect(result.current.all.has('rosa')).toBe(true);
    await act(async () => hidingRead('rosa', none, moment()));
    expect(result.current.all.has('rosa')).toBe(false);
  });
});

describe('counts', () => {
  const both = (client: Client) =>
    show([
      <Fragment key="h">{home(client)}</Fragment>,
      <Fragment key="d">{detail(client)}</Fragment>,
    ]);
  const liked = () =>
    screen
      .getAllByTestId('feed-item-like')
      .map((b) => b.props.accessibilityState.checked as boolean);

  test('a like on the post’s own screen shows on Home once the server has it, and so does taking it back', async () => {
    const { client } = fakeClient({ get_timeline: () => ok([post('p2', 'jules')]) });
    await both(client);
    await waitFor(() => expect(screen.getAllByText('Post p2')).toHaveLength(2));
    const last = () => screen.getAllByTestId('feed-item-like')[1]!;
    await fireEvent.press(last());
    expect(liked()).toEqual([true, true]);
    expect(screen.getAllByTestId('feed-item-likes')[0]).toHaveTextContent('4');
    await fireEvent.press(last());
    expect(liked()).toEqual([false, false]);
    expect(screen.getAllByTestId('feed-item-likes')[0]).toHaveTextContent('3');
  });

  test('a refused like, or one answered after I signed out, changes no other list', async () => {
    const late = deferred<Result<unknown>>();
    const answers = [err('network'), late.promise];
    const { client } = fakeClient({
      get_timeline: () => ok([post('p2', 'jules')]),
      react: () => answers.shift()!,
    });
    await both(client);
    await waitFor(() => expect(screen.getAllByText('Post p2')).toHaveLength(2));
    await fireEvent.press(screen.getAllByTestId('feed-item-like')[1]!);
    expect(liked()).toEqual([false, false]);
    await fireEvent.press(screen.getAllByTestId('feed-item-like')[1]!);
    await act(async () => clearChanges());
    await act(() => late.resolve(ok(null)));
    expect(liked()[0]).toBe(false);
  });

  test('a tap still being sent here is kept over a like from elsewhere', async () => {
    const late = deferred<Result<unknown>>();
    const { client } = fakeClient({
      get_timeline: () => ok([post('p2', 'jules')]),
      react: () => late.promise,
    });
    await show(home(client));
    await screen.findByText('Post p2');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await act(async () => announceLike({ type: 'post', id: 'p2', kind: null }, {}, moment()));
    expect(liked()).toEqual([true]);
    await act(() => late.resolve(ok(null)));
    expect(liked()).toEqual([true]);
  });

  test('a refused tap goes back to a like that came from elsewhere meanwhile', async () => {
    const late = deferred<Result<unknown>>();
    const { client } = fakeClient({
      get_timeline: () => ok([post('p2', 'jules')]),
      react: () => late.promise,
    });
    await show(home(client));
    await screen.findByText('Post p2');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await act(async () => announceLike({ type: 'post', id: 'p2', kind: 'like' }, {}, moment()));
    await act(() => late.resolve(err('network')));
    expect(liked()).toEqual([true]);
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('4');
  });

  test('a comment written on the post’s own screen counts on Home', async () => {
    const { client } = fakeClient({
      get_timeline: () => ok([post('p2', 'jules', { comment_count: 1 })]),
      add_comment: () => ok([{ comment_id: 'c9', state: 'published', reason: null }]),
    });
    await both(client);
    await screen.findByText('Comment c1');
    const onHome = () => screen.getAllByTestId('feed-item-comments')[0]!;
    // The post's screen read a newer count than Home had.
    await waitFor(() => expect(onHome()).toHaveTextContent('2'));
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'Bring a chair');
    await fireEvent.press(screen.getByTestId('comment-send'));
    await waitFor(() => expect(onHome()).toHaveTextContent('3'));
  });
});
