import { ok, type Client } from '@kv/kernel';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import {
  CONVERSATION_PAGE,
  conversationStore,
  INBOX_REJOIN_MS,
  subscribe,
  useConversations,
  watchConversation,
  type Message,
} from '../index';

type Row = { message_id: string; created_at: string };
type Join = {
  topic: string;
  event: string;
  onEvent: (payload: Record<string, unknown>) => void;
  onStatus: (status: string) => void;
  leave: jest.Mock;
};

const at = (n: number) =>
  `2026-12-18T10:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`;
const row = (n: number): Row => ({ message_id: `m${n}`, created_at: at(n) });
const shown = (n: number): Message => ({
  id: `m${n}`,
  senderId: 'a2',
  text: '',
  held: false,
  createdAt: at(n),
  mine: false,
});
const event = (n: number, conversation = 'c1') => ({
  message_id: `m${n}`,
  conversation_id: conversation,
  sender_actor_id: 'a2',
  created_at: at(n),
});

/** A fake client: list_messages pages over `server` like the RPC; realtime records joins. */
function fakeLive(account: string | null = 'acct-1') {
  const server: Row[] = [];
  const conversations: { conversation_id: string; unread_count: number }[] = [];
  const joins: Join[] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'list_conversations') {
      return ok(
        conversations.map((c) => ({
          ...c,
          other_actor_id: 'a2',
          last_message_id: 'm1',
          last_sender_actor_id: 'a2',
          last_at: at(1),
        })),
      );
    }
    const desc = [...server].sort((x, y) => (x.created_at < y.created_at ? 1 : -1));
    const after = args.cursor_at as string | undefined;
    const rows = desc.filter((r) => !after || r.created_at < after).slice(0, 30);
    return ok(rows.map((r) => ({ ...r, sender_actor_id: 'a2', text: 'secret', state: 'sent' })));
  });
  const listen = jest.fn(
    (topic: string, ev: string, onEvent: Join['onEvent'], onStatus: Join['onStatus']) => {
      const leave = jest.fn();
      joins.push({ topic, event: ev, onEvent, onStatus, leave });
      return leave;
    },
  );
  const session = account ? { user: { id: account } } : null;
  const client = {
    rpc,
    auth: { getSession: async () => ({ data: { session }, error: null }) },
    realtime: { listen },
  } as unknown as Client;
  const last = () => joins[joins.length - 1] as Join;
  return { client, rpc, joins, last, server, conversations };
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const listCalls = (rpc: jest.Mock) => rpc.mock.calls.filter((c) => c[0] === 'list_messages').length;

describe('subscribe', () => {
  it("joins the account's inbox once for all listeners and leaves after the last", async () => {
    const { client, joins, last } = fakeLive();
    const one = { onEvent: jest.fn() };
    const two = { onEvent: jest.fn() };
    const stopOne = subscribe(client, one);
    const stopTwo = subscribe(client, two);
    await settle();
    expect(joins).toHaveLength(1);
    expect(last().topic).toBe('inbox:acct-1');
    expect(last().event).toBe('message.sent');

    last().onEvent(event(1, 'c9'));
    last().onEvent({ message_id: 'm2' });
    const expected = { messageId: 'm1', conversationId: 'c9', senderId: 'a2', createdAt: at(1) };
    expect(one.onEvent).toHaveBeenCalledTimes(1);
    expect(one.onEvent).toHaveBeenCalledWith(expected);
    expect(two.onEvent).toHaveBeenCalledWith(expected);

    stopOne();
    expect(last().leave).not.toHaveBeenCalled();
    stopTwo();
    expect(last().leave).toHaveBeenCalledTimes(1);
  });

  it('joins nothing without a session', async () => {
    const { client, joins } = fakeLive(null);
    subscribe(client, { onEvent: jest.fn() })();
    await settle();
    expect(joins).toHaveLength(0);
  });
});

describe('watchConversation', () => {
  it('fetches and appends a new message once and ignores other conversations', async () => {
    const { client, rpc, last, server } = fakeLive();
    server.push(row(1), row(2));
    const onMessages = jest.fn();
    const list = { onEvent: jest.fn() };
    subscribe(client, list);
    watchConversation(client, 'c1', [shown(1), shown(2)], onMessages);
    await settle();
    last().onStatus('SUBSCRIBED');
    await settle();
    expect(onMessages).not.toHaveBeenCalled();

    server.push(row(3));
    last().onEvent(event(3));
    await settle();
    expect(onMessages).toHaveBeenCalledTimes(1);
    expect(onMessages.mock.calls[0]?.[0].map((m: Message) => m.id)).toEqual(['m3']);

    const calls = listCalls(rpc);
    last().onEvent(event(3));
    last().onEvent(event(4, 'c2'));
    await settle();
    expect(listCalls(rpc)).toBe(calls);
    expect(onMessages).toHaveBeenCalledTimes(1);
    expect(list.onEvent).toHaveBeenCalledTimes(3);
  });

  it('fills a gap after a dropped connection, in order, with nothing doubled', async () => {
    const { client, last, server } = fakeLive();
    server.push(row(1));
    const got: string[] = [];
    watchConversation(client, 'c1', [shown(1)], (ms) => got.push(...ms.map((m) => m.id)));
    await settle();
    last().onStatus('SUBSCRIBED');
    await settle();

    last().onStatus('CHANNEL_ERROR');
    for (let n = 2; n <= 40; n++) server.push(row(n));
    last().onStatus('SUBSCRIBED');
    last().onEvent(event(40));
    await settle();
    last().onEvent(event(39));
    await settle();
    expect(got).toEqual(Array.from({ length: 39 }, (_, i) => `m${i + 2}`));
  });

  it('joins again after the channel closes and fills the gap', async () => {
    jest.useFakeTimers();
    try {
      const { client, joins, server } = fakeLive();
      server.push(row(1));
      const got: string[] = [];
      watchConversation(client, 'c1', [shown(1)], (ms) => got.push(...ms.map((m) => m.id)));
      await jest.advanceTimersByTimeAsync(0);
      const first = joins[0] as Join;
      first.onStatus('SUBSCRIBED');
      first.onStatus('CLOSED');
      expect(first.leave).toHaveBeenCalled();
      server.push(row(2));
      await jest.advanceTimersByTimeAsync(INBOX_REJOIN_MS);
      expect(joins).toHaveLength(2);
      joins[1]?.onStatus('SUBSCRIBED');
      await jest.advanceTimersByTimeAsync(0);
      expect(got).toEqual(['m2']);
      // A late close from the old channel leaves the new one alone.
      first.onStatus('CLOSED');
      expect(joins[1]?.leave).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops listening on stop', async () => {
    const { client, last } = fakeLive();
    const watch = watchConversation(client, 'c1', [], jest.fn());
    await settle();
    watch.stop();
    expect(last().leave).toHaveBeenCalledTimes(1);
  });
});

describe('useConversations', () => {
  it('loads, refetches on an inbox event, and leaves on unmount', async () => {
    const { client, last, conversations } = fakeLive();
    conversations.push({ conversation_id: 'c1', unread_count: 0 });
    const { result, unmount } = await renderHook(() => useConversations(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items.map((c) => c.unreadCount)).toEqual([0]);

    conversations[0] = { conversation_id: 'c1', unread_count: 2 };
    await act(async () => last().onEvent(event(5)));
    await waitFor(() => expect(result.current.items.map((c) => c.unreadCount)).toEqual([2]));

    await unmount();
    expect(last().leave).toHaveBeenCalledTimes(1);
  });
});

describe('conversationStore', () => {
  it('keeps pages loaded further down when an event reloads the first page', async () => {
    const { client, rpc, last, conversations } = fakeLive();
    for (let n = 0; n < CONVERSATION_PAGE; n++) {
      conversations.push({ conversation_id: `c${n}`, unread_count: 0 });
    }
    const store = conversationStore(client);
    const stop = store.listen(jest.fn());
    await settle();
    expect(store.get().hasMore).toBe(true);

    const old = { conversation_id: 'old', unread_count: 0, other_actor_id: 'a3' };
    const more = { ...old, last_message_id: 'm0', last_sender_actor_id: 'a3', last_at: at(0) };
    rpc.mockImplementationOnce(async () => ok([more]));
    await store.loadMore();
    conversations[3] = { conversation_id: 'c3', unread_count: 1 };
    last().onEvent(event(9, 'c3'));
    await settle();
    const { items, hasMore } = store.get();
    expect(items).toHaveLength(CONVERSATION_PAGE + 1);
    expect(items.find((c) => c.id === 'c3')?.unreadCount).toBe(1);
    expect(items[items.length - 1]?.id).toBe('old');
    expect(hasMore).toBe(false);
    stop();
    expect(last().leave).toHaveBeenCalledTimes(1);
  });
});
