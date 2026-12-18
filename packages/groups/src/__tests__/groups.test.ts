import { err, ok, type Client } from '@kv/kernel';

import {
  getGroup,
  join,
  leave,
  listActorGroups,
  listGroupMembers,
  listPostableGroups,
  PAGE_SIZE,
  searchGroups,
} from '../index';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (id: string, name: string) => ({
  group_id: id,
  name,
  description: 'About it',
  photo_media_id: null,
  visibility: 'private',
  join_policy: 'approval',
  member_count: 3,
  my_role: null,
});

const card = (id: string, name: string) => ({
  id,
  name,
  description: 'About it',
  photoMediaId: null,
  visibility: 'private',
  joinPolicy: 'approval',
  memberCount: 3,
  myRole: null,
});

describe('searchGroups', () => {
  it('pages with a cursor from the last row', async () => {
    const { client, rpc } = fakeClient(ok([row('a', 'Alpha'), row('b', 'Beta')]));
    const res = await searchGroups(client, 'zoe', null, 2);
    expect(rpc).toHaveBeenCalledWith('search_groups', { search: 'zoe', page_size: 2 });
    expect(res).toEqual(
      ok({ items: [card('a', 'Alpha'), card('b', 'Beta')], next: { name: 'Beta', id: 'b' } }),
    );
  });

  it('sends the cursor on and ends on a short page', async () => {
    const { client, rpc } = fakeClient(ok([row('c', 'Gamma')]));
    const res = await searchGroups(client, '', { name: 'Beta', id: 'b' }, 2);
    expect(rpc).toHaveBeenCalledWith('search_groups', {
      search: '',
      page_size: 2,
      cursor_name: 'Beta',
      cursor_id: 'b',
    });
    expect(res.ok && res.value.next).toBeNull();
  });

  it('keeps my role and drops malformed rows', async () => {
    const { client } = fakeClient(
      ok([
        { ...row('a', 'Alpha'), my_role: 'owner' },
        { ...row('b', 'Beta'), visibility: 'x' },
      ]),
    );
    const res = await searchGroups(client, 'a');
    expect(res.ok && res.value.items).toEqual([{ ...card('a', 'Alpha'), myRole: 'owner' }]);
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('not_active'));
    await expect(searchGroups(client, 'a')).resolves.toEqual(err('not_active'));
  });
});

const may = { read: false, post: false, join: true, leave: false, seeMembers: false };
const viewRow = (more: Record<string, unknown> = {}) => ({
  ...row('a', 'Alpha'),
  requested: false,
  may_read: false,
  may_post: false,
  may_join: true,
  may_leave: false,
  may_see_members: false,
  ...more,
});

describe('getGroup', () => {
  it('reads the group view: the card, no membership and what I may do', async () => {
    const { client, rpc } = fakeClient(ok([viewRow()]));
    await expect(getGroup(client, 'a')).resolves.toEqual(
      ok({ ...card('a', 'Alpha'), membership: 'none', may }),
    );
    expect(rpc).toHaveBeenCalledWith('group_view', { group: 'a' });
  });

  it('shows a pending request as requested', async () => {
    const { client } = fakeClient(ok([viewRow({ requested: true, may_join: false })]));
    const res = await getGroup(client, 'a');
    expect(res.ok && res.value.membership).toBe('requested');
    expect(res.ok && res.value.may.join).toBe(false);
  });

  it('gives a member their role and every right the server grants', async () => {
    const { client } = fakeClient(
      ok([
        viewRow({
          my_role: 'organizer',
          may_read: true,
          may_post: true,
          may_join: false,
          may_leave: true,
          may_see_members: true,
        }),
      ]),
    );
    const res = await getGroup(client, 'a');
    expect(res.ok && res.value.membership).toBe('organizer');
    expect(res.ok && res.value.may).toEqual({
      read: true,
      post: true,
      join: false,
      leave: true,
      seeMembers: true,
    });
  });

  it('is not_found when there is no row', async () => {
    const { client } = fakeClient(ok([]));
    await expect(getGroup(client, 'gone')).resolves.toEqual(err('not_found'));
  });
});

const memberRow = (id: string, at: string, more: Record<string, unknown> = {}) => ({
  actor_id: id,
  kind: 'member',
  name: `Name ${id}`,
  avatar_media_id: null,
  hidden: false,
  role: 'member',
  joined_at: at,
  ...more,
});

describe('listGroupMembers', () => {
  it('pages by when members joined, with a cursor from the last row', async () => {
    const { client, rpc } = fakeClient(
      ok([
        memberRow('m1', '2026-12-01T00:00:00Z', { role: 'owner' }),
        memberRow('m2', '2026-12-02T00:00:00Z'),
      ]),
    );
    const res = await listGroupMembers(client, 'g', null, 2);
    expect(rpc).toHaveBeenCalledWith('group_members', { group: 'g', page_size: 2 });
    expect(res).toEqual(
      ok({
        items: [
          {
            id: 'm1',
            kind: 'member',
            name: 'Name m1',
            avatarMediaId: null,
            hidden: false,
            role: 'owner',
          },
          {
            id: 'm2',
            kind: 'member',
            name: 'Name m2',
            avatarMediaId: null,
            hidden: false,
            role: 'member',
          },
        ],
        next: { at: '2026-12-02T00:00:00Z', id: 'm2' },
      }),
    );
  });

  it('sends the cursor on, keeps a hidden profile without its name and ends on a short page', async () => {
    const { client, rpc } = fakeClient(
      ok([
        memberRow('m3', '2026-12-03T00:00:00Z', { name: null, hidden: true }),
        { actor_id: null },
      ]),
    );
    const res = await listGroupMembers(client, 'g', { at: 'x', id: 'm2' });
    expect(rpc).toHaveBeenCalledWith('group_members', {
      group: 'g',
      page_size: PAGE_SIZE,
      cursor_at: 'x',
      cursor_id: 'm2',
    });
    expect(res.ok && res.value.items).toEqual([
      { id: 'm3', kind: 'member', name: null, avatarMediaId: null, hidden: true, role: 'member' },
    ]);
    expect(res.ok && res.value.next).toBeNull();
  });

  it('passes a refusal on', async () => {
    const { client } = fakeClient(err('forbidden'));
    await expect(listGroupMembers(client, 'g')).resolves.toEqual(err('forbidden'));
  });
});

describe('listActorGroups', () => {
  it('reads the groups an actor is in that I may know about', async () => {
    const { client, rpc } = fakeClient(
      ok([
        { ...row('a', 'Alpha'), my_role: 'member' },
        { ...row('b', 'Beta'), name: null },
      ]),
    );
    await expect(listActorGroups(client, 'actor-1')).resolves.toEqual(
      ok([{ ...card('a', 'Alpha'), myRole: 'member' }]),
    );
    expect(rpc).toHaveBeenCalledWith('actor_groups', { actor: 'actor-1' });
  });

  it('passes a refusal on', async () => {
    const { client } = fakeClient(err('not_active'));
    await expect(listActorGroups(client, 'actor-1')).resolves.toEqual(err('not_active'));
  });
});

describe('join and leave', () => {
  it.each(['joined', 'requested'] as const)('join returns %s', async (outcome) => {
    const { client, rpc } = fakeClient(ok(outcome));
    await expect(join(client, 'g')).resolves.toEqual(ok(outcome));
    expect(rpc).toHaveBeenCalledWith('join', { group: 'g' });
  });

  it('treats an unexpected answer as unknown', async () => {
    const { client } = fakeClient(ok('maybe'));
    await expect(join(client, 'g')).resolves.toEqual(err('unknown'));
  });

  it('leaves', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(leave(client, 'g')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('leave', { group: 'g' });
  });

  it('passes the owner hand-over error through', async () => {
    const { client } = fakeClient(err('owner_must_hand_over'));
    await expect(leave(client, 'g')).resolves.toEqual(err('owner_must_hand_over'));
  });
});

describe('listPostableGroups', () => {
  it('reads the groups I may post in, keeping their order and dropping malformed rows', async () => {
    const { client, rpc } = fakeClient(
      ok([
        {
          group_id: 'b',
          name: 'Bayou',
          photo_media_id: 'p1',
          visibility: 'public',
          my_role: 'member',
        },
        {
          group_id: null,
          name: 'Broken',
          photo_media_id: null,
          visibility: 'public',
          my_role: null,
        },
        {
          group_id: 'a',
          name: 'Owls',
          photo_media_id: null,
          visibility: 'private',
          my_role: 'owner',
        },
      ]),
    );
    expect(await listPostableGroups(client)).toEqual(
      ok([
        { id: 'b', name: 'Bayou', photoMediaId: 'p1', visibility: 'public', myRole: 'member' },
        { id: 'a', name: 'Owls', photoMediaId: null, visibility: 'private', myRole: 'owner' },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('postable_groups', {});
  });

  it('passes a refusal on', async () => {
    const { client } = fakeClient(err('not_active'));
    expect(await listPostableGroups(client)).toEqual(err('not_active'));
  });
});
