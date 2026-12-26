import { err, ok, type Client } from '@kv/kernel';

import {
  block,
  follow,
  getFollowCounts,
  getRelationship,
  listBlocked,
  listFollowers,
  listFollowing,
  listMuted,
  mute,
  NO_RELATIONSHIP,
  unblock,
  unfollow,
  unmute,
} from '../index';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (id: string, at: string) => ({
  actor_id: id,
  kind: 'member',
  name: `Name ${id}`,
  avatar_media_id: null,
  followed_at: at,
});

describe('graph writes', () => {
  it.each([
    ['follow', follow],
    ['unfollow', unfollow],
    ['block', block],
    ['unblock', unblock],
    ['mute', mute],
    ['unmute', unmute],
  ] as const)('%s calls its api function with the actor', async (name, fn) => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(fn(client, 'b1')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith(name, { actor: 'b1' });
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('not_found'));
    await expect(follow(client, 'gone')).resolves.toEqual(err('not_found'));
  });
});

describe('follow lists', () => {
  it('pages followers with a cursor from the last row', async () => {
    const { client, rpc } = fakeClient(ok([row('a', '2026-12-02'), row('b', '2026-12-01')]));
    const res = await listFollowers(client, 'x', null, 2);
    expect(rpc).toHaveBeenCalledWith('followers', { actor: 'x', page_size: 2 });
    expect(res).toEqual(
      ok({
        items: [
          { id: 'a', kind: 'member', name: 'Name a', avatarMediaId: null, since: '2026-12-02' },
          { id: 'b', kind: 'member', name: 'Name b', avatarMediaId: null, since: '2026-12-01' },
        ],
        next: { at: '2026-12-01', id: 'b' },
      }),
    );
  });

  it('ends the list on a short page and sends the cursor on', async () => {
    const { client, rpc } = fakeClient(ok([row('c', '2026-11-30')]));
    const res = await listFollowing(client, 'x', { at: '2026-12-01', id: 'b' }, 2);
    expect(rpc).toHaveBeenCalledWith('following', {
      actor: 'x',
      page_size: 2,
      cursor_at: '2026-12-01',
      cursor_id: 'b',
    });
    expect(res.ok && res.value.next).toBeNull();
  });

  it('drops rows with no actor', async () => {
    const { client } = fakeClient(ok([{ ...row('a', '2026-12-02'), actor_id: null }]));
    const res = await listFollowers(client, 'x');
    expect(res.ok && res.value.items).toEqual([]);
  });

  it('lists blocked actors', async () => {
    const { client, rpc } = fakeClient(
      ok([{ actor_id: 'p', kind: 'page', name: null, avatar_media_id: 'm', blocked_at: 't' }]),
    );
    await expect(listBlocked(client)).resolves.toEqual(
      ok([{ id: 'p', kind: 'page', name: null, avatarMediaId: 'm', since: 't' }]),
    );
    expect(rpc).toHaveBeenCalledWith('my_blocked', {});
  });

  it('pages muted actors from the last row', async () => {
    const rows = [
      { actor_id: 'b', kind: 'member', name: 'Bea', avatar_media_id: null, muted_at: 't2' },
      { actor_id: 'p', kind: 'page', name: null, avatar_media_id: 'm', muted_at: 't1' },
    ];
    const { client, rpc } = fakeClient(ok(rows));
    await expect(listMuted(client, { at: 't3', id: 'z' }, 2)).resolves.toEqual(
      ok({
        items: [
          { id: 'b', kind: 'member', name: 'Bea', avatarMediaId: null, since: 't2' },
          { id: 'p', kind: 'page', name: null, avatarMediaId: 'm', since: 't1' },
        ],
        next: { at: 't1', id: 'p' },
      }),
    );
    expect(rpc).toHaveBeenCalledWith('my_muted', { page_size: 2, cursor_at: 't3', cursor_id: 'z' });
  });
});

describe('getRelationship', () => {
  it('maps the row', async () => {
    const { client } = fakeClient(
      ok([{ following: true, followed_by: false, blocking: false, muting: true, can_mute: false }]),
    );
    await expect(getRelationship(client, 'x')).resolves.toEqual(
      ok({ following: true, followedBy: false, blocking: false, muting: true, canMute: false }),
    );
  });

  it('can mute when the server does not say', async () => {
    const { client } = fakeClient(ok([{ following: false, muting: false }]));
    const res = await getRelationship(client, 'x');
    expect(res.ok && res.value.canMute).toBe(true);
  });

  it('gives no relationship for no row', async () => {
    const { client } = fakeClient(ok([]));
    await expect(getRelationship(client, 'x')).resolves.toEqual(ok(NO_RELATIONSHIP));
  });
});

describe('follow counts', () => {
  it('reads both counts', async () => {
    const { client, rpc } = fakeClient(ok([{ followers: 3, following: 1 }]));
    await expect(getFollowCounts(client, 'x')).resolves.toEqual(ok({ followers: 3, following: 1 }));
    expect(rpc).toHaveBeenCalledWith('follow_counts', { actor: 'x' });
  });

  it('is not_found when the profile is unavailable', async () => {
    const { client } = fakeClient(ok([]));
    await expect(getFollowCounts(client, 'x')).resolves.toEqual(err('not_found'));
  });
});
