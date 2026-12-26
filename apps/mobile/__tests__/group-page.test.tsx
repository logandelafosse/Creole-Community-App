import { err, ok, type Client, type Result } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { GroupPage } from '@/groups/GroupPage';
import { useGroupsVersion } from '@/groups/changed';
import { clearAvatarCache } from '@/media/avatars';
import { clearRemovedPosts } from '@/post/removed';

// Feed items' parts are hidden from screen readers (each item speaks as one).
configure({ defaultIncludeHiddenElements: true });

type Handler = (args: Record<string, unknown>) => Result<unknown>;

const view = (over: Record<string, unknown> = {}) => ({
  group_id: 'g1',
  name: 'Porch Talk',
  description: 'Stories from the porch.',
  photo_media_id: null,
  visibility: 'public',
  join_policy: 'open',
  member_count: 4,
  my_role: 'member',
  requested: false,
  may_read: true,
  may_post: true,
  may_join: false,
  may_leave: true,
  may_see_members: true,
  ...over,
});

const outsider = {
  my_role: null,
  may_post: false,
  may_join: true,
  may_leave: false,
  may_see_members: false,
};

const post = (id: string) => ({
  post_id: id,
  author_actor_id: 'a1',
  author_kind: 'member',
  author_name: 'Ada Broussard',
  author_avatar_media_id: null,
  author_hidden: false,
  text: `Post ${id}`,
  photo_media_ids: [],
  link_url: null,
  group_id: 'g1',
  content_language: 'en',
  state: 'published',
  subject_type: null,
  subject_id: null,
  subject_preview: null,
  created_at: '2026-12-10T11:00:00Z',
  edited_at: null,
  mine: false,
  comment_count: 0,
  reaction_counts: {},
  my_reaction: null,
  next_cursor: null,
});

const member = (id: string, name: string | null, role = 'member', hidden = false) => ({
  actor_id: id,
  kind: 'member',
  name,
  avatar_media_id: null,
  hidden,
  role,
  joined_at: '2026-12-01T00:00:00Z',
});

function fakeClient(handlers: Record<string, Handler>) {
  const calls: [string, Record<string, unknown>][] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    const all: Record<string, Handler> = {
      get_timeline: () => ok([post('p1')]),
      group_members: () =>
        ok([
          member('m1', 'Olive', 'owner'),
          member('m2', null),
          member('m3', null, 'member', true),
        ]),
      ...handlers,
    };
    return all[name]?.(args) ?? err('not_found');
  });
  return { client: { rpc, view: async () => ok([]) } as unknown as Client, calls };
}

const nav = () => ({
  onOpenPost: jest.fn(),
  onOpenAuthor: jest.fn(),
  onCompose: jest.fn(),
  onManage: jest.fn(),
  onReports: jest.fn(),
});

// The groups-changed count, as the Community tab and profiles see it.
let changes: number[] = [];
function Changes() {
  changes.push(useGroupsVersion());
  return null;
}

async function show(client: Client | null, n = nav()) {
  const r = await render(
    <>
      <GroupPage client={client} groupId="g1" {...n} />
      <PortalHost />
      <Changes />
    </>,
  );
  return { ...r, nav: n };
}

beforeEach(() => {
  changes = [];
  clearAvatarCache();
  clearRemovedPosts();
});

describe('group page', () => {
  test('a member sees the group, its posts, Write a post and Leave', async () => {
    const { client, calls } = fakeClient({ group_view: () => ok([view()]) });
    const { nav: n, toJSON } = await show(client);
    expect(await screen.findByRole('header', { name: 'Porch Talk' })).toBeTruthy();
    expect(screen.getByText('Stories from the porch.')).toBeTruthy();
    expect(screen.getByText('Members: 4')).toBeTruthy();
    expect(await screen.findByText('Post p1')).toBeTruthy();
    expect(calls).toContainEqual(['get_timeline', { kind: 'group', id: 'g1' }]);
    await fireEvent.press(screen.getByRole('button', { name: 'Write a post' }));
    expect(n.onCompose).toHaveBeenCalledWith('g1');
    expect(screen.getByRole('button', { name: 'Leave group' })).toBeTruthy();
    expect(unlabeledControls(toJSON())).toEqual([]);
    expect(smallTouchTargets(toJSON())).toEqual([]);
  });

  test('a member sees the member list with roles; a hidden profile is not opened', async () => {
    const { client } = fakeClient({ group_view: () => ok([view()]) });
    const { nav: n } = await show(client);
    await fireEvent.press(await screen.findByRole('tab', { name: 'Members' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Olive, Owner' }));
    expect(n.onOpenAuthor).toHaveBeenCalledWith('m1');
    expect(screen.getByRole('button', { name: 'No name, Member' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Unavailable, Member' })).toBeNull();
    expect(screen.getByLabelText('Unavailable, Member')).toBeTruthy();
  });

  test('leaving reads the group again', async () => {
    let inside = true;
    const { client, calls } = fakeClient({
      group_view: () => ok([view(inside ? {} : outsider)]),
      leave: () => {
        inside = false;
        return ok(null);
      },
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Leave group' }));
    expect(screen.getByText('Leave Porch Talk?')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls.some(([name]) => name === 'leave')).toBe(false);
    await fireEvent.press(screen.getByRole('button', { name: 'Leave group' }));
    await fireEvent.press(screen.getByTestId('group-leave-confirm'));
    expect(await screen.findByRole('button', { name: 'Join group' })).toBeTruthy();
    expect(calls).toContainEqual(['leave', { group: 'g1' }]);
    expect(screen.queryByRole('tab', { name: 'Members' })).toBeNull();
    expect(new Set(changes).size).toBe(2);
  });

  test('a failed leave says why and keeps me in the group', async () => {
    const { client, calls } = fakeClient({
      group_view: () => ok([view()]),
      leave: () => err('network'),
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Leave group' }));
    await fireEvent.press(screen.getByTestId('group-leave-confirm'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(calls.filter(([name]) => name === 'group_view')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Leave group' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Write a post' })).toBeTruthy();
    expect(new Set(changes).size).toBe(1);
  });

  describe('members', () => {
    const page = Array.from({ length: 30 }, (_, i) => ({
      ...member(`m${i}`, `Member ${i}`),
      joined_at: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
    }));

    test('Show more members reads the page after the last one', async () => {
      const { client, calls } = fakeClient({
        group_view: () => ok([view()]),
        group_members: (args) => ok(args.cursor_id ? [member('z', 'Zoe')] : page),
      });
      await show(client);
      await fireEvent.press(await screen.findByRole('tab', { name: 'Members' }));
      await fireEvent.press(await screen.findByRole('button', { name: 'Show more members' }));
      expect(await screen.findByText('Zoe')).toBeTruthy();
      expect(screen.getByText('Member 0')).toBeTruthy();
      expect(calls).toContainEqual([
        'group_members',
        { group: 'g1', page_size: 30, cursor_at: '2026-12-30T00:00:00Z', cursor_id: 'm29' },
      ]);
      expect(screen.queryByRole('button', { name: 'Show more members' })).toBeNull();
    });

    test('a failed next page keeps the list and tries that page again', async () => {
      let fail = true;
      const { client, calls } = fakeClient({
        group_view: () => ok([view()]),
        group_members: (args) =>
          !args.cursor_id ? ok(page) : fail ? err('network') : ok([member('z', 'Zoe')]),
      });
      await show(client);
      await fireEvent.press(await screen.findByRole('tab', { name: 'Members' }));
      await fireEvent.press(await screen.findByRole('button', { name: 'Show more members' }));
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.getByText('Member 29')).toBeTruthy();
      fail = false;
      await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Zoe')).toBeTruthy();
      const asked = calls.filter(([name, args]) => name === 'group_members' && args.cursor_id);
      expect(asked.map(([, args]) => args.cursor_id)).toEqual(['m29', 'm29']);
    });
  });

  test('the owner has no Leave, and opens Manage group', async () => {
    const { client } = fakeClient({
      group_view: () => ok([view({ my_role: 'owner', may_leave: false })]),
    });
    const { nav: n } = await show(client);
    await screen.findByRole('header', { name: 'Porch Talk' });
    expect(screen.queryByRole('button', { name: 'Leave group' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Manage group' }));
    expect(n.onManage).toHaveBeenCalledWith('g1');
  });

  test("an organizer has Manage group too, and opens the group's reports", async () => {
    const { client } = fakeClient({ group_view: () => ok([view({ my_role: 'organizer' })]) });
    const { nav: n } = await show(client);
    expect(await screen.findByRole('button', { name: 'Manage group' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Review reports' }));
    expect(n.onReports).toHaveBeenCalledWith('g1');
  });

  test('a member has no Manage group and no reports', async () => {
    const { client } = fakeClient({ group_view: () => ok([view()]) });
    await show(client);
    await screen.findByRole('header', { name: 'Porch Talk' });
    expect(screen.queryByRole('button', { name: 'Manage group' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review reports' })).toBeNull();
  });

  test('an outsider reads a public group and joins it', async () => {
    let inside = false;
    const { client, calls } = fakeClient({
      group_view: () => ok([view(inside ? {} : outsider)]),
      join: () => {
        inside = true;
        return ok('joined');
      },
    });
    await show(client);
    expect(await screen.findByText('Post p1')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Members' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Write a post' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Join group' }));
    expect(await screen.findByRole('button', { name: 'Leave group' })).toBeTruthy();
    expect(calls).toContainEqual(['join', { group: 'g1' }]);
    expect(new Set(changes).size).toBe(2);
  });

  test('a private group shows its card and Ask to join; no posts, no members', async () => {
    let asked = false;
    const { client, calls } = fakeClient({
      group_view: () =>
        ok([
          view({
            ...outsider,
            visibility: 'private',
            join_policy: 'approval',
            may_read: false,
            requested: asked,
            may_join: !asked,
          }),
        ]),
      join: () => {
        asked = true;
        return ok('requested');
      },
      leave: () => {
        asked = false;
        return ok(null);
      },
    });
    await show(client);
    expect(await screen.findByText('Private group')).toBeTruthy();
    expect(screen.getByText('This group is private. Join it to see its posts.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Ask to join' }));
    expect(await screen.findByRole('button', { name: 'Requested' })).toBeTruthy();
    expect(calls.some(([name]) => name === 'get_timeline' || name === 'group_members')).toBe(false);
    expect(screen.queryByRole('tab', { name: 'Members' })).toBeNull();
    // Taking the request back offers Ask to join again.
    await fireEvent.press(screen.getByRole('button', { name: 'Requested' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw request' }));
    expect(await screen.findByRole('button', { name: 'Ask to join' })).toBeEnabled();
  });

  test('a refused join is explained', async () => {
    const { client } = fakeClient({
      group_view: () => ok([view(outsider)]),
      join: () => err('rate_limited'),
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Join group' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('a group that is gone says so; a failed read retries', async () => {
    const { client } = fakeClient({ group_view: () => ok([]) });
    await show(client);
    expect(await screen.findByText("This group isn't available")).toBeTruthy();

    let fail = true;
    const second = fakeClient({ group_view: () => (fail ? err('network') : ok([view()])) });
    await show(second.client);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    fail = false;
    await fireEvent.press(retry);
    await waitFor(() => expect(screen.getByRole('header', { name: 'Porch Talk' })).toBeTruthy());
  });
});
