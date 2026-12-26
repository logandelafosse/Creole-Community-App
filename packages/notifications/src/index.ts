// Notifications: platform-neutral entry (API client, hooks, types). No react-native imports here.
// The inbox and its switches (K72). A notification is a type, an actor and
// ids (K70), never text: screens make its sentence from catalog keys.
// Push (K71): the device's Expo push token is stored with api.register_push_token
// and removed with api.remove_push_token. A push carries ids only
// (send-push: notification_id, type, subject_type, subject_id, actor_id);
// pushRoute turns them into the screen a tap opens.
import { toActor } from '@kv/actors';
import {
  buildShareLink,
  err,
  ok,
  parseLink,
  type Client,
  type LinkKind,
  type LinkRoute,
  type Page,
  type Result,
} from '@kv/kernel';

/** The kinds of notification this build knows. */
export type NotificationType =
  | 'new_message'
  | 'reply'
  | 'new_follower'
  | 'join_request'
  | 'claim_submitted'
  | 'claim_decided'
  | 'event_changed'
  | 'event_cancelled'
  | 'event_reminder'
  | 'join_answer'
  | 'content_hidden'
  | 'warning';

/** In the order the switches show. The last two have no switch: they always reach the member. */
export const NOTIFICATION_TYPES: readonly NotificationType[] = [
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
];

export const isNotificationType = (v: unknown): v is NotificationType =>
  NOTIFICATION_TYPES.includes(v as NotificationType);

/** The kinds a member can turn off (notification_types.can_turn_off, 0103). */
export type SwitchType = Exclude<NotificationType, 'content_hidden' | 'warning'>;

const hasSwitch = (type: NotificationType): type is SwitchType =>
  type !== 'content_hidden' && type !== 'warning';

/** Whether a kind of notification reaches me. Kept on the server, so it survives a reinstall. */
export type Preference = { type: SwitchType; on: boolean };

/** My switches, one per type this build knows and that has one, in NOTIFICATION_TYPES order. */
export async function getPreferences(client: Client): Promise<Result<Preference[]>> {
  const res = await client.rpc('get_preferences', {});
  if (!res.ok) return res;
  const on = new Map(res.value.map((r) => [r.type, r.on === true]));
  return ok(
    NOTIFICATION_TYPES.filter(hasSwitch)
      .filter((type) => on.has(type))
      .map((type) => ({
        type,
        on: on.get(type) === true,
      })),
  );
}

/** Turn one type on or off; it takes effect for the next notification. */
export async function setPreference(
  client: Client,
  type: SwitchType,
  on: boolean,
): Promise<Result<null>> {
  const res = await client.rpc('set_preference', { type, on });
  return res.ok ? ok(null) : res;
}

/** The server's page size: `limit 20` in notifications.list_notifications (0038). */
export const NOTIFICATION_PAGE = 20;

/** What a notification is about, for opening it. */
export type NotificationTarget = {
  /**
   * `claims` is the moderators' claims queue; its id is the claim. `group` is a group's
   * Manage screen, `answered_group` its page. `rules` is the community rules; its id is what
   * the decision was about.
   */
  kind:
    'conversation' | 'post' | 'actor' | 'group' | 'answered_group' | 'claims' | 'event' | 'rules';
  id: string;
};

type Variant = 'approved' | 'rejected' | 'declined' | 'post' | 'comment';

export type Notification = {
  id: string;
  type: NotificationType;
  /** A claim's or a join request's answer, or what was hidden; null for every other type. */
  variant: Variant | null;
  /**
   * Who did it (for a claim, the page); the name is null when unset, hidden or gone. Null for
   * a decision about the member, which names nobody.
   */
  actor: { id: string; name: string | null } | null;
  /** Null when the row names no subject: it shows but opens nothing. */
  target: NotificationTarget | null;
  /** When it was marked seen; null while unseen. */
  seenAt: string | null;
  createdAt: string;
};

/**
 * A page, with what the server sent before unknown types were left out: its
 * newest row's id and whether any row is unseen, for marking seen.
 */
export type NotificationPage = Page<Notification> & {
  newestId: string | null;
  anyUnseen: boolean;
};

type Row = {
  notification_id: string;
  type: string;
  params: unknown;
  actor_id: string | null;
  subject_type: string | null;
  subject_id: string | null;
  seen_at: string | null;
  created_at: string;
};

function param(params: unknown, key: string): string | null {
  const v = params && typeof params === 'object' ? (params as Record<string, unknown>)[key] : null;
  return typeof v === 'string' && v ? v : null;
}

/**
 * A message opens its conversation, a reply its post, a follower their profile,
 * a request its group, a new claim the claims queue, a decided claim its page,
 * an event notice (K85) its event, an answered join request its group's page. A
 * hidden post or comment and a warning open the community rules: hidden content
 * doesn't open, for its author either.
 */
function targetOf(type: NotificationType, r: Row): NotificationTarget | null {
  const at = (kind: NotificationTarget['kind'], id: string | null) => (id ? { kind, id } : null);
  switch (type) {
    case 'new_message':
      return at('conversation', param(r.params, 'conversation_id') ?? r.subject_id);
    case 'reply':
      return at('post', param(r.params, 'post_id') ?? r.subject_id);
    case 'new_follower':
      return at('actor', r.actor_id);
    case 'join_request':
      return at('group', param(r.params, 'group_id') ?? r.subject_id);
    case 'claim_submitted':
      return at('claims', param(r.params, 'claim_id') ?? r.subject_id);
    case 'claim_decided':
      return at('actor', param(r.params, 'page_id') ?? r.actor_id);
    case 'event_changed':
    case 'event_cancelled':
    case 'event_reminder':
      return at('event', param(r.params, 'event_id') ?? r.subject_id);
    case 'join_answer':
      return at('answered_group', param(r.params, 'group_id') ?? r.subject_id);
    case 'content_hidden':
    case 'warning':
      return at('rules', r.subject_id);
  }
}

/** The types whose sentence depends on a variant, and the ones each may have. */
const VARIANTS: Partial<Record<NotificationType, readonly Variant[]>> = {
  claim_decided: ['approved', 'rejected'],
  join_answer: ['approved', 'declined'],
  content_hidden: ['post', 'comment'],
};

function variantOf(type: NotificationType, r: Row): Variant | null {
  const value = type === 'content_hidden' ? r.subject_type : param(r.params, 'result');
  return VARIANTS[type]?.find((v) => v === value) ?? null;
}

// A page carries on from the last row's time and id, as one opaque string.
const SEP = '|';

/** The names of the actors, read in one call; a failed read leaves them unnamed. */
async function namesOf(client: Client, ids: string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const res = await client.view('actor_view', (q) => q.in('actor_id', ids));
  if (!res.ok) return new Map();
  return new Map(
    res.value.flatMap((r) => {
      const a = toActor(r);
      return a ? [[a.id, a.name] as const] : [];
    }),
  );
}

/** My notifications, newest first, each with its actor's name. */
export async function listNotifications(
  client: Client,
  cursor?: string,
): Promise<Result<NotificationPage>> {
  let after = {};
  if (cursor !== undefined) {
    const at = cursor.lastIndexOf(SEP);
    if (at <= 0 || at === cursor.length - 1) return err('invalid');
    after = { cursor_at: cursor.slice(0, at), cursor_id: cursor.slice(at + 1) };
  }
  const res = await client.rpc('list_notifications', after);
  if (!res.ok) return res;
  const rows: Row[] = res.value;
  const names = await namesOf(client, [
    ...new Set(rows.flatMap((r) => (r.actor_id ? [r.actor_id] : []))),
  ]);
  const items: Notification[] = [];
  for (const r of rows) {
    if (!r.notification_id || !r.created_at || !isNotificationType(r.type)) continue;
    const variant = variantOf(r.type, r);
    // Without its variant there is no sentence.
    if (VARIANTS[r.type] && !variant) continue;
    items.push({
      id: r.notification_id,
      type: r.type,
      variant,
      actor: r.actor_id ? { id: r.actor_id, name: names.get(r.actor_id) ?? null } : null,
      target: targetOf(r.type, r),
      seenAt: r.seen_at ?? null,
      createdAt: r.created_at,
    });
  }
  // The cursor comes from the last row the server sent, before dropping any.
  const last = rows[rows.length - 1];
  const raw = {
    newestId: rows[0]?.notification_id ?? null,
    anyUnseen: rows.some((r) => !r.seen_at),
  };
  return rows.length === NOTIFICATION_PAGE && last
    ? ok({ items, cursor: `${last.created_at}${SEP}${last.notification_id}`, ...raw })
    : ok({ items, ...raw });
}

/** Whether any of my newest notifications (one page) is unseen, for the bell. */
export async function hasUnseen(client: Client): Promise<Result<boolean>> {
  const res = await client.rpc('list_notifications', {});
  return res.ok ? ok(res.value.some((r) => !r.seen_at)) : res;
}

/** Mark `upTo` and every older notification of mine seen. */
export async function markSeen(client: Client, upTo: string): Promise<Result<null>> {
  const res = await client.rpc('mark_seen', { up_to: upTo });
  return res.ok ? ok(null) : res;
}

export type PushPlatform = 'ios' | 'android';

/** Store this device's push token for the signed-in member. */
export async function registerPushToken(
  client: Client,
  token: string,
  platform: PushPlatform,
): Promise<Result<null>> {
  const res = await client.rpc('register_push_token', { token, platform });
  return res.ok ? ok(null) : res;
}

/** Forget this device's push token for the signed-in member. */
export async function removePushToken(client: Client, token: string): Promise<Result<null>> {
  const res = await client.rpc('remove_push_token', { token });
  return res.ok ? ok(null) : res;
}

// What a push names, and the kind of link that opens it. No prototype: a
// subject such as "constructor" must not find a kind.
const LINKED: Record<string, LinkKind | undefined> = Object.assign(Object.create(null), {
  post: 'post',
  actor: 'actor',
  group: 'group',
  event: 'event',
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The route kernel's link parser gives for `kind` and `id` (which checks the id), or null. */
function linked(kind: LinkKind, id: unknown): LinkRoute | null {
  if (typeof id !== 'string') return null;
  try {
    return parseLink(buildShareLink(kind, id));
  } catch {
    return null;
  }
}

// A push about a decision says only that there is one; the inbox has the sentence.
const IN_INBOX: readonly unknown[] = ['join_answer', 'content_hidden', 'warning'];

/**
 * The app path a tapped push opens, or null. A decision opens the inbox, a follow
 * the follower (`actor_id`), a message its conversation, a join request the
 * group's Manage screen; posts, profiles, groups and events go through kernel's
 * link parser.
 */
export function pushRoute(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const {
    type,
    subject_type: subjectType,
    subject_id: id,
    actor_id: actorId,
  } = data as Record<string, unknown>;
  if (IN_INBOX.includes(type)) return '/notifications';
  if (type === 'new_follower') return linked('actor', actorId)?.path ?? null;
  if (typeof subjectType !== 'string' || typeof id !== 'string') return null;
  if (subjectType === 'conversation') return UUID.test(id) ? `/conversation/${id}` : null;
  const kind = LINKED[subjectType];
  const route = kind ? linked(kind, id) : null;
  if (!route) return null;
  return type === 'join_request' ? `/group/manage/${route.id}` : route.path;
}
