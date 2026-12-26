import { err, ok, type Client } from '@kv/kernel';

import {
  getPreferences,
  hasUnseen,
  listNotifications,
  markSeen,
  NOTIFICATION_PAGE,
  NOTIFICATION_TYPES,
  pushRoute,
  registerPushToken,
  removePushToken,
  setPreference,
} from '../index';

const ID = '0b5c3a1e-1111-4222-8333-444455556666';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (n: number, over: Record<string, unknown> = {}) => ({
  notification_id: `n${n}`,
  type: 'reply',
  params: { post_id: `p${n}`, comment_id: `c${n}` },
  actor_id: 'a1',
  subject_type: 'post',
  subject_id: `p${n}`,
  seen_at: null,
  created_at: `2026-12-18T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
  ...over,
});

/** A client whose list_notifications answers `rows`, and whose actor_view knows `names`. */
function listClient(rows: unknown, names: Record<string, string | null> = { a1: 'Ada' }) {
  const asked: unknown[][] = [];
  const rpc = jest.fn(async () => rows);
  const view = jest.fn(async (_name: string, query: (q: unknown) => unknown) => {
    let ids: string[] = [];
    const q = {
      in: (_c: string, v: string[]) => {
        ids = v;
        asked.push(v);
        return q;
      },
    };
    query(q);
    return ok(
      ids
        .filter((id) => id in names)
        .map((id) => ({ actor_id: id, kind: 'member', name: names[id] })),
    );
  });
  return { client: { rpc, view } as unknown as Client, rpc, view, asked };
}

describe('listNotifications', () => {
  test('shapes each type with its actor name and where it leads', async () => {
    const { client, rpc, view, asked } = listClient(
      ok([
        row(4, {
          type: 'new_message',
          variant: null,
          params: { conversation_id: 'v1', message_id: 'm1' },
          subject_type: 'conversation',
          subject_id: 'v1',
          seen_at: '2026-12-18T11:00:00Z',
        }),
        row(3),
        row(2, {
          type: 'new_follower',
          variant: null,
          actor_id: 'a2',
          params: {},
          subject_type: 'actor',
          subject_id: 'me',
        }),
        row(1, {
          type: 'join_request',
          variant: null,
          actor_id: 'a3',
          params: { group_id: 'g1', request_id: 'r1' },
          subject_type: 'group',
          subject_id: 'g1',
        }),
        row(0, {
          type: 'claim_decided',
          actor_id: 'pg1',
          params: { claim_id: 'c1', page_id: 'pg1', result: 'rejected' },
          subject_type: 'claim',
          subject_id: 'c1',
        }),
        row(59, { type: 'claim_decided', actor_id: 'pg1', params: { result: 'maybe' } }),
        row(60, {
          type: 'claim_submitted',
          actor_id: 'pg1',
          params: { claim_id: 'c2', page_id: 'pg1' },
          subject_type: 'claim',
          subject_id: 'c2',
        }),
      ]),
      { a1: 'Ada', a2: null, pg1: 'Café' },
    );
    const res = await listNotifications(client);
    expect(rpc).toHaveBeenCalledWith('list_notifications', {});
    expect(view).toHaveBeenCalledTimes(1);
    expect(view.mock.calls[0]?.[0]).toBe('actor_view');
    expect(asked[0]).toEqual(['a1', 'a2', 'a3', 'pg1']);
    expect(res).toEqual(
      ok({
        items: [
          {
            id: 'n4',
            type: 'new_message',
            variant: null,
            actor: { id: 'a1', name: 'Ada' },
            target: { kind: 'conversation', id: 'v1' },
            seenAt: '2026-12-18T11:00:00Z',
            createdAt: '2026-12-18T10:00:04.000Z',
          },
          {
            id: 'n3',
            type: 'reply',
            variant: null,
            actor: { id: 'a1', name: 'Ada' },
            target: { kind: 'post', id: 'p3' },
            seenAt: null,
            createdAt: '2026-12-18T10:00:03.000Z',
          },
          // No name set, and a hidden or gone actor: both have no name.
          {
            id: 'n2',
            type: 'new_follower',
            variant: null,
            actor: { id: 'a2', name: null },
            target: { kind: 'actor', id: 'a2' },
            seenAt: null,
            createdAt: '2026-12-18T10:00:02.000Z',
          },
          {
            id: 'n1',
            type: 'join_request',
            variant: null,
            actor: { id: 'a3', name: null },
            target: { kind: 'group', id: 'g1' },
            seenAt: null,
            createdAt: '2026-12-18T10:00:01.000Z',
          },
          // A decided claim names its result and opens the page; a new one the queue.
          {
            id: 'n0',
            type: 'claim_decided',
            variant: 'rejected',
            actor: { id: 'pg1', name: 'Café' },
            target: { kind: 'actor', id: 'pg1' },
            seenAt: null,
            createdAt: '2026-12-18T10:00:00.000Z',
          },
          {
            id: 'n60',
            type: 'claim_submitted',
            variant: null,
            actor: { id: 'pg1', name: 'Café' },
            target: { kind: 'claims', id: 'c2' },
            seenAt: null,
            createdAt: '2026-12-18T10:00:00.000Z',
          },
        ],
        newestId: 'n4',
        anyUnseen: true,
      }),
    );
  });

  test('an event notice (K85) leads to its event, by its event_id or else its subject', async () => {
    const { client } = listClient(
      ok([
        row(3, {
          type: 'event_changed',
          params: { event_id: 'e1', post_id: 'p1' },
          subject_type: 'event',
          subject_id: 'e1',
        }),
        row(2, { type: 'event_cancelled', params: {}, subject_type: 'event', subject_id: 'e2' }),
        row(1, { type: 'event_reminder', params: { event_id: 'e3' }, subject_type: 'event' }),
      ]),
    );
    const res = await listNotifications(client);
    expect(res.ok && res.value.items.map((i) => [i.type, i.target])).toEqual([
      ['event_changed', { kind: 'event', id: 'e1' }],
      ['event_cancelled', { kind: 'event', id: 'e2' }],
      ['event_reminder', { kind: 'event', id: 'e3' }],
    ]);
  });

  test('a decision about me names nobody, says what it was, and leads somewhere that opens', async () => {
    const own = { actor_id: null, params: {} };
    const { client, view } = listClient(
      ok([
        row(7, { ...own, type: 'warning', subject_type: 'sanction', subject_id: 's1' }),
        row(6, { ...own, type: 'content_hidden', subject_id: 'p6' }),
        row(5, { ...own, type: 'content_hidden', subject_type: 'comment', subject_id: 'c5' }),
        row(4, {
          ...own,
          type: 'join_answer',
          params: { group_id: 'g1', result: 'approved' },
          subject_type: 'group',
          subject_id: 'g1',
        }),
        row(3, {
          ...own,
          type: 'join_answer',
          params: { group_id: 'g2', result: 'declined' },
          subject_type: 'group',
          subject_id: 'g2',
        }),
        // Neither says enough for a sentence.
        row(2, { ...own, type: 'content_hidden', subject_type: 'profile' }),
        row(1, { ...own, type: 'join_answer', params: { group_id: 'g3', result: 'rejected' } }),
      ]),
    );
    const res = await listNotifications(client);
    expect(res.ok && res.value.items.map((i) => [i.type, i.variant, i.actor, i.target])).toEqual([
      ['warning', null, null, { kind: 'rules', id: 's1' }],
      ['content_hidden', 'post', null, { kind: 'rules', id: 'p6' }],
      ['content_hidden', 'comment', null, { kind: 'rules', id: 'c5' }],
      ['join_answer', 'approved', null, { kind: 'answered_group', id: 'g1' }],
      ['join_answer', 'declined', null, { kind: 'answered_group', id: 'g2' }],
    ]);
    expect(view).not.toHaveBeenCalled();
  });

  test('leaves out types this build does not know, and rows with no subject', async () => {
    const { client } = listClient(
      ok([row(2, { type: 'future_type' }), row(1, { params: {}, subject_id: null })]),
    );
    const res = await listNotifications(client);
    expect(res.ok && res.value.items).toEqual([
      expect.objectContaining({ id: 'n1', target: null }),
    ]);
  });

  test('says the newest row and whether any is unseen from what the server sent', async () => {
    const { client } = listClient(
      ok([row(2, { type: 'future_type' }), row(1, { seen_at: '2026-12-18T11:00:00Z' })]),
    );
    const res = await listNotifications(client);
    // The unknown type is not shown, but marking seen still covers it.
    expect(res.ok && [res.value.items.length, res.value.newestId, res.value.anyUnseen]).toEqual([
      1,
      'n2',
      true,
    ]);
  });

  test('a full page gives a cursor that asks for the rows after its last one', async () => {
    const rows = Array.from({ length: NOTIFICATION_PAGE }, (_, i) => row(NOTIFICATION_PAGE - i));
    const { client, rpc } = listClient(ok(rows));
    const res = await listNotifications(client);
    const cursor = res.ok ? res.value.cursor : undefined;
    expect(cursor).toBe('2026-12-18T10:00:01.000Z|n1');
    await listNotifications(client, cursor);
    expect(rpc).toHaveBeenLastCalledWith('list_notifications', {
      cursor_at: '2026-12-18T10:00:01.000Z',
      cursor_id: 'n1',
    });
  });

  test('a short page has no cursor; a bad cursor and refusals come back as errors', async () => {
    const short = await listNotifications(listClient(ok([row(1)])).client);
    expect(short.ok && short.value.cursor).toBeUndefined();
    expect(await listNotifications(listClient(ok([])).client, 'nope')).toEqual(err('invalid'));
    expect(await listNotifications(listClient(err('network')).client)).toEqual(err('network'));
  });

  test('still lists when the names cannot be read', async () => {
    const { client } = listClient(ok([row(1)]));
    (client.view as jest.Mock).mockResolvedValue(err('network'));
    const res = await listNotifications(client);
    expect(res.ok && res.value.items[0]?.actor).toEqual({ id: 'a1', name: null });
  });
});

test('markSeen marks the newest shown and every older one', async () => {
  const { client, rpc } = fakeClient(ok(undefined));
  expect(await markSeen(client, 'n9')).toEqual(ok(null));
  expect(rpc).toHaveBeenCalledWith('mark_seen', { up_to: 'n9' });
  expect(await markSeen(fakeClient(err('not_found')).client, 'n9')).toEqual(err('not_found'));
});

test('hasUnseen is true when any row of the first page is unseen', async () => {
  const seen = { notification_id: 'n1', seen_at: '2026-12-18T10:00:00Z' };
  const some = fakeClient(ok([seen, { notification_id: 'n2', seen_at: null }]));
  expect(await hasUnseen(some.client)).toEqual(ok(true));
  expect(some.rpc).toHaveBeenCalledWith('list_notifications', {});
  expect(await hasUnseen(fakeClient(ok([seen])).client)).toEqual(ok(false));
  expect(await hasUnseen(fakeClient(ok([])).client)).toEqual(ok(false));
  expect(await hasUnseen(fakeClient(err('network')).client)).toEqual(err('network'));
});

describe('preferences', () => {
  test('gives one switch per known type, in the fixed order, leaving out unknown types', async () => {
    const { client, rpc } = fakeClient(
      ok([
        { type: 'reply', on: false },
        { type: 'future_type', on: true },
        { type: 'new_message', on: true },
        { type: 'new_follower', on: true },
        { type: 'join_request', on: false },
        { type: 'join_answer', on: true },
        // Neither has a switch, whatever a server says.
        { type: 'warning', on: true },
        { type: 'content_hidden', on: true },
      ]),
    );
    expect(await getPreferences(client)).toEqual(
      ok([
        { type: 'new_message', on: true },
        { type: 'reply', on: false },
        { type: 'new_follower', on: true },
        { type: 'join_request', on: false },
        { type: 'join_answer', on: true },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('get_preferences', {});
    expect(NOTIFICATION_TYPES).toEqual([
      'new_message',
      'reply',
      'new_follower',
      'join_request',
      'join_answer',
      'claim_decided',
      'claim_submitted',
      'event_changed',
      'event_cancelled',
      'event_reminder',
      'content_hidden',
      'warning',
    ]);
  });

  test('a type the server left out is not shown', async () => {
    const { client } = fakeClient(ok([{ type: 'reply', on: true }]));
    expect(await getPreferences(client)).toEqual(ok([{ type: 'reply', on: true }]));
  });

  test('passes refusals through', async () => {
    expect(await getPreferences(fakeClient(err('network')).client)).toEqual(err('network'));
    expect(await setPreference(fakeClient(err('invalid')).client, 'reply', true)).toEqual(
      err('invalid'),
    );
  });

  test('saves one type at once', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    expect(await setPreference(client, 'new_follower', false)).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('set_preference', { type: 'new_follower', on: false });
  });
});

describe('pushRoute', () => {
  const OTHER = '1c6d4b2f-2222-4333-8444-555566667777';

  it('opens the post for a reply, the follower for a follow, the group for a request', () => {
    expect(pushRoute({ type: 'reply', subject_type: 'post', subject_id: ID })).toBe(`/post/${ID}`);
    expect(
      pushRoute({ type: 'new_follower', subject_type: 'actor', subject_id: OTHER, actor_id: ID }),
    ).toBe(`/actor/${ID}`);
    expect(pushRoute({ type: 'join_request', subject_type: 'group', subject_id: ID })).toBe(
      `/group/manage/${ID}`,
    );
  });

  it('opens the event for an event notice (K85)', () => {
    for (const type of ['event_changed', 'event_cancelled', 'event_reminder']) {
      expect(pushRoute({ type, subject_type: 'event', subject_id: ID })).toBe(`/event/${ID}`);
    }
    expect(pushRoute({ type: 'event_changed', subject_type: 'event', subject_id: 'x' })).toBeNull();
  });

  it('opens the inbox for a decision, which has the sentence', () => {
    for (const [type, subject] of [
      ['join_answer', 'group'],
      ['content_hidden', 'post'],
      ['content_hidden', 'comment'],
      ['warning', 'sanction'],
    ]) {
      expect(pushRoute({ type, subject_type: subject, subject_id: ID })).toBe('/notifications');
    }
  });

  it('opens the conversation for a message', () => {
    expect(pushRoute({ type: 'new_message', subject_type: 'conversation', subject_id: ID })).toBe(
      `/conversation/${ID}`,
    );
  });

  it('opens nothing for anything else', () => {
    expect(pushRoute(null)).toBeNull();
    expect(pushRoute('text')).toBeNull();
    expect(pushRoute({ type: 'reply', subject_type: 'post', subject_id: 'not-an-id' })).toBeNull();
    expect(pushRoute({ type: 'reply', subject_type: 'post', subject_id: `${ID}/x` })).toBeNull();
    expect(pushRoute({ type: 'other', subject_type: 'meeting', subject_id: ID })).toBeNull();
    expect(pushRoute({ type: 'reply', subject_type: 'constructor', subject_id: ID })).toBeNull();
    expect(
      pushRoute({ type: 'new_message', subject_type: 'conversation', subject_id: '../settings' }),
    ).toBeNull();
    expect(
      pushRoute({ type: 'new_message', subject_type: 'conversation', subject_id: `${ID}?x=1` }),
    ).toBeNull();
    // A follow push without its follower opens nothing rather than the member's own profile.
    expect(
      pushRoute({ type: 'new_follower', subject_type: 'actor', subject_id: OTHER }),
    ).toBeNull();
    expect(
      pushRoute({ type: 'new_follower', subject_type: 'actor', subject_id: OTHER, actor_id: 'x' }),
    ).toBeNull();
  });
});

describe('push tokens', () => {
  it('registers a token for this platform', async () => {
    const { client, rpc } = fakeClient();
    expect(await registerPushToken(client, 'ExponentPushToken[x]', 'ios')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('register_push_token', {
      token: 'ExponentPushToken[x]',
      platform: 'ios',
    });
  });

  it('removes a token, and passes on a failure', async () => {
    const { client, rpc } = fakeClient({ ok: false, code: 'network' });
    expect(await removePushToken(client, 'ExponentPushToken[x]')).toEqual({
      ok: false,
      code: 'network',
    });
    expect(rpc).toHaveBeenCalledWith('remove_push_token', { token: 'ExponentPushToken[x]' });
  });
});
