// Events: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Events (K82): community events and who is going. Each event is announced
// by one post, and the server shows an event only to those who may see that
// post. Times are UTC instants with the event's IANA zone; screens show them
// in the phone's zone.
import type { Author, ContentLanguage } from '@kv/content';
import { err, ok, type Client, type Result } from '@kv/kernel';

export type EventMode = 'online' | 'in_person';

export type CommunityEvent = {
  id: string;
  postId: string;
  organizer: Author;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timeZone: string;
  mode: EventMode;
  /** Set for an in-person event. */
  place: string | null;
  /** Set for an online event; always https. */
  onlineUrl: string | null;
  groupId: string | null;
  state: 'scheduled' | 'cancelled';
  goingCount: number;
  going: boolean;
  /** The caller's account is behind the event. */
  mine: boolean;
};

/** A page of upcoming events, soonest first. `nextCursor` is null on the last page. */
export type EventPage = { items: CommunityEvent[]; nextCursor: string | null };

export type EventFilter = { mode?: EventMode | null; groupId?: string | null };

export type NewEvent = {
  title: string;
  description?: string | null;
  /** ISO 8601. Without an offset it is read as a wall-clock time in `timeZone`. */
  startsAt: string;
  endsAt?: string | null;
  /** IANA zone, such as America/Chicago. */
  timeZone: string;
  mode: EventMode;
  place?: string | null;
  onlineUrl?: string | null;
  groupId?: string | null;
  /** A page the caller manages; the caller when left out. */
  actingAs?: string | null;
  /** The language of the announcing post. */
  contentLanguage: ContentLanguage;
};

/** `held` comes with the reason code (`held_term`) the composer explains. */
export type CreatedEvent = {
  id: string;
  postId: string;
  state: 'published' | 'held';
  reason: string | null;
};

type EventRow = {
  event_id: string | null;
  post_id: string | null;
  organizer_actor_id: string | null;
  organizer_kind: string | null;
  organizer_name: string | null;
  organizer_avatar_media_id: string | null;
  organizer_hidden: boolean | null;
  title: string | null;
  description: string | null;
  starts_at: string | null;
  ends_at: string | null;
  time_zone: string | null;
  event_mode: string | null;
  place: string | null;
  online_url: string | null;
  group_id: string | null;
  state: string | null;
  going_count: number | null;
  going: boolean | null;
  mine: boolean | null;
};

const isMode = (v: unknown): v is EventMode => v === 'online' || v === 'in_person';

function eventFromRow(r: EventRow): CommunityEvent | null {
  if (!r.event_id || !r.post_id || !r.organizer_actor_id || !r.title || !r.starts_at) return null;
  if (!r.time_zone || !isMode(r.event_mode)) return null;
  if (r.state !== 'scheduled' && r.state !== 'cancelled') return null;
  return {
    id: r.event_id,
    postId: r.post_id,
    organizer: {
      actorId: r.organizer_actor_id,
      kind: r.organizer_kind === 'page' ? 'page' : 'member',
      name: r.organizer_name,
      avatarMediaId: r.organizer_avatar_media_id,
      hidden: r.organizer_hidden === true,
    },
    title: r.title,
    description: r.description,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    timeZone: r.time_zone,
    mode: r.event_mode,
    place: r.place,
    onlineUrl: r.online_url && /^https:\/\/\S+$/.test(r.online_url) ? r.online_url : null,
    groupId: r.group_id,
    state: r.state,
    goingCount: r.going_count ?? 0,
    going: r.going === true,
    mine: r.mine === true,
  };
}

/**
 * A page of upcoming events the caller may see, of one mode and one group or
 * of all. Pass the previous page's `nextCursor` to carry on. Refusals come
 * back as codes: `invalid` (a bad mode or cursor), `not_active`,
 * `rules_not_accepted`, `unauthenticated`.
 */
export async function listEvents(
  client: Client,
  filter: EventFilter = {},
  cursor?: string | null,
): Promise<Result<EventPage>> {
  const res = await client.rpc('list_events', {
    ...(filter.mode ? { mode: filter.mode } : {}),
    ...(filter.groupId ? { group: filter.groupId } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const rows = res.value as (EventRow & { next_cursor: string | null })[];
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const nextCursor = rows[rows.length - 1]?.next_cursor ?? null;
  return ok({ items: rows.flatMap((r) => eventFromRow(r) ?? []), nextCursor });
}

/** One event, cancelled or over included; `not_found` when the caller may not see it. */
export async function getEvent(client: Client, eventId: string): Promise<Result<CommunityEvent>> {
  const res = await client.rpc('get_event', { event: eventId });
  if (!res.ok) return res;
  const row = (res.value as EventRow[])[0];
  const event = row ? eventFromRow(row) : null;
  return event ? ok(event) : err('not_found');
}

/**
 * Creates an event and its announcing post. Refusals: `forbidden` (acting as
 * someone else, or a group the caller can't post in), `invalid` (bad times or
 * zone, an event already over, a missing place or https link), and admit's
 * codes (`blocked_term`, `rate_limited`, `suspended`, ...).
 */
export async function createEvent(client: Client, input: NewEvent): Promise<Result<CreatedEvent>> {
  const res = await client.rpc('create_event', {
    input: {
      title: input.title,
      description: input.description ?? null,
      starts_at: input.startsAt,
      ends_at: input.endsAt ?? null,
      time_zone: input.timeZone,
      mode: input.mode,
      place: input.mode === 'in_person' ? (input.place ?? null) : null,
      online_url: input.mode === 'online' ? (input.onlineUrl ?? null) : null,
      group: input.groupId ?? null,
      acting_as: input.actingAs ?? null,
      content_language: input.contentLanguage,
    },
  });
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row?.event_id || !row.post_id || (row.state !== 'published' && row.state !== 'held')) {
    return err('unknown');
  }
  return ok({ id: row.event_id, postId: row.post_id, state: row.state, reason: row.reason });
}

/**
 * Says the caller is going, or no longer going; saying the same twice changes
 * nothing. Returns the new going count. `not_found` for an event the caller
 * can't see; `invalid` for going to one that is cancelled or over.
 */
export async function setGoing(
  client: Client,
  eventId: string,
  going: boolean,
): Promise<Result<number>> {
  const res = await client.rpc('set_going', { event: eventId, going });
  if (!res.ok) return res;
  return Number.isInteger(res.value) ? ok(res.value as number) : err('unknown');
}
