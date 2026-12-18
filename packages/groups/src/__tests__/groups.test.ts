import { err, ok, type Client } from '@kv/kernel';

import { getGroup, join, leave, listPostableGroups, searchGroups } from '../index';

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

describe('getGroup', () => {
  it('maps the card, my pending request and whether I may post', async () => {
    const { client, rpc } = fakeClient(
      ok([{ ...row('a', 'Alpha'), requested: true, may_post: false }]),
    );
    await expect(getGroup(client, 'a')).resolves.toEqual(
      ok({ ...card('a', 'Alpha'), requested: true, mayPost: false }),
    );
    expect(rpc).toHaveBeenCalledWith('get_group', { group: 'a' });
  });

  it('says a member may post', async () => {
    const { client } = fakeClient(
      ok([{ ...row('a', 'Alpha'), my_role: 'member', requested: false, may_post: true }]),
    );
    const res = await getGroup(client, 'a');
    expect(res.ok && res.value.mayPost).toBe(true);
  });

  it('is not_found when there is no row', async () => {
    const { client } = fakeClient(ok([]));
    await expect(getGroup(client, 'gone')).resolves.toEqual(err('not_found'));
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
