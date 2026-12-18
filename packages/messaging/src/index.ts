// Messaging: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Direct messages and the message policy (K64). The server decides who may
// write to whom (messaging.may_send); refusals come back as codes such as
// not_accepting_messages, messages_off and rate_limited. Message text is never
// logged or reported: results carry it to the caller and nowhere else.
import { err, ok, type Client, type Page, type Result } from '@kv/kernel';

/** Who may start writing to me: anyone, members I follow, or nobody. */
export type MessagePolicy = 'everyone' | 'following' | 'nobody';

export const MESSAGE_POLICIES: readonly MessagePolicy[] = ['everyone', 'following', 'nobody'];

/** The server's page sizes (messaging.list_conversations and list_messages). */
export const CONVERSATION_PAGE = 20;
export const MESSAGE_PAGE = 30;

/** The longest message the server takes. */
export const MAX_MESSAGE = 2000;

/** A direct conversation in my list: the other member and the latest message I can see. */
export type Conversation = {
  id: string;
  /** A hidden profile has no name or photo. */
  other: { id: string; name: string | null; avatarMediaId: string | null };
  last: { id: string; senderId: string; text: string; at: string };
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

/** My direct conversations, latest message first, each with its unread count. */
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
    if (!r.conversation_id || !r.other_actor_id || !r.last_message_id || !r.last_at) continue;
    items.push({
      id: r.conversation_id,
      other: {
        id: r.other_actor_id,
        name: r.other_name ?? null,
        avatarMediaId: r.other_avatar_media_id ?? null,
      },
      last: {
        id: r.last_message_id,
        senderId: r.last_sender_actor_id,
        text: r.last_text ?? '',
        at: r.last_at,
      },
      unreadCount: r.unread_count ?? 0,
    });
  }
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const rows = res.value.map((r) => ({ at: r.last_at, id: r.last_message_id }));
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

/** Write in a conversation. Gives the new message's id. */
export async function send(
  client: Client,
  conversationId: string,
  text: string,
): Promise<Result<string>> {
  const clean = text.trim();
  if (!clean || clean.length > MAX_MESSAGE) return err('invalid');
  return client.rpc('send', { conversation: conversationId, text: clean });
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
