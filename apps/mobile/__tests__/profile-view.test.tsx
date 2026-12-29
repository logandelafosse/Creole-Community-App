import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';

import { FollowsView } from '@/actor/FollowsView';
import { ProfileView } from '@/actor/ProfileView';
import { clearChanges } from '@/changes';
import { groupsChanged } from '@/groups/changed';
import { clearAvatarCache, useAvatarUrls } from '@/media/avatars';
import { announcePostEdit } from '@/post/edited';
import { clearRemovedPosts, markPostRemoved } from '@/post/removed';
import { setMyProfile } from '@/profile/store';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';

type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

const actorRow = {
  actor_id: 'b1',
  kind: 'member',
  name: 'Rosa',
  avatar_media_id: null,
  bio: 'Fiddle player',
  place: 'Mamou',
  languages: ['en'],
  kv_level: null,
  description: null,
  organization_type: null,
  contact: null,
  links: null,
  hours: null,
  claimed: null,
};

type View = (name: string) => Promise<unknown>;

function fakeClient(over: { rpc?: Rpc; actor?: unknown[]; myProfile?: View } = {}) {
  const rpc = jest.fn(
    over.rpc ??
      (async (name: string) => {
        if (name === 'follow_counts') return ok([{ followers: 4, following: 2 }]);
        if (name === 'get_timeline') return ok([]);
        if (name === 'actor_groups' || name === 'list_conversations') return ok([]);
        if (name === 'relationship') {
          return ok([{ following: false, followed_by: true, blocking: false, muting: false }]);
        }
        return ok(null);
      }),
  );
  const view = jest.fn(async (name: string) => {
    if (name === 'actor_view') return ok(over.actor ?? [actorRow]);
    if (name === 'my_profile' && over.myProfile) return over.myProfile(name);
    return ok([]);
  });
  const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
  return { client: { rpc, view, storage } as unknown as Client, rpc };
}

const me = {
  actorId: 'a1',
  displayName: 'Ada',
  avatarMediaId: null,
  bio: null,
  place: null,
  languages: [],
  kvLevel: null,
  professions: [],
  setupDone: true,
};

const noop = () => undefined;

beforeEach(() => {
  setMyProfile(me);
  clearAvatarCache();
  clearRemovedPosts();
  clearChanges();
});
afterEach(() => jest.restoreAllMocks());

function renderProfile(
  client: Client,
  actorId = 'b1',
  onEdit = jest.fn(),
  onOpenPost = jest.fn(),
  onOpenGroup = jest.fn(),
  onMessage = jest.fn(),
) {
  return render(
    <>
      <ProfileView
        client={client}
        actorId={actorId}
        onFollowers={noop}
        onFollowing={noop}
        onEdit={onEdit}
        onOpenPost={onOpenPost}
        onOpenGroup={onOpenGroup}
        onMessage={onMessage}
      />
      <PortalHost />
    </>,
  );
}

describe('profile', () => {
  test('lists the groups I may know they are in, and opens one', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: (name, args) =>
        name === 'actor_groups'
          ? Promise.resolve(
              ok([
                {
                  group_id: 'g1',
                  name: 'Fiddle Circle',
                  description: null,
                  photo_media_id: null,
                  visibility: 'private',
                  join_policy: 'approval',
                  member_count: 5,
                  my_role: 'member',
                },
              ]),
            )
          : base(name, args),
    });
    const onOpenGroup = jest.fn();
    await renderProfile(client, 'b1', jest.fn(), jest.fn(), onOpenGroup);
    await fireEvent.press(
      await screen.findByRole('button', {
        name: 'Fiddle Circle, Private group, Members: 5, Member',
      }),
    );
    expect(onOpenGroup).toHaveBeenCalledWith('g1');
    expect(rpc).toHaveBeenCalledWith('actor_groups', { actor: 'b1' });
  });

  test('reads the groups again after a join or leave elsewhere', async () => {
    let joined = false;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) =>
        name === 'actor_groups'
          ? Promise.resolve(
              ok(
                joined
                  ? [
                      {
                        group_id: 'g1',
                        name: 'Fiddle Circle',
                        description: null,
                        photo_media_id: null,
                        visibility: 'public',
                        join_policy: 'open',
                        member_count: 5,
                        my_role: 'member',
                      },
                    ]
                  : [],
              ),
            )
          : base(name, args),
    });
    await renderProfile(client);
    expect(await screen.findByText('No groups to show.')).toBeTruthy();
    joined = true;
    await act(async () => groupsChanged());
    expect(await screen.findByText('Fiddle Circle')).toBeTruthy();
  });

  test('says when there are no groups to show, and retries a failed read', async () => {
    let fail = true;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) =>
        name === 'actor_groups'
          ? Promise.resolve(fail ? err('network') : ok([]))
          : base(name, args),
    });
    await renderProfile(client);
    const retry = await screen.findByTestId('profile-groups-retry');
    fail = false;
    await fireEvent.press(retry);
    expect(await screen.findByText('No groups to show.')).toBeTruthy();
  });

  test('shows the member, counts, Follow back and a disabled Message', async () => {
    const { client } = fakeClient();
    await renderProfile(client);
    expect(await screen.findByRole('header', { name: 'Rosa' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Follow back' })).toBeTruthy();
    expect(screen.getByTestId('profile-message').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expectAccessible(screen.toJSON() as never);
  });

  test('Message opens the direct conversation when I may write to them', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: (name, args) =>
        name === 'can_message'
          ? Promise.resolve(ok(true))
          : name === 'open_direct'
            ? Promise.resolve(ok('c1'))
            : base(name, args),
    });
    const onMessage = jest.fn();
    await renderProfile(client, 'b1', jest.fn(), jest.fn(), jest.fn(), onMessage);
    const button = await screen.findByTestId('profile-message');
    await waitFor(() => expect(button.props.accessibilityState?.disabled).toBe(false));
    await fireEvent.press(button);
    expect(rpc).toHaveBeenCalledWith('open_direct', { actor: 'b1' });
    await waitFor(() => expect(onMessage).toHaveBeenCalledWith('c1'));
  });

  test('follow updates the button and the count at once', async () => {
    let release: (v: unknown) => void = noop;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: (name, args) =>
        name === 'follow' ? new Promise((r) => (release = r)) : base(name, args),
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Follow back' }));
    expect(screen.getByRole('button', { name: 'Following' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 5' })).toBeTruthy();
    await act(async () => release(ok(null)));
    expect(rpc).toHaveBeenCalledWith('follow', { actor: 'b1' });
  });

  test('a refused follow is undone and explained', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) =>
        name === 'follow' ? Promise.resolve(err('rate_limited')) : base(name, args),
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Follow back' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 4' })).toBeTruthy();
  });

  test('my own profile shows Edit in place of Follow and Message', async () => {
    const { client } = fakeClient({ actor: [{ ...actorRow, actor_id: 'a1', name: 'Ada' }] });
    const onEdit = jest.fn();
    await renderProfile(client, 'a1', onEdit);
    await fireEvent.press(await screen.findByTestId('profile-edit'));
    expect(onEdit).toHaveBeenCalled();
    expect(screen.queryByTestId('follow-button')).toBeNull();
    expect(screen.queryByTestId('profile-message')).toBeNull();
  });

  test('unfollow updates the button and the count at once', async () => {
    let release: (v: unknown) => void = noop;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: (name, args) => {
        if (name === 'unfollow') return new Promise((r) => (release = r));
        if (name === 'relationship') {
          return Promise.resolve(
            ok([{ following: true, followed_by: true, blocking: false, muting: false }]),
          );
        }
        return base(name, args);
      },
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Following' }));
    expect(screen.getByRole('button', { name: 'Follow back' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 3' })).toBeTruthy();
    await act(async () => release(ok(null)));
    expect(rpc).toHaveBeenCalledWith('unfollow', { actor: 'b1' });
  });

  test('a refused unfollow is undone and explained', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) => {
        if (name === 'unfollow') return Promise.resolve(err('rate_limited'));
        if (name === 'relationship') {
          return Promise.resolve(
            ok([{ following: true, followed_by: false, blocking: false, muting: false }]),
          );
        }
        return base(name, args);
      },
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Following' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Following' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Followers: 4' })).toBeTruthy();
  });

  test('my own profile opened before my profile loads never shows Follow', async () => {
    setMyProfile(null);
    let release: (v: unknown) => void = noop;
    const { client } = fakeClient({
      actor: [{ ...actorRow, actor_id: 'a1', name: 'Ada' }],
      myProfile: () => new Promise((r) => (release = r)),
    });
    await renderProfile(client, 'a1');
    expect(await screen.findByRole('header', { name: 'Ada' })).toBeTruthy();
    expect(screen.queryByTestId('follow-button')).toBeNull();
    expect(screen.queryByTestId('profile-message')).toBeNull();
    expect(screen.queryByTestId('profile-more')).toBeNull();
    release(ok([{ actor_id: 'a1', display_name: 'Ada', languages: [], setup_done: true }]));
    expect(await screen.findByTestId('profile-edit')).toBeTruthy();
    expect(screen.queryByTestId('follow-button')).toBeNull();
  });

  test('my own profile still hides Follow when my profile fails to load', async () => {
    setMyProfile(null);
    const { client } = fakeClient({
      actor: [{ ...actorRow, actor_id: 'a1', name: 'Ada' }],
      myProfile: async () => err('unavailable'),
    });
    await renderProfile(client, 'a1');
    expect(await screen.findByRole('header', { name: 'Ada' })).toBeTruthy();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('follow-button')).toBeNull();
    expect(screen.queryByTestId('profile-more')).toBeNull();
  });

  test('shows the posts and groups sections; no posts says so', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    expect(await screen.findByRole('header', { name: 'Posts' })).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Groups' })).toBeTruthy();
    expect(await screen.findByText('No posts yet.')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('get_timeline', { kind: 'actor', id: 'b1' });
  });

  test("lists the actor's posts, opens one, likes one, and shows more on request", async () => {
    const post = (id: string, cursor: string | null = null) => ({
      post_id: id,
      author_actor_id: 'b1',
      author_kind: 'member',
      author_name: 'Rosa',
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
      comment_count: 0,
      reaction_counts: { like: 1 },
      my_reaction: null,
      next_cursor: cursor,
    });
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client, rpc } = fakeClient({
      rpc: async (name, args) => {
        if (name === 'get_timeline')
          return ok(args.cursor ? [post('p3')] : [post('p1'), post('p2', 'c1')]);
        if (name === 'react') return ok(null);
        return base(name, args);
      },
    });
    const onOpenPost = jest.fn();
    await renderProfile(client, 'b1', jest.fn(), onOpenPost);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    expect(screen.queryByText('No posts yet.')).toBeNull();
    await fireEvent.press(screen.getAllByTestId('feed-item')[1]!);
    expect(onOpenPost).toHaveBeenCalledWith('p2');
    await fireEvent.press(
      screen.getAllByTestId('feed-item-like', { includeHiddenElements: true })[0]!,
    );
    expect(
      screen.getAllByTestId('feed-item-likes', { includeHiddenElements: true })[0],
    ).toHaveTextContent('2');
    expect(rpc).toHaveBeenCalledWith('react', {
      target_type: 'post',
      target_id: 'p1',
      kind: 'like',
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Show more posts' }));
    expect(rpc).toHaveBeenCalledWith('get_timeline', { kind: 'actor', id: 'b1', cursor: 'c1' });
    expect(await screen.findByText('Post p3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more posts' })).toBeNull();
    expectAccessible(screen.toJSON() as never);
  });

  test('a post deleted on this device drops out of the list at once', async () => {
    const row = {
      post_id: 'p1',
      author_actor_id: 'b1',
      author_kind: 'member',
      author_name: 'Rosa',
      author_avatar_media_id: null,
      text: 'Gone soon',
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
      mine: true,
      comment_count: 0,
      reaction_counts: {},
      my_reaction: null,
      next_cursor: null,
    };
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: async (name, args) => (name === 'get_timeline' ? ok([row]) : base(name, args)),
    });
    await renderProfile(client);
    expect(await screen.findByText('Gone soon')).toBeTruthy();
    await act(async () =>
      announcePostEdit('p1', {
        text: 'New words',
        contentLanguage: 'en',
        state: 'published',
        editedAt: '2026-12-10T12:00:00Z',
      }),
    );
    expect(screen.queryByText('Gone soon')).toBeNull();
    expect(screen.getByText('New words')).toBeTruthy();
    await act(async () => markPostRemoved('p1'));
    expect(screen.queryByText('New words')).toBeNull();
    expect(screen.getByText('No posts yet.')).toBeTruthy();
  });

  test('Show more posts is busy while the next page loads', async () => {
    const row = (id: string, cursor: string | null) => ({
      post_id: id,
      author_actor_id: 'b1',
      author_kind: 'member',
      author_name: 'Rosa',
      author_avatar_media_id: null,
      text: `Post ${id}`,
      photo_media_ids: [],
      created_at: '2026-12-10T11:00:00Z',
      state: 'published',
      reaction_counts: {},
      next_cursor: cursor,
    });
    let release: (r: unknown) => void = () => undefined;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: async (name, args) => {
        if (name !== 'get_timeline') return base(name, args);
        return args.cursor ? new Promise((r) => (release = r)) : ok([row('p1', 'c1')]);
      },
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more posts' }));
    expect(screen.getByTestId('profile-posts-more').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await act(async () => release(ok([row('p2', null)])));
    expect(await screen.findByText('Post p2')).toBeTruthy();
  });

  test('a failed posts load says why and tries again', async () => {
    let fail = true;
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: async (name, args) =>
        name === 'get_timeline' ? (fail ? err('network') : ok([])) : base(name, args),
    });
    await renderProfile(client);
    expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getAllByRole('button', { name: 'Try again' }).at(-1)!);
    expect(await screen.findByText('No posts yet.')).toBeTruthy();
  });

  test('an inactive profile shows the unavailable state', async () => {
    const { client } = fakeClient({ actor: [] });
    await renderProfile(client);
    expect(await screen.findByText("This profile isn't available")).toBeTruthy();
  });

  test('a blocked profile shows the unavailable state', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) => (name === 'follow_counts' ? Promise.resolve(ok([])) : base(name, args)),
    });
    await renderProfile(client);
    expect(await screen.findByText("This profile isn't available")).toBeTruthy();
  });

  test('blocking from the menu shows unavailable with Unblock', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-block'));
    await fireEvent.press(await screen.findByTestId('actor-menu-block-confirm'));
    await fireEvent.press(await screen.findByTestId('profile-unblock'));
    expect(rpc).toHaveBeenCalledWith('block', { actor: 'b1' });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('unblock', { actor: 'b1' }));
    expect(await screen.findByRole('header', { name: 'Rosa' })).toBeTruthy();
  });
});

describe('report from a profile', () => {
  test('reports, then offers Block, which still asks first', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(await screen.findByText('Thanks for telling us')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('report', {
      subject_type: 'profile',
      subject_id: 'b1',
      reason: 'spam',
    });
    await fireEvent.press(screen.getByTestId('report-then-block'));
    expect(await screen.findByText('Block Rosa?')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('block', expect.anything());
  });

  test('after report then block and unblock, More opens the plain menu', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(await screen.findByTestId('report-then-block'));
    await fireEvent.press(await screen.findByTestId('actor-menu-block-confirm'));
    await fireEvent.press(await screen.findByTestId('profile-unblock'));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('unblock', { actor: 'b1' }));
    await fireEvent.press(await screen.findByTestId('profile-more'));
    expect(await screen.findByTestId('actor-menu-block')).toBeTruthy();
    expect(screen.queryByText('Block Rosa?')).toBeNull();
  });

  test('a page News comes from offers no Mute, in the menu or after a report', async () => {
    const base = fakeClient().client.rpc as unknown as Rpc;
    const { client } = fakeClient({
      rpc: (name, args) =>
        name === 'relationship'
          ? Promise.resolve(
              ok([
                {
                  following: false,
                  followed_by: false,
                  blocking: false,
                  muting: false,
                  can_mute: false,
                },
              ]),
            )
          : base(name, args),
    });
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    expect(await screen.findByTestId('actor-menu-block')).toBeTruthy();
    expect(screen.queryByTestId('actor-menu-mute')).toBeNull();
    await fireEvent.press(screen.getByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(await screen.findByTestId('report-then-block')).toBeTruthy();
    expect(screen.queryByTestId('report-then-mute')).toBeNull();
  });

  test('reports, then offers Mute, which asks first and then mutes', async () => {
    const { client, rpc } = fakeClient();
    await renderProfile(client);
    await fireEvent.press(await screen.findByTestId('profile-more'));
    await fireEvent.press(await screen.findByTestId('actor-menu-report'));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(await screen.findByTestId('report-then-mute'));
    expect(await screen.findByText('Mute Rosa?')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('mute', expect.anything());
    await fireEvent.press(screen.getByTestId('actor-menu-mute-confirm'));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('mute', { actor: 'b1' }));
    expect(screen.queryByText('Mute Rosa?')).toBeNull();
    await fireEvent.press(screen.getByTestId('profile-more'));
    expect(await screen.findByRole('button', { name: 'Unmute' })).toBeTruthy();
  });
});

describe('follow lists', () => {
  const row = (id: string, at: string) => ({
    actor_id: id,
    kind: 'member',
    name: `Name ${id}`,
    avatar_media_id: null,
    followed_at: at,
  });

  test('pages with a cursor and opens a profile', async () => {
    const page1 = Array.from({ length: 30 }, (_, i) => row(`p${i}`, `2026-12-${30 - i}`));
    const { client, rpc } = fakeClient({
      rpc: async (_name, args) => ok(args.cursor_id ? [row('last', '2026-11-01')] : page1),
    });
    const onOpen = jest.fn();
    await render(<FollowsView client={client} actorId="b1" list="followers" onOpen={onOpen} />);
    await fireEvent.press(await screen.findByTestId('follow-list-more'));
    expect(await screen.findByText('Name last')).toBeTruthy();
    expect(rpc).toHaveBeenLastCalledWith('followers', {
      actor: 'b1',
      page_size: 30,
      cursor_at: '2026-12-1',
      cursor_id: 'p29',
    });
    expect(screen.queryByTestId('follow-list-more')).toBeNull();
    await fireEvent.press(screen.getByText('Name p0'));
    expect(onOpen).toHaveBeenCalledWith('p0');
    expectAccessible(screen.toJSON() as never);
  });

  test('a failed Show more is explained and keeps the list', async () => {
    const page1 = Array.from({ length: 30 }, (_, i) => row(`p${i}`, `2026-12-${30 - i}`));
    const { client } = fakeClient({
      rpc: async (_name, args) => (args.cursor_id ? err('rate_limited') : ok(page1)),
    });
    await render(<FollowsView client={client} actorId="b1" list="followers" onOpen={noop} />);
    await fireEvent.press(await screen.findByTestId('follow-list-more'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Name p0')).toBeTruthy();
    expect(screen.getByTestId('follow-list-more')).toBeTruthy();
  });

  test('an empty following list says so', async () => {
    const { client } = fakeClient({ rpc: async () => ok([]) });
    await render(<FollowsView client={client} actorId="b1" list="following" onOpen={noop} />);
    expect(await screen.findByText('Not following anyone yet')).toBeTruthy();
  });
});

describe('avatar links', () => {
  test('a failed lookup is tried again later, a found one is kept', async () => {
    const mediaRow = { media_id: 'm1', purpose: 'avatar', bucket: 'media', path: 'av/m1' };
    const view = jest
      .fn()
      .mockResolvedValueOnce(err('unavailable'))
      .mockResolvedValue(ok([mediaRow]));
    const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
    const client = { view, storage } as unknown as Client;

    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const first = await renderHook(() => useAvatarUrls(client, ['m1']));
    await waitFor(() => expect(view).toHaveBeenCalledTimes(1));
    expect(first.result.current('m1')).toBeNull();
    await first.unmount();
    // A failed photo waits a short while before it is asked for again.
    now += 60_000;

    const second = await renderHook(() => useAvatarUrls(client, ['m1']));
    await waitFor(() => expect(second.result.current('m1')).toBe('https://cdn/av/m1/thumb.jpg'));
    expect(view).toHaveBeenCalledTimes(2);
    await second.unmount();

    const third = await renderHook(() => useAvatarUrls(client, ['m1']));
    expect(third.result.current('m1')).toBe('https://cdn/av/m1/thumb.jpg');
    expect(view).toHaveBeenCalledTimes(2);
  });
});
