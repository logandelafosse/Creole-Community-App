import { err, ok, type Client } from '@kv/kernel';

import {
  decideJoinRequest,
  listJoinRequests,
  removeMember,
  setGroupPhoto,
  setOrganizer,
} from '../index';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (over: Record<string, unknown> = {}) => ({
  request_id: 'r1',
  actor_id: 'a1',
  kind: 'member',
  name: 'Rae',
  avatar_media_id: null,
  hidden: false,
  created_at: '2026-12-10T10:00:00Z',
  ...over,
});

describe('listJoinRequests', () => {
  it('asks for the group and shapes each request', async () => {
    const { client, rpc } = fakeClient(
      ok([row(), row({ request_id: 'r2', actor_id: 'a2', name: null, hidden: true })]),
    );
    expect(await listJoinRequests(client, 'g1')).toEqual(
      ok([
        {
          id: 'r1',
          actorId: 'a1',
          kind: 'member',
          name: 'Rae',
          avatarMediaId: null,
          hidden: false,
          askedAt: '2026-12-10T10:00:00Z',
        },
        {
          id: 'r2',
          actorId: 'a2',
          kind: 'member',
          name: null,
          avatarMediaId: null,
          hidden: true,
          askedAt: '2026-12-10T10:00:00Z',
        },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('list_join_requests', { group: 'g1' });
  });

  it('skips rows with no ids and passes a refusal on', async () => {
    expect(
      await listJoinRequests(fakeClient(ok([row({ request_id: null })])).client, 'g1'),
    ).toEqual(ok([]));
    expect(await listJoinRequests(fakeClient(err('forbidden')).client, 'g1')).toEqual(
      err('forbidden'),
    );
  });
});

describe('decideJoinRequest', () => {
  it('approves or declines a request', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await decideJoinRequest(client, 'r1', true)).toEqual(ok(null));
    expect(await decideJoinRequest(client, 'r2', false)).toEqual(ok(null));
    expect(rpc.mock.calls).toEqual([
      ['decide_join_request', { request: 'r1', approve: true }],
      ['decide_join_request', { request: 'r2', approve: false }],
    ]);
  });

  it('passes a refusal on', async () => {
    expect(await decideJoinRequest(fakeClient(err('already_decided')).client, 'r1', true)).toEqual(
      err('already_decided'),
    );
  });
});

describe('removeMember', () => {
  it('removes a member from a group', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await removeMember(client, 'g1', 'a1')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('remove_member', { group: 'g1', actor: 'a1' });
    expect(await removeMember(fakeClient(err('owner_role_fixed')).client, 'g1', 'a0')).toEqual(
      err('owner_role_fixed'),
    );
  });
});

describe('setOrganizer', () => {
  it('names or removes an organizer', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await setOrganizer(client, 'g1', 'a1', true)).toEqual(ok(null));
    expect(await setOrganizer(client, 'g1', 'a1', false)).toEqual(ok(null));
    expect(rpc.mock.calls).toEqual([
      ['set_organizer', { group: 'g1', actor: 'a1', on: true }],
      ['set_organizer', { group: 'g1', actor: 'a1', on: false }],
    ]);
    expect(await setOrganizer(fakeClient(err('forbidden')).client, 'g1', 'a1', true)).toEqual(
      err('forbidden'),
    );
  });
});

describe('setGroupPhoto', () => {
  it('sends the photo, or none to remove it', async () => {
    const { client, rpc } = fakeClient();
    expect(await setGroupPhoto(client, 'g1', 'p1')).toEqual(ok(null));
    expect(rpc).toHaveBeenLastCalledWith('set_group_photo', { group: 'g1', photo: 'p1' });
    expect(await setGroupPhoto(client, 'g1', null)).toEqual(ok(null));
    expect(rpc).toHaveBeenLastCalledWith('set_group_photo', { group: 'g1' });
  });

  it('passes a refusal on', async () => {
    const { client } = fakeClient(err('forbidden'));
    expect(await setGroupPhoto(client, 'g1', 'p1')).toEqual(err('forbidden'));
  });
});
