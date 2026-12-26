import { err, ok, type Client } from '@kv/kernel';

import {
  canMessage,
  addToGroupChat,
  CONVERSATION_PAGE,
  createGroupChat,
  getGroupChatMax,
  leaveConversation,
  getMessagePolicy,
  listChatPeople,
  listConversations,
  listMessages,
  markRead,
  MESSAGE_PAGE,
  openDirect,
  send,
  setMessagePolicy,
} from '../index';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const convoRow = (n: number) => ({
  conversation_id: `c${n}`,
  kind: 'direct',
  other_actor_id: `a${n}`,
  other_name: `Name ${n}`,
  other_avatar_media_id: null,
  last_message_id: `m${n}`,
  last_sender_actor_id: `a${n}`,
  last_text: 'hello',
  last_at: `2026-12-1${n % 10}T10:00:00.000Z`,
  unread_count: n,
  title: null,
  closed: false,
});

const messageRow = (n: number) => ({
  message_id: `m${n}`,
  sender_actor_id: 'me',
  text: 'hi',
  state: 'sent',
  created_at: `2026-12-18T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
  mine: true,
});

describe('listConversations', () => {
  it('shapes rows and gives no cursor on a short page', async () => {
    const { client, rpc } = fakeClient(ok([convoRow(1)]));
    const res = await listConversations(client);
    expect(rpc).toHaveBeenCalledWith('list_conversations', {});
    expect(res).toEqual(
      ok({
        items: [
          {
            id: 'c1',
            kind: 'direct',
            other: { id: 'a1', name: 'Name 1', avatarMediaId: null },
            title: null,
            closed: false,
            last: { id: 'm1', senderId: 'a1', text: 'hello', at: '2026-12-11T10:00:00.000Z' },
            unreadCount: 1,
          },
        ],
      }),
    );
  });

  it('gives a cursor on a full page that round-trips to the next call', async () => {
    const rows = Array.from({ length: CONVERSATION_PAGE }, (_, i) => convoRow(i));
    const { client, rpc } = fakeClient(ok(rows));
    const first = await listConversations(client);
    if (!first.ok) throw new Error(first.code);
    expect(typeof first.value.cursor).toBe('string');
    await listConversations(client, first.value.cursor);
    const last = rows[rows.length - 1];
    expect(rpc).toHaveBeenLastCalledWith('list_conversations', {
      cursor_at: last?.last_at,
      cursor_id: last?.last_message_id,
    });
  });

  it('drops malformed rows and passes errors through', async () => {
    const { client } = fakeClient(ok([{ ...convoRow(1), other_actor_id: null }, convoRow(2)]));
    const res = await listConversations(client);
    expect(res.ok && res.value.items.map((c) => c.id)).toEqual(['c2']);
    expect(await listConversations(fakeClient(err('unauthenticated')).client)).toEqual(
      err('unauthenticated'),
    );
  });

  it('lists a group chat by its title, with no single other member', async () => {
    const group = {
      ...convoRow(3),
      kind: 'group_chat',
      other_actor_id: null,
      other_name: null,
      title: 'Supper plans',
      closed: true,
    };
    const res = await listConversations(fakeClient(ok([group, { ...group, title: null }])).client);
    expect(res.ok && res.value.items).toEqual([
      expect.objectContaining({ id: 'c3', kind: 'group_chat', other: null, title: 'Supper plans' }),
    ]);
    expect(res.ok && res.value.items[0]?.closed).toBe(true);
  });

  it('lists a group chat nobody has written in, and pages on from it', async () => {
    const empty = {
      ...convoRow(3),
      kind: 'group_chat',
      other_actor_id: null,
      title: 'Supper plans',
      last_message_id: null,
      last_sender_actor_id: null,
      last_text: null,
    };
    const rows = [
      ...Array.from({ length: CONVERSATION_PAGE - 1 }, (_, i) => convoRow(i + 4)),
      empty,
    ];
    const { client, rpc } = fakeClient(ok(rows));
    const res = await listConversations(client);
    if (!res.ok) throw new Error(res.code);
    expect(res.value.items[CONVERSATION_PAGE - 1]).toMatchObject({ id: 'c3', last: null });
    await listConversations(client, res.value.cursor);
    expect(rpc).toHaveBeenLastCalledWith('list_conversations', {
      cursor_at: empty.last_at,
      cursor_id: 'c3',
    });
    // A direct conversation always has a message.
    const direct = await listConversations(
      fakeClient(ok([{ ...convoRow(1), last_message_id: null }])).client,
    );
    expect(direct.ok && direct.value.items).toEqual([]);
  });

  it('refuses a cursor it did not make, without a call', async () => {
    const { client, rpc } = fakeClient(ok([]));
    expect(await listConversations(client, 'nonsense')).toEqual(err('invalid'));
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('listMessages', () => {
  it('pages newest first with the cursor from the last row', async () => {
    const rows = Array.from({ length: MESSAGE_PAGE }, (_, i) => messageRow(i));
    const { client, rpc } = fakeClient(ok(rows));
    const first = await listMessages(client, 'c1');
    expect(rpc).toHaveBeenCalledWith('list_messages', { conversation: 'c1' });
    if (!first.ok) throw new Error(first.code);
    expect(first.value.items[0]).toEqual({
      id: 'm0',
      senderId: 'me',
      text: 'hi',
      held: false,
      createdAt: '2026-12-18T10:00:00.000Z',
      mine: true,
    });
    await listMessages(client, 'c1', first.value.cursor);
    expect(rpc).toHaveBeenLastCalledWith('list_messages', {
      conversation: 'c1',
      cursor_at: rows[MESSAGE_PAGE - 1]?.created_at,
      cursor_id: `m${MESSAGE_PAGE - 1}`,
    });
  });

  it('marks a held message and ends on a short page', async () => {
    const { client } = fakeClient(ok([{ ...messageRow(1), state: 'held' }]));
    const res = await listMessages(client, 'c1');
    expect(res.ok && res.value).toEqual({
      items: [expect.objectContaining({ id: 'm1', held: true })],
    });
  });

  it('passes not_found through', async () => {
    expect(await listMessages(fakeClient(err('not_found')).client, 'c9')).toEqual(err('not_found'));
  });
});

describe('openDirect and canMessage', () => {
  it('opens a direct conversation with an actor', async () => {
    const { client, rpc } = fakeClient(ok('c1'));
    expect(await openDirect(client, 'a1')).toEqual(ok('c1'));
    expect(rpc).toHaveBeenCalledWith('open_direct', { actor: 'a1' });
  });

  it.each(['not_accepting_messages', 'messages_off', 'rate_limited', 'not_active'])(
    'maps a refusal to %s',
    async (code) => {
      expect(await openDirect(fakeClient(err(code)).client, 'a1')).toEqual(err(code));
    },
  );

  it('asks whether the caller may message an actor', async () => {
    const { client, rpc } = fakeClient(ok(false));
    expect(await canMessage(client, 'a1')).toEqual(ok(false));
    expect(rpc).toHaveBeenCalledWith('can_message', { actor: 'a1' });
  });
});

describe('send', () => {
  it('sends trimmed text and gives the message id', async () => {
    const { client, rpc } = fakeClient(ok('m1'));
    expect(await send(client, 'c1', '  see you soon  ')).toEqual(ok('m1'));
    expect(rpc).toHaveBeenCalledWith('send', { conversation: 'c1', text: 'see you soon' });
  });

  it('refuses blank or too long text without a call', async () => {
    const { client, rpc } = fakeClient(ok('m1'));
    expect(await send(client, 'c1', '   ')).toEqual(err('invalid'));
    expect(await send(client, 'c1', 'x'.repeat(2001))).toEqual(err('invalid'));
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(['not_accepting_messages', 'messages_off', 'rate_limited', 'blocked_term'])(
    'maps a refusal to %s',
    async (code) => {
      expect(await send(fakeClient(err(code)).client, 'c1', 'hi')).toEqual(err(code));
    },
  );
});

describe('markRead', () => {
  it('moves the read cursor', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await markRead(client, 'c1', 'm4')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('mark_read', { conversation: 'c1', up_to: 'm4' });
  });
});

describe('message policy', () => {
  it('reads the policy', async () => {
    const { client, rpc } = fakeClient(ok('following'));
    expect(await getMessagePolicy(client)).toEqual(ok('following'));
    expect(rpc).toHaveBeenCalledWith('get_message_policy', {});
  });

  it('treats an unknown policy as unknown', async () => {
    expect(await getMessagePolicy(fakeClient(ok('friends')).client)).toEqual(err('unknown'));
  });

  it('saves a policy and passes errors through', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await setMessagePolicy(client, 'nobody')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('set_message_policy', { policy: 'nobody' });
    expect(await setMessagePolicy(fakeClient(err('rate_limited')).client, 'everyone')).toEqual(
      err('rate_limited'),
    );
  });
});

describe('group chats', () => {
  it('creates with a trimmed title and each member once', async () => {
    const { client, rpc } = fakeClient(ok('g1'));
    expect(await createGroupChat(client, ['a1', 'a2', 'a1'], '  Supper  ')).toEqual(ok('g1'));
    expect(rpc).toHaveBeenCalledWith('create_group_chat', {
      actor_ids: ['a1', 'a2'],
      title: 'Supper',
    });
  });

  it('refuses a blank or long title, or fewer than two others, without a call', async () => {
    const { client, rpc } = fakeClient(ok('g1'));
    expect(await createGroupChat(client, ['a1', 'a2'], '  ')).toEqual(err('invalid'));
    expect(await createGroupChat(client, ['a1', 'a2'], 'x'.repeat(81))).toEqual(err('invalid'));
    expect(await createGroupChat(client, ['a1', 'a1'], 'Supper')).toEqual(err('invalid'));
    expect(rpc).not.toHaveBeenCalled();
  });

  it('counts the title in characters, not UTF-16 units', async () => {
    const { client, rpc } = fakeClient(ok('g1'));
    const shrimp = '\u{1F990}';
    expect(await createGroupChat(client, ['a1', 'a2'], shrimp.repeat(81))).toEqual(err('invalid'));
    expect(await createGroupChat(client, ['a1', 'a2'], shrimp.repeat(80))).toEqual(ok('g1'));
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('passes the server refusal through', async () => {
    const { client } = fakeClient(err('group_chat_too_large'));
    expect(await createGroupChat(client, ['a1', 'a2'], 'Supper')).toEqual(
      err('group_chat_too_large'),
    );
  });

  it('lists who is in a group chat, a hidden profile without a name', async () => {
    const { client, rpc } = fakeClient(
      ok([
        { actor_id: 'a1', name: 'Ada', avatar_media_id: 'p1', me: true },
        { actor_id: 'a2', name: null, avatar_media_id: null, me: false },
      ]),
    );
    expect(await listChatPeople(client, 'g1')).toEqual(
      ok([
        { id: 'a1', name: 'Ada', avatarMediaId: 'p1', me: true },
        { id: 'a2', name: null, avatarMediaId: null, me: false },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('group_chat_people', { conversation: 'g1' });
    expect(await listChatPeople(fakeClient(err('not_found')).client, 'g1')).toEqual(
      err('not_found'),
    );
  });

  it('adds, leaves and reads the limit', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await addToGroupChat(client, 'g1', 'a3')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('add_to_group_chat', { conversation: 'g1', actor: 'a3' });
    expect(await leaveConversation(client, 'g1')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('leave_conversation', { conversation: 'g1' });
    expect(await getGroupChatMax(fakeClient(ok(10)).client)).toEqual(ok(10));
    expect(await leaveConversation(fakeClient(err('not_found')).client, 'g1')).toEqual(
      err('not_found'),
    );
  });
});
