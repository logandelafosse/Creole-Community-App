// Messaging: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Direct messages and the message policy (K64). The server decides who may
// write to whom (messaging.may_send); refusals come back as codes such as
// not_accepting_messages, messages_off and rate_limited. Message text is never
// logged or reported: results carry it to the caller and nowhere else.
import { err, ok, type Client, type Page, type Result } from '@kv/kernel';
import { useEffect, useSyncExternalStore } from 'react';

/** Who may start writing to me: anyone, members I follow, or nobody. */
export type MessagePolicy = 'everyone' | 'following' | 'nobody';

export const MESSAGE_POLICIES: readonly MessagePolicy[] = ['everyone', 'following', 'nobody'];

/** The server's page sizes (messaging.list_conversations and list_messages). */
export const CONVERSATION_PAGE = 20;
export const MESSAGE_PAGE = 30;

/** The longest message the server takes. */
export const MAX_MESSAGE = 2000;

/**
 * Refusals that mean writing won't work now, whatever I type: the other
 * member's policy or a block (not_accepting_messages), my own policy
 * (messages_off), or a paused account.
 */
export const SEND_STOPS: readonly string[] = [
  'not_accepting_messages',
  'messages_off',
  'suspended',
  'conversation_closed',
];

/** The longest group chat name the server takes. */
export const GROUP_TITLE_MAX = 80;

/** A group chat holds its creator and at least this many others. */
export const GROUP_MIN_OTHERS = 2;

export type ConversationKind = 'direct' | 'group_chat';

/** A conversation in my list and the latest message I can see in it. */
export type Conversation = {
  id: string;
  kind: ConversationKind;
  /**
   * The other member of a direct conversation; null for a group chat. A hidden
   * profile has no name or photo.
   */
  other: { id: string; name: string | null; avatarMediaId: string | null } | null;
  /** A group chat's name; null for a direct conversation. */
  title: string | null;
  /** A group chat everyone else left: readable, but it takes no messages. */
  closed: boolean;
  /** Null only for a group chat with no message I can see, such as a new one. */
  last: { id: string; senderId: string; text: string; at: string } | null;
  unreadCount: number;
};

export type Message = {
  id: string;
  senderId: string;
  text: string;
  /** Held by the word filter: only its sender sees it, and nobody is told. */
  held: boolean;
  createdAt: string;
  mine: boolean;
};

const isPolicy = (v: unknown): v is MessagePolicy => MESSAGE_POLICIES.includes(v as MessagePolicy);

// A page carries on from the last row's time and id. Callers get them as one
// opaque string and hand it back unchanged.
const SEP = '|';

function decode(cursor: string | undefined): Result<{ cursor_at?: string; cursor_id?: string }> {
  if (cursor === undefined) return ok({});
  const at = cursor.lastIndexOf(SEP);
  if (at <= 0 || at === cursor.length - 1) return err('invalid');
  return ok({ cursor_at: cursor.slice(0, at), cursor_id: cursor.slice(at + 1) });
}

/** The page, with a cursor only when the server filled it (there may be more). */
function page<T>(items: T[], size: number, rows: { at: string; id: string }[]): Page<T> {
  const last = rows[rows.length - 1];
  return rows.length === size && last ? { items, cursor: `${last.at}${SEP}${last.id}` } : { items };
}

/** My conversations, latest message first, each with its unread count. */
export async function listConversations(
  client: Client,
  cursor?: string,
): Promise<Result<Page<Conversation>>> {
  const after = decode(cursor);
  if (!after.ok) return after;
  const res = await client.rpc('list_conversations', after.value);
  if (!res.ok) return res;
  const items: Conversation[] = [];
  for (const r of res.value) {
    if (!r.conversation_id || !r.last_at) continue;
    const group = r.kind === 'group_chat';
    if (group ? !r.title : !r.other_actor_id || !r.last_message_id) continue;
    items.push({
      id: r.conversation_id,
      kind: group ? 'group_chat' : 'direct',
      other: group
        ? null
        : {
            id: r.other_actor_id,
            name: r.other_name ?? null,
            avatarMediaId: r.other_avatar_media_id ?? null,
          },
      title: group ? r.title : null,
      closed: r.closed ?? false,
      last: r.last_message_id
        ? {
            id: r.last_message_id,
            senderId: r.last_sender_actor_id,
            text: r.last_text ?? '',
            at: r.last_at,
          }
        : null,
      unreadCount: r.unread_count ?? 0,
    });
  }
  // The cursor comes from the last row the server sent, before dropping malformed
  // ones. A group chat with no message has its own id in the message's place.
  const rows = res.value.map((r) => ({
    at: r.last_at,
    id: r.last_message_id || r.conversation_id,
  }));
  return ok(page(items, CONVERSATION_PAGE, rows));
}

/** Messages in a conversation I take part in, newest first. `not_found` otherwise. */
export async function listMessages(
  client: Client,
  conversationId: string,
  cursor?: string,
): Promise<Result<Page<Message>>> {
  const after = decode(cursor);
  if (!after.ok) return after;
  const res = await client.rpc('list_messages', { conversation: conversationId, ...after.value });
  if (!res.ok) return res;
  const items: Message[] = [];
  for (const r of res.value) {
    if (!r.message_id || !r.sender_actor_id || !r.created_at) continue;
    items.push({
      id: r.message_id,
      senderId: r.sender_actor_id,
      text: r.text ?? '',
      held: r.state === 'held',
      createdAt: r.created_at,
      mine: r.mine ?? false,
    });
  }
  const rows = res.value.map((r) => ({ at: r.created_at, id: r.message_id }));
  return ok(page(items, MESSAGE_PAGE, rows));
}

/** Whether I may write to `actorId` now, for showing a profile's Message button. */
export async function canMessage(client: Client, actorId: string): Promise<Result<boolean>> {
  return client.rpc('can_message', { actor: actorId });
}

/**
 * The direct conversation with `actorId`, opened if new. Call it only from a
 * profile's Message button: open existing threads from listConversations,
 * because open_direct counts against the message rate limit.
 */
export async function openDirect(client: Client, actorId: string): Promise<Result<string>> {
  return client.rpc('open_direct', { actor: actorId });
}

/** Write in a conversation. Gives the new message's id; a repeat with the same `key`, the first's. */
export async function send(
  client: Client,
  conversationId: string,
  text: string,
  key?: string,
): Promise<Result<string>> {
  const clean = text.trim();
  if (!clean || clean.length > MAX_MESSAGE) return err('invalid');
  return client.rpc('send', {
    conversation: conversationId,
    text: clean,
    ...(key ? { key } : {}),
  });
}

/**
 * Start a group chat with `actorIds` (at least two others, me left out) named
 * `title`. Refusals: group_chat_too_large above the limit (getGroupChatMax),
 * not_accepting_messages when I may not add someone (one code, so a block is
 * never revealed).
 */
export async function createGroupChat(
  client: Client,
  actorIds: readonly string[],
  title: string,
): Promise<Result<string>> {
  const clean = title.trim();
  const ids = [...new Set(actorIds)];
  // Counted in characters, as the server counts them, not UTF-16 units.
  if (!clean || [...clean].length > GROUP_TITLE_MAX || ids.length < GROUP_MIN_OTHERS) {
    return err('invalid');
  }
  return client.rpc('create_group_chat', { actor_ids: ids, title: clean });
}

/** Someone in a group chat. A hidden profile has no name or photo. */
export type ChatPerson = {
  id: string;
  name: string | null;
  avatarMediaId: string | null;
  me: boolean;
};

/**
 * The people in a group chat I take part in, by name. Leaves out anyone with a
 * block either way with me (we don't see each other's messages there).
 */
export async function listChatPeople(
  client: Client,
  conversationId: string,
): Promise<Result<ChatPerson[]>> {
  const res = await client.rpc('group_chat_people', { conversation: conversationId });
  if (!res.ok) return res;
  return ok(
    res.value.map((p) => ({
      id: p.actor_id,
      name: p.name ?? null,
      avatarMediaId: p.avatar_media_id ?? null,
      me: p.me,
    })),
  );
}

/**
 * Add someone to a group chat I made, on the same terms as a direct message.
 * `forbidden` in a chat someone else made; someone who left can't be added
 * again (not_accepting_messages).
 */
export async function addToGroupChat(
  client: Client,
  conversationId: string,
  actorId: string,
): Promise<Result<null>> {
  const res = await client.rpc('add_to_group_chat', {
    conversation: conversationId,
    actor: actorId,
  });
  return res.ok ? ok(null) : res;
}

/** Leave a group chat. When one person is left, the chat closes. */
export async function leaveConversation(
  client: Client,
  conversationId: string,
): Promise<Result<null>> {
  const res = await client.rpc('leave_conversation', { conversation: conversationId });
  return res.ok ? ok(null) : res;
}

/** The most people a group chat holds, me included. */
export async function getGroupChatMax(client: Client): Promise<Result<number>> {
  return client.rpc('group_chat_max', {});
}

/** Mark a conversation read up to a message I can see. Never moves back. */
export async function markRead(
  client: Client,
  conversationId: string,
  upTo: string,
): Promise<Result<null>> {
  const res = await client.rpc('mark_read', { conversation: conversationId, up_to: upTo });
  return res.ok ? ok(null) : res;
}

export async function getMessagePolicy(client: Client): Promise<Result<MessagePolicy>> {
  const res = await client.rpc('get_message_policy', {});
  if (!res.ok) return res;
  return isPolicy(res.value) ? ok(res.value) : err('unknown');
}

export async function setMessagePolicy(
  client: Client,
  policy: MessagePolicy,
): Promise<Result<null>> {
  const res = await client.rpc('set_message_policy', { policy });
  return res.ok ? ok(null) : res;
}

// Live delivery (K66) ------------------------------------------------------------
// The database broadcasts `message.sent` to each other participant's private
// channel `inbox:<account_id>`, with ids only. One channel per account serves
// the conversation list and an open conversation, which fetches the text with
// listMessages. Events can be lost while the channel is down, so every join
// (the first one too) is a cue to catch up from the server.

/** A new message for me, as my inbox announces it. It has no text. */
export type InboxEvent = {
  messageId: string;
  conversationId: string;
  senderId: string;
  createdAt: string;
};

export type InboxListener = {
  onEvent(event: InboxEvent): void;
  /** Each time the inbox joins, the first time too: events before it may be missing. */
  onJoin?(): void;
};

/** How long to wait before joining again after the server closed the channel. */
export const INBOX_REJOIN_MS = 5000;

type Hub = {
  listeners: Set<InboxListener>;
  joined: boolean;
  /** The account whose inbox the hub is on (joining, joined or waiting to rejoin). */
  account: string | null;
  /** Counts joins and leaves, so a channel left behind can't act on the current one. */
  gen: number;
  leave: (() => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
  stopAuth: () => void;
};

// Realtime gives one channel per topic per client, so listeners share it.
const hubs = new WeakMap<Client, Hub>();

async function signedInAccount(client: Client): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

function inboxEvent(p: Record<string, unknown>): InboxEvent | null {
  const { message_id, conversation_id, sender_actor_id, created_at } = p;
  if (typeof message_id !== 'string' || typeof conversation_id !== 'string') return null;
  if (typeof sender_actor_id !== 'string' || typeof created_at !== 'string') return null;
  return {
    messageId: message_id,
    conversationId: conversation_id,
    senderId: sender_actor_id,
    createdAt: created_at,
  };
}

/** Leave the channel and forget the account; late statuses from it are ignored. */
function drop(hub: Hub): void {
  hub.gen++;
  hub.joined = false;
  hub.account = null;
  if (hub.timer) clearTimeout(hub.timer);
  hub.timer = null;
  const leave = hub.leave;
  hub.leave = null;
  leave?.();
}

function join(client: Client, hub: Hub, account: string): void {
  hub.account = account;
  const gen = ++hub.gen;
  const live = () => hubs.get(client) === hub && hub.gen === gen;
  const each = (f: (l: InboxListener) => void) => [...hub.listeners].forEach(f);
  hub.leave = client.realtime.listen(
    `inbox:${account}`,
    'message.sent',
    (payload) => {
      const e = inboxEvent(payload);
      if (e && live()) each((l) => l.onEvent(e));
    },
    (status) => {
      if (!live()) return;
      hub.joined = status === 'SUBSCRIBED';
      if (hub.joined) each((l) => l.onJoin?.());
      // Realtime rejoins by itself after an error, but not after the server closes.
      if (status !== 'CLOSED') return;
      // Retire this channel before leaving it: leaving a closed channel can
      // report CLOSED again at once, and that must not schedule a second rejoin.
      hub.gen++;
      const leave = hub.leave;
      hub.leave = null;
      hub.timer = setTimeout(() => {
        hub.timer = null;
        void joinInbox(client, hub);
      }, INBOX_REJOIN_MS);
      leave?.();
    },
  );
}

/** Join the signed-in account's inbox, unless the hub is already on it. */
async function joinInbox(client: Client, hub: Hub): Promise<void> {
  // An auth change while the session is read wins: it has already moved the hub.
  const gen = hub.gen;
  const now = await signedInAccount(client);
  if (hubs.get(client) !== hub || hub.gen !== gen) return;
  if (now && now === hub.account && (hub.leave || hub.timer)) return;
  drop(hub);
  if (now) join(client, hub, now);
}

/**
 * Hear new messages for the signed-in member. Joins their private inbox on the
 * first call and leaves it after the last listener stops. Follows the session:
 * signing out leaves the inbox, and signing in (as anyone) joins theirs.
 * Gives the stop.
 */
export function subscribe(client: Client, listener: InboxListener): () => void {
  let hub = hubs.get(client);
  if (!hub) {
    const fresh: Hub = {
      listeners: new Set(),
      joined: false,
      account: null,
      gen: 0,
      leave: null,
      timer: null,
      stopAuth: () => undefined,
    };
    hub = fresh;
    hubs.set(client, fresh);
    const { data } = client.auth.onAuthStateChange((event, session) => {
      const id = event === 'SIGNED_OUT' ? null : (session?.user.id ?? null);
      if (hubs.get(client) !== fresh || id === fresh.account) return;
      drop(fresh);
      if (id) join(client, fresh, id);
    });
    fresh.stopAuth = () => data.subscription.unsubscribe();
    void joinInbox(client, fresh);
  }
  const own = hub;
  own.listeners.add(listener);
  if (own.joined) listener.onJoin?.();
  return () => {
    if (!own.listeners.delete(listener) || own.listeners.size > 0) return;
    hubs.delete(client);
    own.stopAuth();
    drop(own);
  };
}

/** Runs `task` one at a time; calls made meanwhile fold into one more run. */
function serial(task: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await task();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

type Place = { id: string; createdAt: string };

/** Whether `a` comes after `b` in the server's order (time, then id). */
const newer = (a: Place, b: Place) =>
  a.createdAt === b.createdAt ? a.id > b.id : a.createdAt > b.createdAt;

/**
 * `shown` (newest first) with `fresh` put in time order, each message once.
 * Live messages can be older than ones already shown, so never just append.
 */
export function insertMessages(shown: readonly Message[], fresh: readonly Message[]): Message[] {
  const byId = new Map(shown.map((m) => [m.id, m]));
  fresh.forEach((m) => byId.set(m.id, m));
  return [...byId.values()].sort((a, b) => (newer(a, b) ? -1 : 1));
}

const older = (a: Place | null, b: Place | null) => (a && b ? (newer(a, b) ? b : a) : (a ?? b));

/** The most pages a catch-up reads before it gives the rest up to the screen. */
const CATCH_UP_PAGES = 10;

/** The error code `watchConversation` gives when a catch-up could not reach back far enough. */
export const GAP = 'gap';

export type ConversationWatch = {
  /** Fetch what is new now, for example right after I send. */
  refresh(): Promise<void>;
  stop(): void;
};

/**
 * Live messages for an open conversation. `shown` is what the screen already
 * has; `onMessages` gets each message it lacks once, sorted oldest first,
 * whether an event announced it or a catch-up after a join found it. A message
 * can be older than ones already shown (a held message let through later keeps
 * its first time, and commits can land out of order), so insert each in time
 * order rather than appending. Errors go to `onError` as codes; `GAP` means
 * more was missing than a catch-up reads, so reload the conversation.
 */
export function watchConversation(
  client: Client,
  conversationId: string,
  shown: readonly Message[],
  onMessages: (messages: Message[]) => void,
  onError?: (code: string) => void,
): ConversationWatch {
  const seen = new Set(shown.map((m) => m.id));
  let latest = shown.reduce<Place | null>((a, m) => (a && !newer(m, a) ? a : m), null);
  // The oldest announced message not yet fetched: a catch-up reads back to it.
  let target: Place | null = null;
  let stopped = false;

  const refresh = serial(async () => {
    const want = target;
    const bound = older(want, latest);
    target = null;
    const found = new Map<string, Message>();
    let cursor: string | undefined;
    let reached = false;
    for (let n = 0; n < CATCH_UP_PAGES; n++) {
      const res = await listMessages(client, conversationId, cursor);
      if (stopped) return;
      if (!res.ok) {
        // Keep the announced place, so the next refresh still reads back to it.
        target = older(target, want);
        return onError?.(res.code);
      }
      const items = res.value.items;
      items.forEach((m) => seen.has(m.id) || found.set(m.id, m));
      // Newest first: stop once a page reaches the bound, or at the end.
      reached = !bound || !res.value.cursor || items.some((m) => !newer(m, bound));
      if (reached) break;
      cursor = res.value.cursor;
    }
    const list = [...found.values()].sort((a, b) => (newer(a, b) ? 1 : -1));
    list.forEach((m) => seen.add(m.id));
    const last = list[list.length - 1];
    if (last && (!latest || newer(last, latest))) latest = last;
    if (list.length) onMessages(list);
    if (!reached) onError?.(GAP);
  });

  const stopListening = subscribe(client, {
    onEvent: (e) => {
      if (e.conversationId !== conversationId || seen.has(e.messageId)) return;
      target = older(target, { id: e.messageId, createdAt: e.createdAt });
      void refresh();
    },
    onJoin: () => void refresh(),
  });
  return {
    refresh,
    stop: () => {
      stopped = true;
      stopListening();
    },
  };
}

export type ConversationList = {
  items: Conversation[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
};

export type ConversationStore = {
  get(): ConversationList;
  /** Watch for changes; the first watcher loads the list and joins my inbox. */
  listen(onChange: () => void): () => void;
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  /** Show a conversation as read at once, after markRead, until the next reload. */
  markSeen(conversationId: string): void;
  /**
   * Take a conversation out of the list at once (leaving it), and keep it out
   * of later reads. Gives the undo.
   */
  drop(conversationId: string): () => void;
  /**
   * Show a group chat I just started, at the top until the next read lists it.
   */
  add(conversation: Conversation): void;
  /** Load more pages until the list has this conversation, up to FIND_PAGES. */
  find(conversationId: string): Promise<void>;
};

/** The most pages `find` loads for a conversation further down the list. */
export const FIND_PAGES = 5;

type Loaded = { items: Conversation[]; cursor?: string; pages: number; error: string | null };

/**
 * My conversation list, kept live: a new message or a rejoin reloads the first
 * page, which moves that conversation up with its new unread count. Pages
 * already loaded below stay.
 */
export function conversationStore(client: Client): ConversationStore {
  let cur: Loaded = { items: [], pages: 0, error: null };
  let snapshot: ConversationList = { items: [], loading: true, error: null, hasMore: false };
  const watchers = new Set<() => void>();
  let stop: (() => void) | null = null;
  // Counts resets, so a read started for an earlier account is dropped.
  let gen = 0;
  // The account the list is for; undefined until known.
  let account: string | null | undefined;
  // Left (or leaving): reads that answer later must not bring these back.
  const dropped = new Set<string>();
  // Started here and not yet listed by the server.
  const added = new Map<string, Conversation>();
  const finding = new Map<string, Promise<void>>();
  const put = (next: Loaded) => {
    next = { ...next, items: next.items.filter((c) => !dropped.has(c.id)) };
    cur = next;
    snapshot = { items: next.items, loading: false, error: next.error, hasMore: !!next.cursor };
    watchers.forEach((w) => w());
  };
  /** Forget everything loaded, so no account sees another's conversations. */
  const reset = () => {
    gen++;
    dropped.clear();
    added.clear();
    cur = { items: [], pages: 0, error: null };
    snapshot = { items: [], loading: true, error: null, hasMore: false };
    watchers.forEach((w) => w());
  };

  const refresh = serial(async () => {
    const g = gen;
    const res = await listConversations(client);
    // Nobody watching (all left, or a reset since): keep the store empty.
    if (g !== gen || !stop) return;
    if (!res.ok) return put({ ...cur, error: res.code });
    const ids = new Set(res.value.items.map((c) => c.id));
    ids.forEach((id) => added.delete(id));
    const rest = cur.items.filter((c) => !ids.has(c.id) && !added.has(c.id));
    // Keep the cursor of pages loaded further down.
    const cursor = cur.pages > 1 ? cur.cursor : res.value.cursor;
    put({
      items: [...added.values(), ...res.value.items, ...rest],
      cursor,
      pages: Math.max(cur.pages, 1),
      error: null,
    });
  });

  const loadMore = serial(async () => {
    if (!cur.cursor) return;
    const g = gen;
    const res = await listConversations(client, cur.cursor);
    // Nobody watching (all left, or a reset since): keep the store empty.
    if (g !== gen || !stop) return;
    if (!res.ok) return put({ ...cur, error: res.code });
    const ids = new Set(cur.items.map((c) => c.id));
    res.value.items.forEach((c) => added.delete(c.id));
    const items = [...cur.items, ...res.value.items.filter((c) => !ids.has(c.id))];
    put({ items, cursor: res.value.cursor, pages: cur.pages + 1, error: null });
  });

  return {
    get: () => snapshot,
    listen: (onChange) => {
      watchers.add(onChange);
      if (!stop) {
        void refresh();
        const stopInbox = subscribe(client, {
          onEvent: () => void refresh(),
          onJoin: () => void refresh(),
        });
        // Signing out, or in as someone else, clears the list before it reloads.
        const { data } = client.auth.onAuthStateChange((event, session) => {
          const id = event === 'SIGNED_OUT' ? null : (session?.user.id ?? null);
          const changed = account !== undefined && id !== account;
          account = id;
          if (!changed) return;
          reset();
          if (id) void refresh();
        });
        void signedInAccount(client).then((id) => {
          if (account === undefined) account = id;
        });
        stop = () => {
          data.subscription.unsubscribe();
          stopInbox();
        };
      }
      return () => {
        watchers.delete(onChange);
        if (watchers.size || !stop) return;
        stop();
        stop = null;
        account = undefined;
        reset();
      };
    },
    refresh,
    loadMore,
    markSeen: (id) => {
      if (!cur.items.some((c) => c.id === id && c.unreadCount > 0)) return;
      put({ ...cur, items: cur.items.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)) });
    },
    drop: (id) => {
      const at = cur.items.findIndex((c) => c.id === id);
      const gone = cur.items[at];
      const g = gen;
      dropped.add(id);
      if (gone) put(cur);
      return () => {
        if (g !== gen) return;
        dropped.delete(id);
        if (!gone || cur.items.some((c) => c.id === id)) return;
        const items = [...cur.items];
        items.splice(Math.min(at, items.length), 0, gone);
        put({ ...cur, items });
      };
    },
    add: (c) => {
      // Nobody listening: the list is reset, and may be another account's next.
      if (!stop || cur.items.some((x) => x.id === c.id)) return;
      added.set(c.id, c);
      put({ ...cur, items: [c, ...cur.items] });
    },
    find: (id) => {
      const running = finding.get(id);
      if (running) return running;
      const g = gen;
      const missing = () =>
        g === gen && !!cur.cursor && !dropped.has(id) && !cur.items.some((c) => c.id === id);
      const search = (async () => {
        for (let n = 0; n < FIND_PAGES && missing(); n++) {
          await loadMore();
          if (cur.error) return;
        }
      })().finally(() => finding.delete(id));
      finding.set(id, search);
      return search;
    },
  };
}

// One list per client, so the Messages tab, its badge and an open conversation agree.
const stores = new WeakMap<Client, ConversationStore>();

/** The conversation store every screen shares for `client`. */
export function sharedConversations(client: Client): ConversationStore {
  let store = stores.get(client);
  if (!store) {
    store = conversationStore(client);
    stores.set(client, store);
  }
  return store;
}

export type ConversationsState = ConversationList & Pick<ConversationStore, 'refresh' | 'loadMore'>;

/** The live conversation list for a screen, shared with the tab badge. */
export function useConversations(client: Client): ConversationsState {
  const store = sharedConversations(client);
  const list = useSyncExternalStore(store.listen, store.get);
  return { ...list, refresh: store.refresh, loadMore: store.loadMore };
}

const none = () => () => undefined;

/**
 * One conversation from the shared list, once the list has it. One further
 * down than the pages loaded so far (opened from a notification) is looked for.
 */
export function useConversation(client: Client | null, id: string): Conversation | null {
  const store = client ? sharedConversations(client) : null;
  const listen = store ? store.listen : none;
  const find = () => store?.get().items.find((c) => c.id === id) ?? null;
  const found = useSyncExternalStore(listen, find);
  const below = useSyncExternalStore(listen, () => !find() && !!store?.get().hasMore);
  useEffect(() => {
    if (below) void store?.find(id);
  }, [store, id, below]);
  return found;
}

/** Unread messages over the conversations loaded so far, for the Messages tab. */
export function useUnreadTotal(client: Client | null): number {
  const store = client ? sharedConversations(client) : null;
  const total = () => store?.get().items.reduce((n, c) => n + c.unreadCount, 0) ?? 0;
  return useSyncExternalStore(store ? store.listen : none, total);
}
