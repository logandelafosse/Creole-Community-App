import { ok, type Client } from '@kv/kernel';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import {
  CONVERSATION_PAGE,
  conversationStore,
  FIND_PAGES,
  GAP,
  INBOX_REJOIN_MS,
  insertMessages,
  sharedConversations,
  subscribe,
  useConversation,
  useConversations,
  useUnreadTotal,
  watchConversation,
  type Conversation,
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
  let session = account ? { user: { id: account } } : null;
  type AuthListener = (event: string, s: typeof session) => void;
  const authListeners = new Set<AuthListener>();
  /** Sign in as `id`, or out with null, and tell the auth listeners. */
  const signIn = (id: string | null) => {
    session = id ? { user: { id } } : null;
    authListeners.forEach((l) => l(id ? 'SIGNED_IN' : 'SIGNED_OUT', session));
  };
  const auth = {
    getSession: async () => ({ data: { session }, error: null }),
    onAuthStateChange: (l: AuthListener) => {
      authListeners.add(l);
      return { data: { subscription: { unsubscribe: () => authListeners.delete(l) } } };
    },
  };
  const client = { rpc, auth, realtime: { listen } } as unknown as Client;
  const last = () => joins[joins.length - 1] as Join;
  return { client, rpc, joins, last, server, conversations, signIn, authListeners };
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

  it('joins nothing without a session, then joins on sign-in', async () => {
    const { client, joins, signIn } = fakeLive(null);
    const stop = subscribe(client, { onEvent: jest.fn() });
    await settle();
    expect(joins).toHaveLength(0);
    signIn('acct-1');
    await settle();
    expect(joins.map((j) => j.topic)).toEqual(['inbox:acct-1']);
    stop();
  });

  it('leaves on sign-out and moves to the new inbox on an account switch', async () => {
    const { client, joins, last, signIn, authListeners } = fakeLive();
    const onEvent = jest.fn();
    const stop = subscribe(client, { onEvent });
    await settle();
    const first = last();
    signIn(null);
    expect(first.leave).toHaveBeenCalledTimes(1);
    first.onEvent(event(1));
    expect(onEvent).not.toHaveBeenCalled();

    signIn('acct-2');
    await settle();
    expect(joins.map((j) => j.topic)).toEqual(['inbox:acct-1', 'inbox:acct-2']);
    signIn('acct-3');
    expect(joins[1]?.leave).toHaveBeenCalledTimes(1);
    expect(last().topic).toBe('inbox:acct-3');

    stop();
    expect(last().leave).toHaveBeenCalledTimes(1);
    expect(authListeners.size).toBe(0);
  });

  it('lets a sign-in win over a session read that started before it', async () => {
    const { client, joins, signIn } = fakeLive(null);
    let release: (v: unknown) => void = () => undefined;
    const auth = client.auth as unknown as { getSession: () => Promise<unknown> };
    auth.getSession = () => new Promise((r) => (release = r));
    const stop = subscribe(client, { onEvent: jest.fn() });
    signIn('acct-1');
    release({ data: { session: null }, error: null });
    await settle();
    expect(joins.map((j) => j.topic)).toEqual(['inbox:acct-1']);
    expect(joins[0]?.leave).not.toHaveBeenCalled();
    stop();
  });

  it('schedules one rejoin when leaving a closed channel reports CLOSED again', async () => {
    jest.useFakeTimers();
    try {
      const { client, joins } = fakeLive();
      subscribe(client, { onEvent: jest.fn() });
      await jest.advanceTimersByTimeAsync(0);
      const first = joins[0] as Join;
      first.leave.mockImplementation(() => first.onStatus('CLOSED'));
      first.onStatus('CLOSED');
      expect(first.leave).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(INBOX_REJOIN_MS * 2);
      expect(joins).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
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

  it('delivers a message older than the latest shown, once, paging back to it', async () => {
    const { client, rpc, last, server } = fakeLive();
    const ids = Array.from({ length: 40 }, (_, i) => i + 1).filter((n) => n !== 5);
    server.push(...ids.map(row));
    const got: string[][] = [];
    const watch = watchConversation(client, 'c1', ids.map(shown), (ms) =>
      got.push(ms.map((m) => m.id)),
    );
    await settle();
    last().onStatus('SUBSCRIBED');
    await settle();
    expect(got).toEqual([]);

    // Held, then let through: announced now with its first time, behind m40.
    server.push(row(5));
    last().onEvent(event(5));
    await settle();
    expect(got).toEqual([['m5']]);
    const calls = listCalls(rpc);
    last().onEvent(event(5));
    await watch.refresh();
    expect(got).toEqual([['m5']]);
    expect(listCalls(rpc)).toBe(calls + 1);
  });

  it('reports a gap longer than a catch-up reads', async () => {
    const { client, last, server } = fakeLive();
    server.push(row(1));
    const got: string[] = [];
    const onError = jest.fn();
    watchConversation(client, 'c1', [shown(1)], (ms) => got.push(...ms.map((m) => m.id)), onError);
    await settle();
    for (let n = 2; n <= 400; n++) server.push(row(n));
    last().onStatus('SUBSCRIBED');
    await settle();
    expect(onError).toHaveBeenCalledWith(GAP);
    expect(got).toHaveLength(300);
    expect(got[got.length - 1]).toBe('m400');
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

describe('conversationStore drop and add', () => {
  /** A store listing g1 and c1, with the next list_conversations held until released. */
  async function held() {
    const live = fakeLive();
    live.conversations.push({ conversation_id: 'g1', unread_count: 0 });
    live.conversations.push({ conversation_id: 'c1', unread_count: 0 });
    const store = conversationStore(live.client);
    const stop = store.listen(jest.fn());
    await settle();
    return { ...live, store, stop };
  }
  const ids = (store: ReturnType<typeof conversationStore>) => store.get().items.map((c) => c.id);
  const fresh: Conversation = {
    id: 'new',
    kind: 'group_chat',
    other: null,
    title: 'Supper',
    closed: false,
    last: null,
    unreadCount: 0,
  };

  it('keeps a left chat out when a list read started before the drop answers', async () => {
    const { rpc, store, stop } = await held();
    const real = rpc.getMockImplementation() as NonNullable<
      ReturnType<typeof rpc.getMockImplementation>
    >;
    let release: () => void = () => undefined;
    rpc.mockImplementationOnce(
      (name, args) => new Promise((r) => (release = () => void real(name, args).then(r))),
    );
    const reading = store.refresh();
    const undo = store.drop('g1');
    release();
    await act(async () => reading);
    expect(ids(store)).toEqual(['c1']);
    await act(async () => store.refresh());
    expect(ids(store)).toEqual(['c1']);
    undo();
    expect(ids(store)).toEqual(['g1', 'c1']);
    stop();
  });

  it('a reset between drop and undo forgets both', async () => {
    const { store, signIn, stop } = await held();
    const undo = store.drop('g1');
    await act(async () => signIn('acct-b'));
    await waitFor(() => expect(ids(store)).toEqual(['g1', 'c1']));
    undo();
    expect(ids(store)).toEqual(['g1', 'c1']);
    stop();
  });

  it('keeps an added chat at the top until the server lists it, and a reset forgets it', async () => {
    const { store, conversations, signIn, stop } = await held();
    store.add(fresh);
    expect(ids(store)).toEqual(['new', 'g1', 'c1']);
    await act(async () => store.refresh());
    expect(ids(store)).toEqual(['new', 'g1', 'c1']);
    conversations.push({ conversation_id: 'new', unread_count: 1 });
    await act(async () => store.refresh());
    expect(ids(store)).toEqual(['g1', 'c1', 'new']);
    expect(store.get().items[2]?.last).not.toBeNull();

    conversations.pop();
    store.add({ ...(store.get().items[2] as Conversation), id: 'other', last: null });
    await act(async () => signIn('acct-b'));
    await waitFor(() => expect(ids(store)).toEqual(['g1', 'c1']));
    stop();
  });

  it('adds nothing while nobody listens, so the next account never sees it', async () => {
    const { store, stop } = await held();
    stop();
    store.add(fresh);
    const again = store.listen(jest.fn());
    await settle();
    expect(ids(store)).toEqual(['g1', 'c1']);
    again();
  });
});

describe('a conversation further down the list', () => {
  const PAGES = 8;
  /** list_conversations over PAGES full pages: conversation `n` is c<n>, message m<n>. */
  function many() {
    const live = fakeLive();
    const calls = () => live.rpc.mock.calls.filter((c) => c[0] === 'list_conversations').length;
    const real = live.rpc.getMockImplementation() as NonNullable<
      ReturnType<typeof live.rpc.getMockImplementation>
    >;
    live.rpc.mockImplementation(async (name, args) => {
      if (name !== 'list_conversations') return real(name, args);
      const from = args.cursor_id ? Number(String(args.cursor_id).slice(1)) + 1 : 0;
      const size = Math.min(CONVERSATION_PAGE, PAGES * CONVERSATION_PAGE - from);
      return ok(
        Array.from({ length: size }, (_, i) => ({
          conversation_id: `c${from + i}`,
          other_actor_id: 'a2',
          last_message_id: `m${from + i}`,
          last_sender_actor_id: 'a2',
          last_at: at(500 - from - i),
          unread_count: 0,
        })),
      ) as never;
    });
    return { ...live, calls };
  }

  it('is looked for page by page, once for all who show it', async () => {
    const { client, calls } = many();
    const id = `c${CONVERSATION_PAGE * 2 + 1}`;
    const { result, unmount } = await renderHook(() => [
      useConversation(client, id),
      useConversation(client, id),
    ]);
    await waitFor(() => expect(result.current.map((c) => c?.id)).toEqual([id, id]));
    expect(calls()).toBe(3);
    await unmount();
  });

  it('stops after a few pages, and at a page that fails', async () => {
    const { client, rpc, calls } = many();
    const store = conversationStore(client);
    const stop = store.listen(jest.fn());
    await settle();
    const before = calls();
    await store.find('none');
    expect(calls() - before).toBe(FIND_PAGES);
    rpc.mockImplementationOnce(async () => ({ ok: false, code: 'network' }) as never);
    await store.find('none');
    expect(calls() - before).toBe(FIND_PAGES + 1);
    stop();
  });

  it('is not looked for once I leave it, or for the next account', async () => {
    const { client, rpc, calls, signIn } = many();
    const store = conversationStore(client);
    const stop = store.listen(jest.fn());
    await settle();
    store.drop('c1');
    const before = calls();
    await store.find('c1');
    expect(calls()).toBe(before);

    const real = rpc.getMockImplementation()!;
    let release: () => void = () => undefined;
    rpc.mockImplementationOnce(
      (name, args) => new Promise((r) => (release = () => void real(name, args).then(r))),
    );
    const looking = store.find('none');
    await act(async () => signIn('acct-b'));
    const after = calls();
    release();
    await act(async () => looking);
    expect(calls()).toBe(after);
    expect(store.get().items).toHaveLength(CONVERSATION_PAGE);
    stop();
  });
});

describe('shared conversation list and unread total', () => {
  it('gives one store per client, sums unread counts, and clears one on markSeen', async () => {
    const { client, rpc, conversations } = fakeLive();
    conversations.push({ conversation_id: 'c1', unread_count: 2 });
    conversations.push({ conversation_id: 'c2', unread_count: 3 });
    expect(sharedConversations(client)).toBe(sharedConversations(client));
    const { result } = await renderHook(() => useUnreadTotal(client));
    await waitFor(() => expect(result.current).toBe(5));
    const list = await renderHook(() => useConversations(client));
    expect(list.result.current.items).toHaveLength(2);
    expect(rpc.mock.calls.filter((c) => c[0] === 'list_conversations')).toHaveLength(1);
    await act(async () => sharedConversations(client).markSeen('c2'));
    expect(result.current).toBe(2);
    expect(list.result.current.items.find((c) => c.id === 'c2')?.unreadCount).toBe(0);
  });

  it("drops one account's conversations and badge when another signs in", async () => {
    const { client, conversations, signIn } = fakeLive('acct-a');
    conversations.push({ conversation_id: 'ca', unread_count: 4 });
    const store = sharedConversations(client);
    const { result } = await renderHook(() => useUnreadTotal(client));
    await waitFor(() => expect(result.current).toBe(4));

    conversations.length = 0;
    await act(async () => signIn(null));
    expect(store.get().items).toEqual([]);
    expect(result.current).toBe(0);

    conversations.push({ conversation_id: 'cb', unread_count: 1 });
    await act(async () => signIn('acct-b'));
    await waitFor(() => expect(store.get().items.map((c) => c.id)).toEqual(['cb']));
    expect(result.current).toBe(1);
  });

  it('forgets the list when the last watcher leaves', async () => {
    const { client, conversations } = fakeLive();
    conversations.push({ conversation_id: 'c1', unread_count: 2 });
    const store = conversationStore(client);
    const stop = store.listen(jest.fn());
    await settle();
    expect(store.get().items).toHaveLength(1);
    stop();
    expect(store.get()).toEqual({ items: [], loading: true, error: null, hasMore: false });
  });

  it('drops a read that was in flight when the account changed', async () => {
    const { client, rpc, conversations, signIn } = fakeLive('acct-a');
    let answer: (v: Awaited<ReturnType<typeof rpc>>) => void = () => undefined;
    rpc.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const store = conversationStore(client);
    const stop = store.listen(jest.fn());
    await settle();
    await act(async () => signIn('acct-b'));
    conversations.push({ conversation_id: 'cb', unread_count: 0 });
    const stale = { conversation_id: 'ca', unread_count: 9, other_actor_id: 'a2' };
    await act(async () =>
      answer(ok([{ ...stale, last_message_id: 'm1', last_sender_actor_id: 'a2', last_at: at(1) }])),
    );
    await settle();
    expect(store.get().items.map((c) => c.id)).toEqual(['cb']);
    stop();
  });

  it('is zero without a client', async () => {
    const { result } = await renderHook(() => useUnreadTotal(null));
    expect(result.current).toBe(0);
  });
});

describe('insertMessages', () => {
  it('puts new messages in time order, newest first, once each', () => {
    const list = insertMessages([shown(5), shown(3)], [shown(4), shown(6), shown(3)]);
    expect(list.map((m) => m.id)).toEqual(['m6', 'm5', 'm4', 'm3']);
  });
});
